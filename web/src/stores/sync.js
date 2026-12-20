import { reactive } from 'vue'

import { api } from '@/api'
import {
  appState,
  showToast,
  refreshData,
  refreshCurrentReport,
  isSyntheticModel,
  syncTargets,
} from './app'
import { fmtInt } from '@/utils/format'

const POLL_INTERVAL = 900
const SSE_SILENCE_TIMEOUT = 12000
const MAX_JOB_TIME = 45 * 60 * 1000
/** Как часто ждущий завершения задачи проверяет её состояние, если транспорт отвалился. */
const WAIT_POLL_INTERVAL = 1500

export const syncState = reactive({
  open: false,
  starting: false,
  jobId: null,
  job: null,
  error: null,
  finishedAt: null,
  transport: null, // 'sse' | 'poll' | null
  /**
   * Этап после завершения синхронизации: '' | 'report' — автоматически обновляем
   * снимок отчёта (пересчёт и перечитывание данных). Панель показывает этот этап.
   */
  postProcessing: '',
})

let pollTimer = null
let silenceTimer = null
let eventSource = null
let startedAt = 0

/**
 * Поведение после завершения конкретной задачи (по jobId): перечитывать ли данные
 * и показывать ли тост синхронизации. Для полного цикла «Обновить данные» в открытом
 * отчёте sync.js сам обновляет снимок и данные и показывает общий итоговый тост.
 */
const jobOptions = new Map()

/** Ожидающие завершения задачи: jobId → Set<finish(job|null)>. */
const jobWaiters = new Map()

function stopTransport() {
  if (pollTimer) clearInterval(pollTimer)
  pollTimer = null
  if (silenceTimer) clearTimeout(silenceTimer)
  silenceTimer = null
  if (eventSource) {
    try {
      eventSource.close()
    } catch {
      /* noop */
    }
  }
  eventSource = null
  syncState.transport = null
}

function isFinished(job) {
  return !!job && ['done', 'error', 'cancelled'].includes(job.state)
}

function optionsForJob(jobId) {
  return jobOptions.get(jobId) || { refreshOnFinish: true, notifyOnFinish: true }
}

function rememberJobOptions(jobId, options) {
  if (!jobId) return
  jobOptions.set(jobId, {
    refreshOnFinish: options?.refreshOnFinish !== false,
    notifyOnFinish: options?.notifyOnFinish !== false,
  })
  if (jobOptions.size > 20) {
    for (const key of jobOptions.keys()) {
      if (jobOptions.size <= 20) break
      if (key !== jobId) jobOptions.delete(key)
    }
  }
}

function settleWaiters(jobId, job) {
  if (!jobId) return
  const waiters = jobWaiters.get(jobId)
  if (!waiters || !waiters.size) return
  jobWaiters.delete(jobId)
  for (const finish of [...waiters]) {
    try {
      finish(job)
    } catch {
      /* ожидающий сам обработает результат */
    }
  }
}

/**
 * Задача потеряна (404) или истёк таймаут: переводим её в error, чтобы спиннеры и
 * блокировка кнопки не залипли. Возвращает false, если это уже не текущая задача
 * (например, пользователь успел запустить новую) — тогда трогать состояние нельзя.
 */
function failCurrentJob(jobId, message, { setError = false } = {}) {
  if (!jobId || syncState.jobId !== jobId) return false
  stopTransport()
  if (setError) syncState.error = message
  const base = syncState.job || {}
  const failed = {
    ...base,
    jobId,
    state: 'error',
    message,
    error: { code: base?.error?.code || 'sync_failed', message },
    finishedAt: new Date().toISOString(),
  }
  syncState.job = failed
  syncState.finishedAt = Date.now()
  settleWaiters(jobId, failed)
  return true
}

/**
 * Дождаться завершения задачи синхронизации.
 *
 * Возвращает финальный снимок задачи или null (задача не найдена / превышен таймаут).
 * Обычно завершение приходит через транспорт синхронизации (SSE/поллинг). Если панель
 * закрыли и транспорт остановили — helper сам опрашивает задачу, чтобы ожидание не зависло.
 */
export function waitForSyncJob(jobId, { timeout = MAX_JOB_TIME } = {}) {
  if (!jobId) return Promise.resolve(null)
  if (syncState.jobId === jobId && isFinished(syncState.job)) return Promise.resolve(syncState.job)
  return new Promise((resolve) => {
    let settled = false
    let pollTimer = null
    let timeoutTimer = null
    const finish = (job) => {
      if (settled) return
      settled = true
      if (pollTimer) clearInterval(pollTimer)
      if (timeoutTimer) clearTimeout(timeoutTimer)
      const waiters = jobWaiters.get(jobId)
      if (waiters) {
        waiters.delete(finish)
        if (!waiters.size) jobWaiters.delete(jobId)
      }
      resolve(job || null)
    }
    let waiters = jobWaiters.get(jobId)
    if (!waiters) {
      waiters = new Set()
      jobWaiters.set(jobId, waiters)
    }
    waiters.add(finish)
    timeoutTimer = setTimeout(() => {
      if (syncState.jobId === jobId && !isFinished(syncState.job)) {
        if (!failCurrentJob(jobId, 'Превышено время ожидания задачи синхронизации (45 мин)')) finish(null)
      } else {
        finish(null)
      }
    }, timeout)
    pollTimer = setInterval(async () => {
      if (settled) return
      try {
        const job = await api.syncJob(jobId)
        if (!job || !isFinished(job)) return
        /* Завершение не пришло через транспорт (панель закрыта / SSE молчит):
           применяем снимок к UI-состоянию, если это всё ещё текущая задача. */
        if (syncState.jobId === jobId && !isFinished(syncState.job)) applyJob(job)
        else finish(job)
      } catch (error) {
        if (error?.status === 404) {
          if (syncState.jobId === jobId && !isFinished(syncState.job)) {
            if (!failCurrentJob(jobId, 'Задача синхронизации не найдена на сервере')) finish(null)
          } else {
            finish(null)
          }
        }
      }
    }, WAIT_POLL_INTERVAL)
  })
}

function applyJob(job) {
  if (!job) return
  // Устаревшее событие/ответ опроса от предыдущей задачи не должно перетирать новую.
  if (job.jobId && syncState.jobId && job.jobId !== syncState.jobId) return
  syncState.job = job
  const jobId = job.jobId || syncState.jobId
  const options = optionsForJob(jobId)
  if (job.state === 'done') {
    syncState.finishedAt = Date.now()
    stopTransport()
    if (options.notifyOnFinish) {
      const sets = job.result?.sets || []
      const created = sets.filter((set) => !set.skipped)
      const text = created.length
        ? `Синхронизация завершена: ${fmtInt(created.length)} набор(ов)`
        : sets.length
          ? 'Синхронизация завершена: данные уже были загружены'
          : 'Синхронизация завершена'
      showToast(text, 'success')
    }
    settleWaiters(jobId, job)
    if (options.refreshOnFinish) refreshData()
  } else if (job.state === 'error' || job.state === 'cancelled') {
    syncState.finishedAt = Date.now()
    stopTransport()
    if (options.notifyOnFinish) {
      const text = job.state === 'cancelled'
        ? 'Синхронизация отменена'
        : job.error?.message || job.message || 'Ошибка синхронизации'
      showToast(text, 'error')
    }
    settleWaiters(jobId, job)
    if (options.refreshOnFinish) refreshData()
  }
}

function scheduleSilenceGuard() {
  if (silenceTimer) clearTimeout(silenceTimer)
  silenceTimer = setTimeout(() => {
    // SSE молчит — вероятно, прокси буферизует поток; переходим на поллинг
    startPolling(syncState.jobId)
  }, SSE_SILENCE_TIMEOUT)
}

function startPolling(jobId) {
  stopTransport()
  if (!jobId) return
  syncState.transport = 'poll'
  pollTimer = setInterval(async () => {
    if (syncState.jobId !== jobId) return
    if (Date.now() - startedAt > MAX_JOB_TIME) {
      failCurrentJob(jobId, 'Превышено время ожидания задачи синхронизации (45 мин)', { setError: true })
      return
    }
    try {
      const job = await api.syncJob(jobId)
      if (syncState.jobId !== jobId) return
      applyJob(job)
    } catch (error) {
      if (error?.status === 404) {
        failCurrentJob(jobId, 'Задача синхронизации не найдена на сервере', { setError: true })
      }
      // сетевые ошибки игнорируем: api-слой сам переключится на демо-данные
    }
  }, POLL_INTERVAL)
}

function startSse(jobId) {
  stopTransport()
  const url = api.syncJobEventsUrl(jobId)
  if (!url || typeof window.EventSource === 'undefined') {
    startPolling(jobId)
    return
  }
  syncState.transport = 'sse'
  eventSource = new EventSource(url)
  scheduleSilenceGuard()

  const handlePayload = (event) => {
    scheduleSilenceGuard()
    if (!event?.data) return
    try {
      const parsed = JSON.parse(event.data)
      applyJob(parsed)
    } catch {
      /* игнорируем некорректный фрейм */
    }
  }

  eventSource.addEventListener('progress', handlePayload)
  eventSource.addEventListener('done', handlePayload)
  eventSource.addEventListener('message', handlePayload)
  eventSource.addEventListener('error', (event) => {
    // Ошибка соединения (нет data) — падаем на поллинг. Ошибка задачи приходит
    // как именованное событие с JSON в data.
    if (event?.data) {
      handlePayload(event)
      return
    }
    if (!isFinished(syncState.job)) startPolling(jobId)
  })
  eventSource.onerror = () => {
    if (!isFinished(syncState.job)) startPolling(jobId)
  }
}

function attach(jobId) {
  startedAt = Date.now()
  const url = api.syncJobEventsUrl(jobId)
  if (url) startSse(jobId)
  else startPolling(jobId)
}

/**
 * Запуск синхронизации.
 * @param {{source?: string, items: Array<{modelId?: string, versionId?: string, name?: string}>, options?: object}} payload
 * @param {{refreshOnFinish?: boolean, notifyOnFinish?: boolean}} [options]
 *   refreshOnFinish=false — не вызывать refreshData() по завершении (вызывающий сделает сам);
 *   notifyOnFinish=false — не показывать тост завершения (вызывающий покажет итоговый).
 */
export async function startSync(payload, options = {}) {
  stopTransport()
  syncState.error = null
  syncState.job = null
  syncState.jobId = null
  syncState.finishedAt = null
  syncState.postProcessing = ''
  syncState.open = true
  syncState.starting = true
  try {
    const result = await api.syncStart(payload)
    syncState.jobId = result.jobId
    syncState.job = {
      jobId: result.jobId,
      state: 'queued',
      stage: 'models',
      progress: { done: 0, total: result.items?.length || 1, percent: 0 },
      message: 'Задача поставлена в очередь',
      log: [],
      items: result.items || [],
      result: null,
    }
    rememberJobOptions(result.jobId, options)
    attach(result.jobId)
    return result.jobId
  } catch (error) {
    syncState.error = error.message
    // Задача не создана — незачем держать панель прогресса открытой с ошибкой.
    syncState.open = false
    showToast(`Не удалось запустить синхронизацию: ${error.message}`, 'error')
    return null
  } finally {
    syncState.starting = false
  }
}

/** Итоговый текст о завершённой синхронизации (для общего тоста). */
function syncResultText(job) {
  const sets = job?.result?.sets || []
  const created = sets.filter((set) => !set.skipped)
  if (created.length) return `Синхронизация завершена: ${fmtInt(created.length)} набор(ов)`
  if (sets.length) return 'Синхронизация завершена: данные уже были загружены'
  return 'Синхронизация завершена'
}

/**
 * Полный цикл для открытого отчёта: синхронизировать модели отчёта, дождаться
 * завершения и автоматически перевести снимок отчёта на свежие наборы (как ручное
 * «Обновить отчёт»), затем перечитать данные. Пользователю не нужно нажимать
 * «Обновить отчёт» в баннере или «Синхронизировать» на странице «Модели».
 */
async function syncReportModels({ reportId, targets, source }) {
  const jobId = await startSync(
    { source, items: targets },
    { refreshOnFinish: false, notifyOnFinish: false },
  )
  if (!jobId) return null
  const isCurrentJob = () => syncState.jobId === jobId
  const clearPostProcessing = () => {
    if (isCurrentJob()) syncState.postProcessing = ''
  }
  try {
    const job = await waitForSyncJob(jobId)
    if (job?.state === 'cancelled') return jobId
    if (!job) {
      showToast('Не удалось дождаться завершения синхронизации — повторите «Обновить данные»', 'error', 7000)
      await refreshData()
      return jobId
    }
    if (job.state === 'error') {
      showToast(job.error?.message || job.message || 'Ошибка синхронизации', 'error', 7000)
      await refreshData()
      return jobId
    }
    if (job.state !== 'done') {
      await refreshData()
      return jobId
    }

    let reportResult = { ok: false, changed: false }
    let refreshedReport = false
    if (appState.reportId === reportId && isCurrentJob()) {
      syncState.postProcessing = 'report'
      refreshedReport = true
      try {
        reportResult = await refreshCurrentReport({ silent: true })
        /* Пока шла синхронизация, пользователь мог вручную нажать «Обновить отчёт»
           (снимок на тот момент ещё старый). Если новые версии остались — обновляем ещё раз. */
        for (
          let attempt = 0;
          attempt < 2 && reportResult?.ok && !reportResult.changed && appState.report?.hasNewerVersions;
          attempt += 1
        ) {
          reportResult = await refreshCurrentReport({ silent: true })
        }
      } finally {
        clearPostProcessing()
      }
    }
    await refreshData()

    /* Страховка от гонки с ручным обновлением: если после перечитывания данных
       новые версии всё ещё видны — обновляем снимок ещё раз. */
    if (
      refreshedReport
      && isCurrentJob()
      && appState.reportId === reportId
      && appState.report?.hasNewerVersions
    ) {
      syncState.postProcessing = 'report'
      try {
        const retry = await refreshCurrentReport({ silent: true })
        reportResult = retry?.ok ? retry : { ok: false, changed: false }
      } finally {
        clearPostProcessing()
      }
      await refreshData()
    }

    const stillHere = appState.reportId === reportId
    if (stillHere && reportResult?.ok) {
      if (isCurrentJob()) closeSync()
      const base = syncResultText(job)
      showToast(
        reportResult.changed
          ? `${base} · отчёт обновлён до свежих версий моделей`
          : `${base} · отчёт уже использует свежие версии моделей`,
        reportResult.changed ? 'success' : 'info',
        5200,
      )
    } else if (!stillHere) {
      if (isCurrentJob()) closeSync()
      showToast(syncResultText(job), 'success')
    }
    // stillHere && !reportResult.ok: ошибку обновления отчёта уже показал refreshCurrentReport;
    // панель синхронизации остаётся открытой с результатом задачи.
    return jobId
  } finally {
    clearPostProcessing()
  }
}

/**
 * Запуск синхронизации ВСЕХ выбранных моделей одним POST /api/sync (items[]).
 * Уже синхронизированные версии сервер сам пропустит (force=false).
 * Синтетические (демо/mock) наборы не синхронизируются: у них нет источника
 * в Tangl/DWH, поэтому «Обновить данные» для них — только перечитывание данных.
 *
 * В открытом отчёте (`appState.reportId`) функция дожидается завершения задачи и
 * автоматически обновляет снимок отчёта до свежих наборов (см. syncReportModels).
 * Вне отчёта возвращает id задачи сразу; дальнейшее обновление — по событиям задачи.
 *
 * @param {{updateReport?: boolean}} [options] updateReport=false — не трогать снимок отчёта.
 * @returns {Promise<string|null>} id задачи синхронизации или null, если запуска не было.
 */
export async function syncSelectedModels(options = {}) {
  const targets = syncTargets()
  const synthetic = appState.selectedModels.filter((model) => isSyntheticModel(model))
  if (!targets.length) {
    if (synthetic.length) {
      showToast(
        (synthetic.length === 1
          ? `Демо-модель «${synthetic[0].modelName || synthetic[0].modelId}»`
          : `Демо-модели (${synthetic.length})`) +
          ': синтетические данные, синхронизация не требуется — обновляю отчёт',
        'info',
        5200,
      )
      return null
    }
    showToast('Модели не выбраны: выберите одну или несколько в панели выбора отчёта или на странице «Модели»', 'warn')
    return null
  }
  const skipped = synthetic.length ? ` · демо-моделей пропущено: ${synthetic.length}` : ''
  showToast(
    targets.length > 1
      ? `Запуск синхронизации: ${targets.length} моделей${skipped}`
      : `Запуск синхронизации: модель${skipped}`,
    'info',
    2400,
  )
  const source = appState.status?.activeSource || 'tangl'
  const reportId = appState.reportId
  if (reportId && options.updateReport !== false) {
    return syncReportModels({ reportId, targets, source })
  }
  return startSync({
    source,
    items: targets,
  })
}

export function closeSync() {
  stopTransport()
  syncState.open = false
  syncState.postProcessing = ''
}

export function cancelSync() {
  const jobId = syncState.jobId
  stopTransport()
  let cancelledJob = null
  if (jobId) {
    cancelledJob = {
      ...(syncState.job || {}),
      jobId,
      state: 'cancelled',
      message: 'Ожидание остановлено в интерфейсе',
    }
    syncState.job = cancelledJob
  }
  syncState.open = false
  syncState.postProcessing = ''
  if (jobId) settleWaiters(jobId, cancelledJob)
}

/** Открыть панель с уже известной задачей (например, из истории). */
export function openSyncJob(jobId) {
  syncState.jobId = jobId
  syncState.open = true
  attach(jobId)
}
