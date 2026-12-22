/**
 * API-фасад BimContour BI.
 *
 * Работает в двух режимах:
 *   live — backend Fastify на 127.0.0.1:8790 отвечает (Vite проксирует /api);
 *   mock — backend недоступен: отдаём демонстрационные данные (src/api/mock.js)
 *          и держим баннер «API недоступен» в интерфейсе.
 *
 * Переключение автоматическое: при сетевой ошибке включается mock, watchdog
 * периодически проверяет /api/health и возвращает live, как только сервер поднялся.
 */
import { api as clientApi, ApiError } from './client'
import { mockApi } from './mock'
import { apiState, markDown, markLive } from './state'

/**
 * Ответы, которыми Vite proxy или статический хостинг сообщают об отсутствии
 * backend: 500 с пустым телом / 404 / 502–504 без JSON-ошибки API. Это не
 * бизнес-ошибка Fastify (у неё есть код `internal_error` и JSON), поэтому
 * такие ответы, как и сетевую ошибку, переводим в демо-режим.
 */
function isBackendUnavailable(error) {
  if (!(error instanceof ApiError)) return false
  if (error.code === 'network') return true
  if (error.code === 'http_404') return true
  return /^http_5\d\d$/.test(error.code) && error.status >= 500
}

async function call(method, args = []) {
  if (apiState.mode === 'mock') {
    return mockApi[method](...args)
  }
  try {
    const result = await clientApi[method](...args)
    if (apiState.mode !== 'live') markLive()
    return result
  } catch (error) {
    if (isBackendUnavailable(error)) {
      markDown(error)
      return mockApi[method](...args)
    }
    throw error
  }
}

export const api = {
  health: () => call('health'),

  status: () => call('status'),
  refreshToken: () => call('refreshToken'),
  setSource: (source) => call('setSource', [source]),
  externalDovnosCalculations: (params) => call('externalDovnosCalculations', [params]),

  models: (params) => call('models', [params]),
  modelVersions: (modelId) => call('modelVersions', [modelId]),
  columns: (modelVersionId) => call('columns', [modelVersionId]),

  syncStart: (payload) => call('syncStart', [payload]),
  syncJob: (jobId) => call('syncJob', [jobId]),
  syncJobEventsUrl: (jobId) =>
    apiState.mode === 'mock' ? null : clientApi.syncJobEventsUrl(jobId),
  syncSets: () => call('syncSets'),
  syncSetDelete: (setId) => call('syncSetDelete', [setId]),

  reports: (params) => call('reports', [params]),
  report: (reportId) => call('report', [reportId]),
  reportCreate: (payload) => call('reportCreate', [payload]),
  reportUpdate: (reportId, payload) => call('reportUpdate', [reportId, payload]),
  reportDataSources: (reportId) => call('reportDataSources', [reportId]),
  reportUploadRevitCsv: (reportId, name, file) => call('reportUploadRevitCsv', [reportId, name, file]),
  reportDeleteRevitCsv: (reportId, name) => call('reportDeleteRevitCsv', [reportId, name]),
  reportUploadProductExplication: (reportId, name, file) =>
    call('reportUploadProductExplication', [reportId, name, file]),
  reportDeleteProductExplication: (reportId) =>
    call('reportDeleteProductExplication', [reportId]),
  reportSheetCreate: (reportId, name) => call('reportSheetCreate', [reportId, name]),
  reportSheetRename: (reportId, sheetId, name) => call('reportSheetRename', [reportId, sheetId, name]),
  reportSheetDelete: (reportId, sheetId) => call('reportSheetDelete', [reportId, sheetId]),
  reportModels: (reportId, models, source) => call('reportModels', [reportId, models, source]),
  reportRecalculate: (reportId) => call('reportRecalculate', [reportId]),
  reportRefresh: (reportId) => call('reportRefresh', [reportId]),
  reportVersions: (reportId) => call('reportVersions', [reportId]),
  reportVersion: (reportId, versionIndex) => call('reportVersion', [reportId, versionIndex]),
  reportVersionCreate: (reportId, label) => call('reportVersionCreate', [reportId, label]),
  reportVersionRestore: (reportId, versionIndex) => call('reportVersionRestore', [reportId, versionIndex]),

  reportGeneral: (params) => call('reportGeneral', [params]),
  reportElements: (params) => call('reportElements', [params]),
  reportElementIds: (params) => call('reportElementIds', [params]),
  reportBuildingElements: (params) => call('reportBuildingElements', [params]),
  reportSelectionIndex: (params) => call('reportSelectionIndex', [params]),

  reportPage: (params) => call('reportPage', [params]),
  reportPageElements: (params) => call('reportPageElements', [params]),
  reportPlan: (params) => call('reportPlan', [params]),
  tanglPlanElements: (params) => call('tanglPlanElements', [params]),

  viewerSession: (versionId) => call('viewerSession', [versionId]),
  bimcontourGeometry: (params) => call('bimcontourGeometry', [params]),
  bimcontourElement: (params) => call('bimcontourElement', [params]),
}

/** Разовая проверка: поднят ли backend. Таймаут (сервер занят расчётом) повторяем один раз. */
export async function probeBackend() {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await clientApi.health()
      markLive()
      return true
    } catch (error) {
      if (attempt === 0 && error instanceof ApiError && error.code === 'timeout') {
        await new Promise((resolve) => setTimeout(resolve, 1500))
        continue
      }
      markDown(error)
      return false
    }
  }
  return false
}

let watchdogTimer = null
/** Подряд идущие таймауты health в live-режиме: один таймаут — ещё не падение. */
let liveHealthTimeouts = 0

/**
 * Периодически проверяет backend: в mock-режиме ловит момент, когда сервер поднялся,
 * в live-режиме замечает падение. Слушатели apiState.mode сами перезагружают данные.
 */
export function startApiWatchdog({ intervalMs = 8000 } = {}) {
  stopApiWatchdog()
  liveHealthTimeouts = 0
  watchdogTimer = setInterval(async () => {
    if (apiState.mode === 'live') {
      try {
        await clientApi.health()
        liveHealthTimeouts = 0
      } catch (error) {
        if (error instanceof ApiError && error.code === 'timeout') {
          /* Сервер однопоточный и может быть занят тяжёлым расчётом отчёта:
             один таймаут health не повод уходить в mock и запускать лишний refreshData. */
          liveHealthTimeouts += 1
          if (liveHealthTimeouts >= 2) markDown(error)
        } else if (error instanceof ApiError && error.code === 'network') {
          liveHealthTimeouts = 0
          markDown(error)
        }
      }
      return
    }
    if (apiState.mode === 'mock') {
      try {
        await clientApi.health()
        liveHealthTimeouts = 0
        markLive()
      } catch {
        /* backend всё ещё недоступен */
      }
    }
  }, intervalMs)
  if (watchdogTimer.unref) watchdogTimer.unref()
}

export function stopApiWatchdog() {
  if (watchdogTimer) clearInterval(watchdogTimer)
  watchdogTimer = null
}

export { ApiError, apiState }
