/**
 * Тонкий REST-клиент BimContour BI (контракт: docs/API.md).
 * Никакой логики моков здесь нет — только HTTP и типизированные ошибки.
 */

const BASE = '/api'

export class ApiError extends Error {
  constructor({ code = 'unknown', message = 'Ошибка API', status = 0, details = null } = {}) {
    super(message)
    this.name = 'ApiError'
    this.code = code
    this.status = status
    this.details = details
  }
}

function httpMessage(status) {
  switch (status) {
    case 400:
      return 'Некорректный запрос'
    case 401:
      return 'Требуется авторизация'
    case 403:
      return 'Доступ запрещён'
    case 404:
      return 'Данные не найдены'
    case 409:
      return 'Конфликт состояния (нужна синхронизация?)'
    case 413:
      return 'Слишком большой запрос'
    case 422:
      return 'Некорректные данные в запросе'
    case 500:
      return 'Внутренняя ошибка сервера'
    case 502:
    case 503:
    case 504:
      return 'Сервер временно недоступен'
    default:
      return `Ошибка запроса (HTTP ${status})`
  }
}

function qs(params = {}) {
  const sp = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue
    if (Array.isArray(value)) {
      if (!value.length) continue
      sp.set(key, value.filter((v) => v !== undefined && v !== null && v !== '').join(','))
    } else if (value === false) {
      continue
    } else if (value === true) {
      sp.set(key, '1')
    } else {
      sp.set(key, String(value))
    }
  }
  const s = sp.toString()
  return s ? `?${s}` : ''
}

async function request(path, { method = 'GET', body, timeout = 30000 } = {}) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeout)
  let response
  try {
    response = await fetch(BASE + path, {
      method,
      headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal,
      cache: 'no-store',
    })
  } catch (error) {
    clearTimeout(timer)
    if (error?.name === 'AbortError') {
      throw new ApiError({
        code: 'timeout',
        message: `Таймаут запроса к API (${Math.round(timeout / 1000)} с): ${path}`,
        status: 0,
      })
    }
    throw new ApiError({
      code: 'network',
      message: 'Нет связи с API (сервер на порту 8790 не отвечает)',
      status: 0,
    })
  }
  clearTimeout(timer)

  const text = await response.text()
  let data = null
  if (text) {
    try {
      data = JSON.parse(text)
    } catch {
      data = { raw: text }
    }
  }

  if (!response.ok) {
    const err = (data && data.error) || {}
    throw new ApiError({
      code: err.code || `http_${response.status}`,
      message: err.message || httpMessage(response.status),
      status: response.status,
      details: err.details ?? null,
    })
  }
  return data
}

/** Имя файла из Content-Disposition: RFC 5987 (filename*) или обычный filename. */
function filenameFromDisposition(value) {
  if (!value) return ''
  const utf8 = /filename\*=UTF-8''([^;]+)/i.exec(value)
  if (utf8) {
    try {
      return decodeURIComponent(utf8[1])
    } catch {
      /* битую кодировку игнорируем — ниже попробуем обычный filename */
    }
  }
  const plain = /filename="?([^";]+)"?/i.exec(value)
  return plain ? plain[1].trim() : ''
}

/**
 * Скачать файл (binary response): возвращает Blob и имя из Content-Disposition.
 * Ошибки API разбираются так же, как в request(), чтобы UI показал сообщение сервера.
 */
async function requestFile(path, { method = 'POST', body, timeout = 180000, fileName = '' } = {}) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeout)
  let response
  try {
    response = await fetch(BASE + path, {
      method,
      headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal,
      cache: 'no-store',
    })
  } catch (error) {
    clearTimeout(timer)
    if (error?.name === 'AbortError') {
      throw new ApiError({
        code: 'timeout',
        message: `Таймаут запроса к API (${Math.round(timeout / 1000)} с): ${path}`,
        status: 0,
      })
    }
    throw new ApiError({
      code: 'network',
      message: 'Нет связи с API (сервер на порту 8790 не отвечает)',
      status: 0,
    })
  }
  clearTimeout(timer)

  if (!response.ok) {
    const text = await response.text()
    let data = null
    if (text) {
      try {
        data = JSON.parse(text)
      } catch {
        data = { raw: text }
      }
    }
    const err = (data && data.error) || {}
    throw new ApiError({
      code: err.code || `http_${response.status}`,
      message: err.message || httpMessage(response.status),
      status: response.status,
      details: err.details ?? null,
    })
  }

  const blob = await response.blob()
  return {
    blob,
    filename: filenameFromDisposition(response.headers.get('content-disposition')) || fileName,
    rows: Number(response.headers.get('x-export-rows') || 0),
    parameters: Number(response.headers.get('x-export-parameters') || 0),
  }
}

/** Загрузить файл сырым телом (application/octet-stream) и вернуть JSON-ответ API. */
async function requestBinary(path, { method = 'POST', body, timeout = 180000 } = {}) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeout)
  let response
  try {
    response = await fetch(BASE + path, {
      method,
      headers: { 'content-type': 'application/octet-stream' },
      body,
      signal: controller.signal,
      cache: 'no-store',
    })
  } catch (error) {
    clearTimeout(timer)
    if (error?.name === 'AbortError') {
      throw new ApiError({
        code: 'timeout',
        message: `Таймаут загрузки файла (${Math.round(timeout / 1000)} с): ${path}`,
        status: 0,
      })
    }
    throw new ApiError({
      code: 'network',
      message: 'Нет связи с API (сервер на порту 8790 не отвечает)',
      status: 0,
    })
  }
  clearTimeout(timer)
  const text = await response.text()
  let data = null
  if (text) {
    try {
      data = JSON.parse(text)
    } catch {
      data = { raw: text }
    }
  }
  if (!response.ok) {
    const err = (data && data.error) || {}
    throw new ApiError({
      code: err.code || `http_${response.status}`,
      message: err.message || httpMessage(response.status),
      status: response.status,
      details: err.details ?? null,
    })
  }
  return data
}

const num = (v) => (v === undefined || v === null || v === '' ? undefined : v)

export const api = {
  /* --- служебное --- */
  /* Таймаут с запасом: сервер однопоточный и может быть занят тяжёлым расчётом
     отчёта/пересчётом (секунды), health при этом отвечает сразу после него. Короткий
     таймаут ложно переводил клиент в mock и запускал лишний refreshData. */
  health: () => request('/health', { timeout: 20000 }),

  /* --- статус и источники --- */
  status: () => request('/status', { timeout: 12000 }),
  refreshToken: () => request('/status/refresh-token', { method: 'POST', timeout: 25000 }),
  setSource: (source) => request('/sources/active', { method: 'PUT', body: { source }, timeout: 12000 }),
  externalDovnosCalculations: ({ refresh = false } = {}) =>
    request('/dovnos-external/calculations' + qs({ refresh: refresh ? 1 : undefined }), { timeout: 60000 }),

  /* --- модели и версии --- */
  models: ({
    search = '',
    page = 1,
    pageSize = 50,
    refresh = false,
    allVersions = false,
    sort = '',
    dir = '',
  } = {}) =>
    request(
      '/models' +
        qs({
          search: search || undefined,
          page,
          pageSize,
          refresh: refresh ? 1 : undefined,
          allVersions: allVersions ? 1 : undefined,
          sort: sort || undefined,
          dir: sort ? dir || 'asc' : undefined,
        }),
      { timeout: 60000 },
    ),
  modelVersions: (modelId) =>
    request(`/models/${encodeURIComponent(modelId)}/versions`, { timeout: 30000 }),
  columns: (modelVersionId) =>
    request(`/columns${qs({ modelVersionId })}`, { timeout: 60000 }),

  /* --- синхронизация --- */
  syncStart: (payload) =>
    request('/sync', { method: 'POST', body: payload, timeout: 60000 }),
  syncJob: (jobId) =>
    request(`/sync/jobs/${encodeURIComponent(jobId)}`, { timeout: 20000 }),
  syncJobEventsUrl: (jobId) => `/api/sync/jobs/${encodeURIComponent(jobId)}/events`,
  syncSets: () => request('/sync/sets', { timeout: 20000 }),
  syncSetDelete: (setId) =>
    request(`/sync/sets/${encodeURIComponent(setId)}`, { method: 'DELETE', timeout: 20000 }),

  /* --- реестр отчётов (все типы; type — необязательный фильтр) --- */
  reports: ({ type } = {}) =>
    request('/reports' + qs({ type }), { timeout: 30000 }),
  report: (reportId) =>
    request(`/reports/${encodeURIComponent(reportId)}`, { timeout: 60000 }),
  reportCreate: ({ name, type, copyFromId = null } = {}) =>
    request('/reports', {
      method: 'POST',
      body: { name, type, copyFromId: copyFromId || null },
      timeout: 600000,
    }),
  reportUpdate: (reportId, payload = {}) =>
    request(`/reports/${encodeURIComponent(reportId)}`, {
      method: 'PUT',
      body: payload,
      timeout: 60000,
    }),
  reportDataSources: (reportId) =>
    request(`/reports/${encodeURIComponent(reportId)}/data-sources`, { timeout: 60000 }),
  reportUploadRevitCsv: (reportId, name, file) =>
    requestBinary(
      `/reports/${encodeURIComponent(reportId)}/data-sources/revit-csv` + qs({ name }),
      { method: 'POST', body: file, timeout: 180000 },
    ),
  reportDeleteRevitCsv: (reportId, name = '') =>
    request(
      `/reports/${encodeURIComponent(reportId)}/data-sources/revit-csv` +
        qs({ name: name || undefined }),
      { method: 'DELETE', timeout: 60000 },
    ),
  reportUploadProductExplication: (reportId, name, file) =>
    requestBinary(
      `/reports/${encodeURIComponent(reportId)}/data-sources/product-explication` + qs({ name }),
      { method: 'POST', body: file, timeout: 180000 },
    ),
  reportDeleteProductExplication: (reportId) =>
    request(
      `/reports/${encodeURIComponent(reportId)}/data-sources/product-explication`,
      { method: 'DELETE', timeout: 60000 },
    ),
  reportSheetCreate: (reportId, name) =>
    request(`/reports/${encodeURIComponent(reportId)}/sheets`, {
      method: 'POST',
      body: { name },
      timeout: 60000,
    }),
  reportSheetRename: (reportId, sheetId, name) =>
    request(`/reports/${encodeURIComponent(reportId)}/sheets/${encodeURIComponent(sheetId)}`, {
      method: 'PUT',
      body: { name },
      timeout: 60000,
    }),
  reportSheetDelete: (reportId, sheetId) =>
    request(`/reports/${encodeURIComponent(reportId)}/sheets/${encodeURIComponent(sheetId)}`, {
      method: 'DELETE',
      timeout: 60000,
    }),
  reportModels: (reportId, models = [], source) =>
    request(`/reports/${encodeURIComponent(reportId)}/models`, {
      method: 'PUT',
      body: { models, source },
      timeout: 600000,
    }),
  reportRecalculate: (reportId) =>
    request(`/reports/${encodeURIComponent(reportId)}/recalculate`, {
      method: 'POST',
      body: {},
      timeout: 600000,
    }),
  reportRefresh: (reportId) =>
    request(`/reports/${encodeURIComponent(reportId)}/refresh`, {
      method: 'POST',
      body: {},
      timeout: 600000,
    }),
  reportVersions: (reportId) =>
    request(`/reports/${encodeURIComponent(reportId)}/versions`, { timeout: 30000 }),
  reportVersion: (reportId, versionIndex) =>
    request(`/reports/${encodeURIComponent(reportId)}/versions/${encodeURIComponent(versionIndex)}`, {
      timeout: 60000,
    }),
  reportVersionCreate: (reportId, label = null) =>
    request(`/reports/${encodeURIComponent(reportId)}/versions`, {
      method: 'POST',
      body: { label },
      timeout: 60000,
    }),
  reportVersionRestore: (reportId, versionIndex) =>
    request(
      `/reports/${encodeURIComponent(reportId)}/versions/${encodeURIComponent(versionIndex)}/restore`,
      { method: 'POST', body: {}, timeout: 600000 },
    ),

  /* --- отчёт «Общее» --- */
  reportGeneral: ({ reportId, setIds, building, includeEmpty, sheet } = {}) =>
    request(
      `/reports/${encodeURIComponent(reportId)}/report/general` +
        qs({ setIds, sheet: sheet || undefined, building: building || undefined, includeEmpty: num(includeEmpty) }),
      { timeout: 180000 },
    ),
  reportElements: ({
    reportId,
    setIds,
    typeId,
    typeIds,
    articleKey,
    pathId,
    building,
    sheet,
    limit = 500,
    offset = 0,
    search = '',
    filters = null,
    sort = '',
    dir = '',
    sortType = '',
  } = {}) =>
    request(
      `/reports/${encodeURIComponent(reportId)}/report/elements` +
        qs({
          setIds,
          sheet: sheet || undefined,
          typeId: typeId || undefined,
          typeIds: typeIds && typeIds.length ? typeIds : undefined,
          articleKey: articleKey || undefined,
          pathId: pathId || undefined,
          building: building || undefined,
          limit,
          offset,
          search: search || undefined,
          filters:
            filters && Object.keys(filters).length ? JSON.stringify(filters) : undefined,
          sort: sort || undefined,
          dir: sort ? dir || 'asc' : undefined,
          sortType: sort && sortType ? sortType : undefined,
        }),
      { timeout: 180000 },
    ),
  reportElementIds: ({
    reportId,
    setIds,
    typeId,
    typeIds,
    articleKey,
    pathId,
    building,
    sheet,
    limit = 5000,
    offset = 0,
    volumeOnly = false,
  } = {}) =>
    request(
      `/reports/${encodeURIComponent(reportId)}/report/elements/ids` +
        qs({
          setIds,
          sheet: sheet || undefined,
          typeId: typeId || undefined,
          typeIds: typeIds && typeIds.length ? typeIds : undefined,
          articleKey: articleKey || undefined,
          pathId: pathId || undefined,
          building: building || undefined,
          volumeOnly: volumeOnly ? 1 : undefined,
          limit,
          offset: offset || undefined,
        }),
      { timeout: 180000 },
    ),
  /* Все элементы корпуса активных наборов — фильтр видимости 3D-вьюера по срезу «Корпус». */
  reportBuildingElements: ({ reportId, setIds, building } = {}) =>
    request(
      `/reports/${encodeURIComponent(reportId)}/report/building-elements` +
        qs({ setIds, building: building || undefined }),
      { timeout: 180000 },
    ),
  /* Индекс «клик в 3D → статья»: один запрос вместо обхода всех статей. */
  reportSelectionIndex: ({ reportId, setIds, building, sheet } = {}) =>
    request(
      `/reports/${encodeURIComponent(reportId)}/report/selection-index` +
        qs({ setIds, sheet: sheet || undefined, building: building || undefined }),
      { timeout: 180000 },
    ),

  /* --- детальные листы отчёта: Монолит / Фасад / Двери / Помещения --- */
  reportPage: ({ reportId, page, setIds } = {}) =>
    request(
      `/reports/${encodeURIComponent(reportId)}/pages/${encodeURIComponent(page)}` +
        qs({ setIds }),
      { timeout: 180000 },
    ),
  reportPageElements: ({ reportId, page, setIds, select } = {}) =>
    request(
      `/reports/${encodeURIComponent(reportId)}/pages/${encodeURIComponent(page)}/elements` +
        qs({
          setIds,
          select:
            select === undefined || select === null
              ? undefined
              : typeof select === 'string'
                ? select
                : JSON.stringify(select),
        }),
      { timeout: 180000 },
    ),
  reportPlan: ({ reportId, page, setIds, building, floor } = {}) =>
    request(
      `/reports/${encodeURIComponent(reportId)}/pages/${encodeURIComponent(page)}/plan` +
        qs({
          setIds,
          building: building || undefined,
          floor: floor === undefined || floor === null ? undefined : String(floor),
        }),
      { timeout: 180000 },
    ),
  tanglPlanElements: ({ reportId, setIds }) =>
    request(`/reports/${encodeURIComponent(reportId)}/tangl-plan-elements` + qs({ setIds })),

  /* --- вьюер --- */
  viewerSession: (versionId) =>
    request(`/viewer/session${qs({ versionId })}`, { timeout: 30000 }),
  bimcontourGeometry: ({ versionId, offset = 0, limit = 2000 } = {}) =>
    request(`/viewer/bimcontour/geometry${qs({ versionId, offset, limit })}`, { timeout: 120000 }),
  bimcontourElement: ({ versionId, guid, elNum } = {}) =>
    request(`/viewer/bimcontour/element${qs({ versionId, guid, elNum })}`, { timeout: 30000 }),
}

export { request, requestFile }
