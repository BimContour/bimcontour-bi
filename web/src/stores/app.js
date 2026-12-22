import { nextTick, reactive, watch } from 'vue'

import { api, apiState, probeBackend, startApiWatchdog } from '@/api'
import { fmtInt } from '@/utils/format'
import {
  generalCacheKey,
  getCachedReport,
  putCachedReport,
  selectionIndexCacheKey,
} from '@/utils/reportCache'

const DEFAULT_ROUTE = '/reports'
const LS = {
  // старые ключи одиночного выбора — читаем один раз для миграции
  legacyModelId: 'bimcontour:modelId',
  legacyModelName: 'bimcontour:modelName',
  legacyVersionId: 'bimcontour:versionId',
  legacyVersionIndex: 'bimcontour:versionIndex',
  selectedModels: 'bimcontour:selectedModels',
  viewerModelId: 'bimcontour:viewerModelId',
  building: 'bimcontour:building',
  includeEmpty: 'bimcontour:includeEmpty',
  modelsSortKey: 'bimcontour:modelsSortKey',
  modelsSortDir: 'bimcontour:modelsSortDir',
}

/**
 * Hash-роутер без vue-router. Маршруты:
 *   /reports                            — таблица отчётов (все типы)
 *   /reports/:id/general|positions|settings — рабочая область отчёта
 *   /reports/:id/sheet/:sheetId         — страница листа отчёта
 *   /models                             — каталог моделей
 *   /models/:modelId[/:versionId]       — 3D-просмотр модели BimContour и её свойств
 * Старые ссылки /reports/budget… открываются как новые: тип отчёта — поле, а не раздел.
 */
function parseRoutePath(raw) {
  let path = String(raw || '').split('?')[0].replace(/^#/, '').replace(/\/+$/, '')
  if (!path || path === '/') path = DEFAULT_ROUTE
  if (path === '/models') return { path, page: 'models', reportId: null, section: null, sheetId: null }
  const modelMatch = path.match(/^\/models\/([A-Za-z0-9_-]+)(?:\/([A-Za-z0-9_-]+))?$/)
  if (modelMatch) {
    return {
      path,
      page: 'model-view',
      modelId: modelMatch[1],
      versionId: modelMatch[2] || '',
      reportId: null,
      section: null,
      sheetId: null,
    }
  }
  if (path === '/reports' || path === '/reports/budget') {
    return { path: '/reports', page: 'reports', reportId: null, section: null, sheetId: null }
  }
  const match = path.match(/^\/reports\/(?:budget\/)?(\d+)(?:\/(general|positions|settings|sheet\/([A-Za-z0-9_-]+)))?$/)
  if (match) {
    const reportId = Number(match[1])
    const rawSection = match[2] || 'general'
    const section = ['positions', 'settings', 'general'].includes(rawSection) ? rawSection : 'sheet'
    const sheetId = section === 'sheet' ? match[3] : section === 'general' ? DEFAULT_SHEET_ID : null
    const segment = section === 'sheet' ? `sheet/${sheetId}` : section
    return {
      path: `/reports/${reportId}/${segment}`,
      page: 'report',
      reportId,
      section,
      sheetId,
    }
  }
  return parseRoutePath(DEFAULT_ROUTE)
}

function readHashRoute() {
  const raw = typeof window !== 'undefined' ? window.location.hash : ''
  return parseRoutePath(raw)
}

/** Детальные листы отчёта: у них свои страницы и свой 3D-фокус (без индекса статей «Общего»). */
const DETAIL_SHEET_IDS = new Set(['monolith', 'facade', 'doors', 'premises', 'comparison'])

/** Лист отчёта — детальный: данные грузятся через /pages/:page, общая матрица «Общего» не нужна. */
export function isDetailSheet(sheetId = appState.sheetId) {
  return DETAIL_SHEET_IDS.has(String(sheetId || ''))
}

/** Листы отчёта: «Общее» + четыре стартовых листа; сервер может вернуть свой список. */
const DEFAULT_SHEET_ID = 'general'
const TEP_SHEET_ID = 'tep'
const COMPARISON_SHEET_ID = 'comparison'
const DEFAULT_REPORT_SHEETS = [
  { id: DEFAULT_SHEET_ID, name: 'Общее', order: 0 },
  { id: 'monolith', name: 'Монолит', order: 1 },
  { id: 'facade', name: 'Фасад', order: 2 },
  { id: 'doors', name: 'Двери', order: 3 },
  { id: 'premises', name: 'Помещения', order: 4 },
  { id: COMPARISON_SHEET_ID, name: 'Сопоставление помещений', order: 5 },
  { id: TEP_SHEET_ID, name: 'ТЭП', order: 6 },
]

function defaultSheetSettings(sheetId = '') {
  return {
    building: '',
    // На листе «ТЭП» пустые строки нужны сразу — значения вводятся «Довносом».
    includeEmpty: sheetId === TEP_SHEET_ID,
    search: '',
    viewer: {},
  }
}

function normalizeSheetSettings(raw, fallback = null) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const base = fallback || defaultSheetSettings()
  return {
    building: String(source.building ?? base.building ?? '').trim(),
    includeEmpty: Boolean(source.includeEmpty ?? base.includeEmpty ?? false),
    search: String(source.search ?? base.search ?? ''),
    viewer: source.viewer && typeof source.viewer === 'object' && !Array.isArray(source.viewer)
      ? { ...(base.viewer || {}), ...source.viewer }
      : { ...(base.viewer || {}) },
  }
}

/**
 * Ручные корректировки BIM: `{ [building]: { [pathId]: number } }`;
 * ключ `''` — общая карта без корпуса (ТЭП, старые плоские данные).
 * Плоский старый формат `{ [pathId]: number }` тоже понимаем.
 */
export function normalizeDovnos(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const result = {}
  const add = (scope, rawPath, rawValue) => {
    const pathId = String(rawPath ?? '').trim()
    if (!pathId) return
    const value = Number(rawValue)
    if (!Number.isFinite(value) || value === 0) return
    if (!result[scope]) result[scope] = {}
    result[scope][pathId] = Math.round(value * 1000) / 1000
  }
  for (const [rawScope, rawValue] of Object.entries(source)) {
    if (rawValue && typeof rawValue === 'object' && !Array.isArray(rawValue)) {
      const scope = String(rawScope ?? '').trim()
      const before = { ...(result[scope] || {}) }
      for (const [rawPath, pathValue] of Object.entries(rawValue)) add(scope, rawPath, pathValue)
      if (Object.keys(before).length) result[scope] = { ...before, ...(result[scope] || {}) }
    } else {
      add('', rawScope, rawValue)
    }
  }
  return result
}

/** Источник довносов отчёта: `service` — этот сервис, `external` — внешний. */
export function normalizeDovnosSource(raw) {
  return String(raw ?? '').trim().toLowerCase() === 'external' ? 'external' : 'service'
}

export function normalizeDovnosCalculationId(raw) {
  return String(raw ?? '').trim().slice(0, 120)
}

function normalizeSheets(raw) {
  const source = Array.isArray(raw) ? raw : null
  const list = source || DEFAULT_REPORT_SHEETS
  const result = []
  const ids = new Set()
  const names = new Set()
  for (const item of list) {
    const rawName = String(item?.name ?? '').trim()
    if (!rawName) continue
    let id = String(item?.id ?? '').trim()
    if (!id) id = rawName === 'Общее' ? DEFAULT_SHEET_ID : rawName
    if (rawName.toLowerCase() === 'общее') id = DEFAULT_SHEET_ID
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(id)) id = DEFAULT_SHEET_ID
    if (ids.has(id)) continue
    const name = id === DEFAULT_SHEET_ID ? 'Общее' : rawName
    if (names.has(name.toLowerCase())) continue
    ids.add(id)
    names.add(name.toLowerCase())
    result.push({ id, name, order: Number(item?.order) || 0 })
  }
  if (!ids.has(DEFAULT_SHEET_ID)) result.unshift({ id: DEFAULT_SHEET_ID, name: 'Общее', order: 0 })
  const general = result.find((sheet) => sheet.id === DEFAULT_SHEET_ID)
  const rest = result
    .filter((sheet) => sheet.id !== DEFAULT_SHEET_ID)
    .sort((a, b) => (a.order || 0) - (b.order || 0) || a.name.localeCompare(b.name, 'ru'))
  return [{ ...general, order: 0 }, ...rest.map((sheet, index) => ({ ...sheet, order: index + 1 }))]
}

export function reportSheets(report = appState.report) {
  return normalizeSheets(report?.settings?.sheets)
}

function fromStorage(key, fallback = '') {
  try {
    const value = window.localStorage.getItem(key)
    return value === null ? fallback : value
  } catch {
    return fallback
  }
}

function toStorage(key, value) {
  try {
    window.localStorage.setItem(key, String(value))
  } catch {
    /* localStorage может быть недоступен */
  }
}

/** Мультивыбор моделей: [{ modelId, modelName, versionId, versionIndex }] */
function readSelectedModels() {
  try {
    const raw = fromStorage(LS.selectedModels, '')
    if (raw) {
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed)) {
        return parsed.filter((item) => item && item.modelId)
      }
    }
  } catch {
    /* повреждённое значение — падаем на старую схему */
  }
  const legacyId = fromStorage(LS.legacyModelId)
  if (legacyId) {
    return [
      {
        modelId: legacyId,
        modelName: fromStorage(LS.legacyModelName),
        versionId: fromStorage(LS.legacyVersionId),
        versionIndex: Number(fromStorage(LS.legacyVersionIndex, '0')) || 0,
      },
    ]
  }
  return []
}

function emptyGeneral() {
  return {
    kpi: { elements: 0, typesWithData: 0, volume: 0, area: 0 },
    units: [],
    buildings: [],
    scope: null,
    meta: { positions: 0, levels: 4 },
    rows: [],
    flat: [],
    activeSets: [],
  }
}

const initialRoute = readHashRoute()

export const appState = reactive({
  route: initialRoute.path,
  routeInfo: initialRoute,
  appliedRoute: '',
  page: initialRoute.page,
  reportId: initialRoute.reportId,
  section: initialRoute.section,
  /** текущий лист отчёта (страница «Общее»/«Монолит»/…); для конструктора не меняется */
  sheetId: initialRoute.sheetId || DEFAULT_SHEET_ID,
  /** временный запрет навигации (несохранённые позиции); возвращает false, чтобы отменить переход */
  beforeLeave: null,
  initialized: false,
  bootError: null,

  /* ------- отчёты ------- */
  reports: [],
  /** поддерживаемые типы отчётов и их базовые форматы: [{ value, label, sheets }] */
  reportTypes: [],
  reportsLoading: false,
  /** список отчётов хотя бы раз загружен (успешно или с ошибкой) */
  reportsLoaded: false,
  reportsError: null,
  reportCreating: false,
  report: null,
  reportSets: [],
  /** версия данных текущего отчёта: dataVersion из GET /api/reports/:id (ключ клиентского кэша) */
  reportDataVersion: '',
  reportLoading: false,
  reportError: null,
  reportRecalculating: false,
  reportRefreshing: false,
  /** Идёт общий цикл «Обновить данные» (каталог → синхронизация → снимок отчёта). */
  dataRefreshing: false,

  /* статус / токен / источник */
  status: null,
  statusLoading: false,
  statusError: null,

  /* ------- мультивыбор моделей (главное состояние страницы «Общее») ------- */
  /** @type {Array<{modelId:string, modelName:string, versionId?:string, versionIndex?:number}>} */
  selectedModels: readSelectedModels(),
  /** модель, показанная в 3D (одна из выбранных; TanglViewer single-version) */
  viewerModelId: fromStorage(LS.viewerModelId),

  /* совместимость с одиночным выбором: первая выбранная / модель в 3D */
  selectedModelId: '',
  selectedModelName: '',
  selectedVersionId: '',
  selectedVersionIndex: 0,
  selectedVersionDate: '',

  /* страница «Модели» */
  models: [],
  modelsTotal: 0,
  modelsPage: 1,
  modelsPageSize: 25,
  modelsSearch: '',
  modelsUpdatedAt: null,
  modelsLoading: false,
  modelsError: null,
  modelsRefreshing: false,
  /** серверная сортировка списка моделей: ключ + направление ('' = порядок API) */
  modelsSortKey: fromStorage(LS.modelsSortKey, ''),
  modelsSortDir: fromStorage(LS.modelsSortDir, ''),

  /* отчёт «Общее» */
  general: null,
  generalLoading: false,
  generalLoadingReportId: null,
  generalLoadingSheet: null,
  generalError: null,
  building: fromStorage(LS.building),
  includeEmpty: fromStorage(LS.includeEmpty, '0') === '1',
  search: '',

  /* выбранная строка матрицы */
  selection: {
    rowId: null,
    row: null,
    /** ElNum всех выбранных наборов (для drawer/совместимости) */
    elNums: [],
    /** [{elNum, modelVersionId, setId}] — с привязкой к версии для фильтрации в 3D */
    elNumItems: [],
    idsTotal: 0,
    loading: false,
    error: null,
  },

  /* нижний drawer со списком элементов */
  drawer: {
    open: false,
    loading: false,
    error: null,
    data: null,
    articleLabel: '',
    highlightedElNum: null,
    highlightedVersionId: '',
    /** серверные фильтры по столбцам (пустые значения отброшены) */
    filters: {},
    /** общий поиск по элементам (сохраняется при смене фильтров) */
    search: '',
    /** всего элементов статьи без column-фильтров (totalAll из ответа API) */
    totalAll: null,
    /** серверная сортировка элементов: { key, dir, sortType } (key '' = без сортировки) */
    sort: { key: '', dir: '', sortType: '' },
  },

  /** ElNum, пришедшие кликом из 3D-вьюера (нумерация getTable показанной версии). */
  viewerFocusElNums: [],
  viewerFocusVersionId: '',
  /** Мультимодельная сцена: [{modelVersionId, elNum}] — приоритетная подсветка. */
  viewerFocusItems: [],

  /** Индекс `versionId|ElNum` → лист статьи (клик в 3D подсвечивает строку матрицы). */
  selectionIndex: { status: 'idle', size: 0, key: '' },

  /* синхронизированные наборы */
  syncSets: [],
  syncSetsLoading: false,

  /** Счётчик «данные обновились» — страницы/компоненты перезапрашивают данные. */
  revision: 0,

  toast: null,
})

let toastTimer = null

export function showToast(text, type = 'info', timeout = 4200) {
  appState.toast = { text, type, id: Date.now() }
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => {
    appState.toast = null
  }, timeout)
}

/* ------------------------------------------------------------------ */
/* выбор моделей: утилиты                                              */
/* ------------------------------------------------------------------ */
export function findSyncSetById(setId) {
  if (setId === undefined || setId === null || setId === '') return null
  return appState.syncSets.find((set) => String(set.setId) === String(setId)) || null
}

function currentSource() {
  return appState.status?.activeSource || 'tangl'
}

export function activeSyncSets() {
  const source = currentSource()
  return appState.syncSets.filter((set) => set.source === source || (source === 'tangl' && isSyntheticSet(set)))
}

/** Самый свежий синхронизированный набор модели (для глобального выбора и синка). */
export function findSyncSet(modelId) {
  if (!modelId) return null
  const items = activeSyncSets().filter((set) => String(set.modelId) === String(modelId))
  if (!items.length) return null
  return items.reduce((best, set) => {
    if (!best) return set
    const bestVersion = Number(best.versionIndex) || 0
    const setVersion = Number(set.versionIndex) || 0
    if (setVersion !== bestVersion) return setVersion > bestVersion ? set : best
    return Number(set.setId) > Number(best.setId) ? set : best
  }, null)
}

/** Синтетический набор (демо/mock): реального источника данных у него нет. */
export function isSyntheticSet(set) {
  return set?.source === 'demo' || set?.source === 'mock'
}

/** Набор источника BimContour: выгружен Revit-плагином и хранится локально. */
export function isNativeSet(set) {
  return set?.source === 'bimcontour'
}

/** Набор можно открыть в Tangl Viewer (только данные Tangl Cloud). */
export function isTanglViewerSet(set) {
  return Boolean(set) && !isSyntheticSet(set) && !isNativeSet(set)
}

/** Модель выбора относится к синтетическому набору — синхронизировать её нечего. */
export function isSyntheticModel(model) {
  if (!model?.modelId) return false
  const snapshot = model.setId ? findSyncSetById(model.setId) : null
  return isSyntheticSet(snapshot) || isSyntheticSet(findSyncSet(model.modelId))
}

/** Модели из выбора, для которых уже есть синхронизированный набор. */
export function selectedSyncedModels() {
  const result = []
  for (const model of appState.selectedModels) {
    // В отчёте model.setId — снимок конкретной версии, не «самый свежий» набор.
    const set = model.setId ? findSyncSetById(model.setId) : findSyncSet(model.modelId)
    if (!set) continue
    result.push({
      modelId: set.modelId || model.modelId,
      modelName: set.modelName || model.modelName,
      setId: set.setId,
      versionId: set.versionId,
      versionIndex: set.versionIndex,
      versionDate: set.versionDate,
      elements: set.elements,
      syncedAt: set.syncedAt,
      source: set.source,
    })
  }
  return result
}

/** Модели из выбора, которые ещё не загружены. */
export function selectedUnsyncedModels() {
  return appState.selectedModels
    .filter((model) => !(model.setId ? findSyncSetById(model.setId) : findSyncSet(model.modelId)))
    .map((model) => ({ ...model }))
}

/** setId выбранных и загруженных моделей: [2, 3] */
export function selectedSetIds() {
  return selectedSyncedModels().map((model) => model.setId)
}

/** Сколько элементов в выбранных наборах (для подписи, до загрузки отчёта). */
export function selectedElementsCount() {
  return selectedSyncedModels().reduce((acc, model) => acc + (Number(model.elements) || 0), 0)
}

/** Информация о модели, показанной в 3D. */
export function viewerModelInfo() {
  const synced = selectedSyncedModels()
  if (!synced.length) return null
  return synced.find((model) => String(model.modelId) === String(appState.viewerModelId)) || synced[0]
}

export function getViewerVersionId() {
  return viewerModelInfo()?.versionId || ''
}

/** Элементы выбранной статьи, относящиеся к указанной версии (для сцены 3D). */
export function selectionElNumsForViewer(versionId = getViewerVersionId()) {
  if (!versionId) return []
  return selectionItemsForViewer()
    .filter((item) => !item.modelVersionId || item.modelVersionId === versionId)
    .map((item) => item.elNum)
}

/** Все элементы выбранной статьи как [{modelVersionId, elNum}] — для мультимодельной сцены. */
export function selectionItemsForViewer() {
  const seen = new Set()
  const result = []
  for (const item of appState.selection.elNumItems || []) {
    const key = `${item.modelVersionId || ''}|${item.elNum}`
    if (seen.has(key)) continue
    seen.add(key)
    result.push({ modelVersionId: item.modelVersionId || '', elNum: item.elNum })
  }
  return result
}

/** Что подсвечивать в 3D: клик из 3D/drawer имеет приоритет над выбранной статьёй. */
export function viewerSelectionItems() {
  if (appState.viewerFocusItems.length) return appState.viewerFocusItems.slice()
  return selectionItemsForViewer()
}

/** Задача синхронизации для всех выбранных моделей (items[] одного POST /api/sync).
 *  Версия не фиксируется: сервер берёт последнюю из каталога, иначе новая версия
 *  модели никогда не синхронизируется (старый набор уже есть → пропуск).
 *  Синтетические наборы (демо/mock) пропускаются: синхронизировать их не из чего. */
export function syncTargets() {
  const targets = []
  for (const model of appState.selectedModels) {
    if (isSyntheticModel(model)) continue
    targets.push({ modelId: model.modelId })
  }
  return targets
}

/** Legacy-поля (первая выбранная / модель в 3D) — для обратной связи строк. */
function syncLegacyFields() {
  const info = viewerModelInfo()
  appState.selectedModelId = info?.modelId || ''
  appState.selectedModelName = info?.modelName || ''
  appState.selectedVersionId = info?.versionId || ''
  appState.selectedVersionIndex = info?.versionIndex || 0
  appState.selectedVersionDate = info?.versionDate || ''
}

function persistSelection() {
  // Выбор внутри отчёта — часть снимка отчёта, глобальный выбор в localStorage не трогаем.
  if (!appState.reportId) {
    toStorage(LS.selectedModels, JSON.stringify(appState.selectedModels))
    toStorage(LS.viewerModelId, appState.viewerModelId || '')
  }
  syncLegacyFields()
}

export function isModelSelected(modelId) {
  return reportModelSelection().some((model) => String(model.modelId) === String(modelId))
}

const pendingReportModels = reactive(new Map())
const reportModelTasks = new Map()
const reportModelKey = (reportId, source) => `${reportId}:${source}`

export function reportModelSelection() {
  return pendingReportModels.get(reportModelKey(appState.reportId, currentSource())) || appState.selectedModels
}

function queueReportModels(models) {
  const reportId = appState.reportId
  const source = currentSource()
  const key = reportModelKey(reportId, source)
  const date = (model) => Date.parse(model.versionDate || findSyncSet(model.modelId)?.versionDate) || 0
  pendingReportModels.set(key, [...models].sort((a, b) => date(b) - date(a)))
  if (reportModelTasks.has(key)) return reportModelTasks.get(key)

  const task = (async () => {
    // Собираем быстрые клики в один PUT. Пока он выполняется, следующий список
    // формируется сразу из ожидающего выбора и отправляется после ответа.
    await new Promise((resolve) => setTimeout(resolve, 120))
    try {
      let desired
      do {
        desired = pendingReportModels.get(key)
        await updateReportModels(desired, { reportId, source })
      } while (pendingReportModels.get(key) !== desired)
    } finally {
      pendingReportModels.delete(key)
      reportModelTasks.delete(key)
    }
  })()
  reportModelTasks.set(key, task)
  return task
}

/** Пауза до кадра, чтобы браузер успел отрисовать статус/старые данные до тяжёлой
 *  перерисовки (двойной rAF; таймер страхует от замороженного rAF в фоне). */
function nextPaint() {
  return new Promise((resolve) => {
    let done = false
    const finish = () => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(finish, 100)
    requestAnimationFrame(() => requestAnimationFrame(finish))
  })
}

/**
 * Сохранить выбор моделей текущего отчёта на сервере. Сервер фиксирует свежие
 * наборы и пересчитывает совпадения, поэтому после ответа обновляем контекст.
 *
 * Загрузка после переключения моделей — асинхронная и по кадрам: пока новые
 * данные едут, на экране остаются старая матрица и 3D-сцена. Затем матрица
 * обновляется, браузер успевает её отрисовать, и только после этого меняется
 * выбор моделей — это запускает перезагрузку сцены вьюера отдельной задачей.
 */
async function updateReportModels(models, { reportId, source }) {
  const isCurrent = () => appState.reportId === reportId && currentSource() === source
  const sheetId = appState.sheetId || DEFAULT_SHEET_ID
  const building = appState.building || ''
  if (isCurrent()) {
    flushReportSettingsSave()
    appState.reportRecalculating = true
  }
  try {
    let result = await api.reportModels(
      reportId,
      models.map((model) => ({ modelId: model.modelId, modelName: model.modelName })),
      source,
    )
    if (!isCurrent()) return true
    if (result.source && result.source !== source) result = await api.report(reportId)
    if (!isCurrent()) return true

    const sets = Array.isArray(result.sets) ? result.sets : []
    const setIds = sets.map((set) => set.set_id).filter((id) => id !== undefined && id !== null)

    /* Сначала подтягиваем новые данные отчёта, не трогая старую матрицу/сцену. */
    let general = emptyGeneral()
    let generalError = ''
    try {
      if (setIds.length && !isDetailSheet(sheetId)) {
        general = await api.reportGeneral({
          reportId,
          sheet: sheetId,
          setIds: setIds.join(','),
          building: building || undefined,
          includeEmpty: 1,
        })
      }
    } catch (error) {
      generalError = error.message
    }
    if (!isCurrent()) return true

    /* Свежий general сохраняем в клиентский кэш под новой dataVersion и новым
       составом наборов — следующий вход/перезагрузка будут быстрыми. */
    if (!generalError && setIds.length && !isDetailSheet(sheetId) && apiState.mode === 'live') {
      const dataVersion = result?.dataVersion || general?.meta?.dataVersion || ''
      if (dataVersion) {
        putCachedReport(
          generalCacheKey({ reportId, sheetId, setIds, building }),
          dataVersion,
          general,
        )
      }
    }

    /* Даём отрисоваться фиксированному статусу «Пересчёт…» поверх старых данных. */
    await nextPaint()
    if (!isCurrent()) return true

    clearSelection()
    closeDrawer()
    applyReportDetail(result, { applyFilters: false, applyModels: false })
    if (generalError) {
      appState.generalError = generalError
    } else {
      appState.general = general
      appState.generalError = null
      resetSelectionIndex()
      /* Если ответ PUT /models не принёс dataVersion, берём её из meta general. */
      if (!appState.reportDataVersion) {
        const generalVersion = general?.meta?.dataVersion || ''
        if (generalVersion) appState.reportDataVersion = generalVersion
      }
    }
    /* Матрица отрисована — отдельным кадром запускаем пересоздание 3D-сцены. */
    await nextTick()
    await nextPaint()
    if (!isCurrent()) return true
    applyReportSelection(sets)
    if (!generalError) scheduleSelectionIndex()
    await nextTick()

    return true
  } catch (error) {
    showToast(`Не удалось изменить модели отчёта: ${error.message}`, 'error', 7000)
    return false
  } finally {
    if (isCurrent()) appState.reportRecalculating = false
  }
}

export function setViewerModel(modelId) {
  const synced = selectedSyncedModels()
  const next = synced.find((model) => String(model.modelId) === String(modelId)) || synced[0]
  appState.viewerModelId = next?.modelId || ''
  appState.viewerFocusElNums = []
  appState.viewerFocusVersionId = ''
  persistSelection()
}

function normalizeSelection() {
  // убираем дубли и мусор
  const seen = new Set()
  appState.selectedModels = appState.selectedModels.filter((model) => {
    if (!model?.modelId || seen.has(String(model.modelId))) return false
    seen.add(String(model.modelId))
    return true
  })
  // синхронизированная версия важнее локально записанной latest,
  // но внутри отчёта версия зафиксирована снимком (model.setId) и не подменяется.
  for (const model of appState.selectedModels) {
    if (appState.reportId && model.setId) continue
    const set = findSyncSet(model.modelId)
    if (set) {
      model.modelName = model.modelName || set.modelName
      model.versionId = set.versionId
      model.versionIndex = set.versionIndex
    }
  }
  if (!appState.selectedModels.some((model) => String(model.modelId) === String(appState.viewerModelId))) {
    appState.viewerModelId = appState.selectedModels[0]?.modelId || ''
  }
  persistSelection()
}

/** Добавить/убрать модель в мультивыборе. Принимает объект из /api/models или свой. */
export async function toggleModelSelection(model) {
  if (!model) return
  const modelId = model.id || model.modelId
  if (!modelId) return

  if (appState.reportId) {
    const exists = isModelSelected(modelId)
    if (!exists && !findSyncSet(modelId)) {
      showToast('Модель ещё не синхронизирована — загрузите её на странице «Модели»', 'warn', 5000)
      return
    }
    const selection = reportModelSelection()
    const next = exists
      ? selection.filter((item) => String(item.modelId) !== String(modelId))
      : [...selection, { modelId, modelName: model.name || model.modelName || '' }]
    await queueReportModels(next)
    return
  }

  const index = appState.selectedModels.findIndex(
    (item) => String(item.modelId) === String(modelId),
  )
  if (index >= 0) {
    appState.selectedModels.splice(index, 1)
    showToast(`Модель убрана из выбора`, 'info', 1800)
  } else {
    const set = findSyncSet(modelId)
    const latest = model.latest || (model.versions || [])[0] || null
    appState.selectedModels.push({
      modelId,
      modelName: model.name || model.modelName || set?.modelName || '',
      versionId: set?.versionId || latest?.id || model.versionId || '',
      versionIndex: set?.versionIndex ?? latest?.versionIndex ?? model.versionIndex ?? 0,
    })
    showToast(
      `Модель добавлена в выбор${model.name ? ': ' + model.name : ''}`,
      'info',
      1800,
    )
  }
  normalizeSelection()
  loadGeneral()
}

export async function addModelSelection(model) {
  if (!model) return
  const modelId = model.id || model.modelId
  if (!modelId || isModelSelected(modelId)) return
  if (appState.reportId) {
    await toggleModelSelection(model)
    return
  }
  appState.selectedModels.push({
    modelId,
    modelName: model.name || model.modelName || '',
    versionId: model.latest?.id || model.versionId || '',
    versionIndex: model.latest?.versionIndex ?? model.versionIndex ?? 0,
  })
  normalizeSelection()
  loadGeneral()
}

export async function removeModelSelection(modelId) {
  const selection = reportModelSelection()
  const index = selection.findIndex(
    (model) => String(model.modelId) === String(modelId),
  )
  if (index < 0) return
  if (appState.reportId) {
    await toggleModelSelection({ id: modelId, modelName: selection[index].modelName })
    return
  }
  appState.selectedModels.splice(index, 1)
  normalizeSelection()
  loadGeneral()
}

/** «Все» — все синхронизированные модели (наборы). */
export async function selectAllSyncedModels() {
  if (appState.reportId) {
    const seen = new Set()
    const models = []
    for (const set of activeSyncSets()) {
      if (!set.modelId || seen.has(String(set.modelId))) continue
      seen.add(String(set.modelId))
      models.push({ modelId: set.modelId, modelName: set.modelName })
    }
    await queueReportModels(models)
    return
  }
  appState.selectedModels = activeSyncSets().map((set) => ({
    modelId: set.modelId,
    modelName: set.modelName,
    versionId: set.versionId,
    versionIndex: set.versionIndex,
  }))
  appState.viewerModelId = appState.selectedModels[0]?.modelId || ''
  normalizeSelection()
  loadGeneral()
}

export async function clearModelSelection() {
  if (appState.reportId) {
    await queueReportModels([])
    return
  }
  appState.selectedModels = []
  appState.viewerModelId = ''
  syncLegacyFields()
  persistSelection()
  loadGeneral()
}

/** Первичное заполнение глобального выбора: из localStorage, иначе все синхронизированные наборы. */
async function ensureSelection() {
  if (appState.reportId) return
  if (!appState.selectedModels.length) {
    if (appState.syncSets.length) {
      appState.selectedModels = appState.syncSets.map((set) => ({
        modelId: set.modelId,
        modelName: set.modelName,
        versionId: set.versionId,
        versionIndex: set.versionIndex,
      }))
    } else if (appState.models.length) {
      const model = appState.models.find((item) => item.synced) || appState.models[0]
      const latest = model.latest || (model.versions || [])[0] || null
      appState.selectedModels = [
        {
          modelId: model.id,
          modelName: model.name,
          versionId: latest?.id || '',
          versionIndex: latest?.versionIndex ?? 0,
        },
      ]
    }
  }
  normalizeSelection()
}

/* ------------------------------------------------------------------ */
/* отчёты                                                              */
/* ------------------------------------------------------------------ */
let reportSettingsTimer = null
let pendingReportSettings = {}
/** Несохранённые довносы `{ [building]: { [pathId]: number } }`; 0 означает «удалить». */
let pendingDovnos = {}
/** Предыдущие значения для отката: ключ `scope\u0001pathId` → число. */
const pendingDovnosPrev = new Map()

/** Дополнить настройки отчёта листами и настройками листов (для старых ответов/mock). */
function ensureReportSettings(report) {
  if (!report) return
  const settings = report.settings && typeof report.settings === 'object' ? report.settings : {}
  settings.sheets = normalizeSheets(settings.sheets)
  const rawSheetSettings = settings.sheetSettings && typeof settings.sheetSettings === 'object' && !Array.isArray(settings.sheetSettings)
    ? settings.sheetSettings
    : {}
  const sheetSettings = {}
  for (const sheet of settings.sheets) {
    const fallback = sheet.id === DEFAULT_SHEET_ID
      ? {
          building: String(settings.building ?? '').trim(),
          includeEmpty: Boolean(settings.includeEmpty),
          search: String(settings.search ?? ''),
          viewer: settings.viewer && typeof settings.viewer === 'object' ? { ...settings.viewer } : {},
        }
      : defaultSheetSettings(sheet.id)
    sheetSettings[sheet.id] = normalizeSheetSettings(rawSheetSettings[sheet.id], fallback)
  }
  settings.sheetSettings = sheetSettings
  settings.dovnos = normalizeDovnos(settings.dovnos)
  settings.dovnosSource = normalizeDovnosSource(settings.dovnosSource)
  settings.dovnosCalculationId = normalizeDovnosCalculationId(settings.dovnosCalculationId)
  const general = sheetSettings[DEFAULT_SHEET_ID]
  settings.building = general.building
  settings.includeEmpty = general.includeEmpty
  settings.search = general.search
  settings.viewer = general.viewer
  report.settings = settings
}

/** Настройки текущего листа (срез/поиск/скрыть пустые/графика). */
export function currentSheetSettings() {
  ensureReportSettings(appState.report)
  return normalizeSheetSettings(
    appState.report?.settings?.sheetSettings?.[appState.sheetId],
    defaultSheetSettings(appState.sheetId),
  )
}

/** Метаданные текущего листа из ответа отчёта. */
export function currentSheetInfo() {
  const sheets = reportSheets()
  const meta = new Map(
    (Array.isArray(appState.report?.sheets) ? appState.report.sheets : [])
      .map((sheet) => [sheet.id, sheet]),
  )
  const withCounts = sheets.map((sheet) => {
    const counts = meta.get(sheet.id)
    if (!counts) return sheet
    const enriched = { ...sheet }
    if (counts.positionsCount !== undefined) enriched.positionsCount = counts.positionsCount
    if (counts.enabledPositionsCount !== undefined) enriched.enabledPositionsCount = counts.enabledPositionsCount
    return enriched
  })
  return withCounts.find((sheet) => sheet.id === appState.sheetId) || withCounts[0] || { id: DEFAULT_SHEET_ID, name: 'Общее' }
}

function applyCurrentSheetSettings() {
  const settings = currentSheetSettings()
  appState.building = settings.building || ''
  appState.includeEmpty = Boolean(settings.includeEmpty)
  appState.search = settings.search || ''
}

function ensureCurrentSheet() {
  const sheets = reportSheets()
  if (!sheets.some((sheet) => sheet.id === appState.sheetId)) {
    appState.sheetId = sheets[0]?.id || DEFAULT_SHEET_ID
  }
}

/** Выбор моделей из снимка отчёта: серверные наборы → appState.selectedModels. */
function applyReportSelection(sets) {
  appState.selectedModels = (sets || []).map((set) => ({
    modelId: set.model_id,
    modelName: set.model_name,
    versionId: set.version_id,
    versionIndex: set.version_index,
    versionDate: set.version_date,
    setId: set.set_id,
  }))
  if (!appState.selectedModels.some((model) => String(model.modelId) === String(appState.viewerModelId))) {
    appState.viewerModelId = appState.selectedModels[0]?.modelId || ''
  }
  syncLegacyFields()
}

/** Применить ответ /api/reports/:id: метаданные, снимок наборов и выбор моделей. */
function applyReportDetail(detail, { applyFilters = false, applyModels = true } = {}) {
  const report = detail?.report || null
  const sets = detail?.sets || []
  /* dataVersion — версия данных отчёта; без неё (mock) клиентский кэш отключён. */
  appState.reportDataVersion = detail?.dataVersion || ''
  appState.report = report
  appState.reportSets = sets
  if (report?.id) appState.reportId = report.id
  ensureReportSettings(report)
  ensureCurrentSheet()

  if (applyFilters && report) applyCurrentSheetSettings()

  /* applyModels=false — обновить только метаданные/снимок, оставив старую сцену и
     матрицу на экране до готовности новых данных (асинхронная перезагрузка после
     смены моделей отчёта). */
  if (applyModels) applyReportSelection(sets)
}

/** Обновить только метаданные отчёта (после сохранения настроек/позиций). */
export function refreshCurrentReportMeta(detail = null) {
  if (!detail?.report) return
  /* Ответы без dataVersion (например, сохранение настроек) не сбрасывают версию. */
  if (detail.dataVersion) appState.reportDataVersion = detail.dataVersion
  appState.report = detail.report
  if (Array.isArray(detail.sets)) appState.reportSets = detail.sets
  ensureReportSettings(appState.report)
  ensureCurrentSheet()
}

let reportsListTask = null
let reportsListSeq = 0

/**
 * Загрузить реестр отчётов. Повторный вызов во время уже идущего запроса
 * переиспользует его (без второго GET /api/reports); force — принудительно
 * перезапросить (создание/восстановление/ручное обновление).
 */
export async function loadReportsList({ force = false } = {}) {
  if (reportsListTask && !force) return reportsListTask
  const seq = ++reportsListSeq
  appState.reportsLoading = true
  appState.reportsError = null
  let task = null
  task = (async () => {
    try {
      const result = await api.reports()
      if (seq !== reportsListSeq) return
      appState.reports = result.items || []
      if (Array.isArray(result.types)) appState.reportTypes = result.types
    } catch (error) {
      if (seq === reportsListSeq) appState.reportsError = error.message
    } finally {
      if (seq === reportsListSeq) {
        appState.reportsLoading = false
        appState.reportsLoaded = true
        if (reportsListTask === task) reportsListTask = null
      }
    }
  })()
  reportsListTask = task
  return task
}

export async function createReport({ name, type = null, copyFromId = null } = {}) {
  appState.reportCreating = true
  try {
    const result = await api.reportCreate({ name, type, copyFromId })
    await loadReportsList({ force: true })
    return result
  } finally {
    appState.reportCreating = false
  }
}

export async function enterReport(reportId) {
  const id = Number(reportId)
  if (!Number.isInteger(id) || id <= 0) return
  const routeSheet = appState.routeInfo?.sheetId || DEFAULT_SHEET_ID
  if (String(appState.report?.id) === String(id) && appState.general && appState.sheetId === routeSheet) return
  appState.sheetId = routeSheet

  clearSelection()
  closeDrawer()
  appState.reportLoading = true
  appState.reportError = null
  appState.reportDataVersion = ''
  appState.general = null
  appState.generalError = null
  resetSelectionIndex()

  try {
    let detail = await api.report(id)
    if (appState.reportId !== id && appState.reportId !== null) {
      appState.selectedModels = []
    }
    applyReportDetail(detail, { applyFilters: true })
    if (detail.report?.needsRecalc) {
      appState.reportRecalculating = true
      try {
        detail = await api.reportRecalculate(id)
        applyReportDetail(detail, { applyFilters: false })
      } catch (error) {
        showToast(`Не удалось пересчитать отчёт: ${error.message}`, 'error', 8000)
        appState.reportError = error.message
      } finally {
        appState.reportRecalculating = false
      }
    }
    await loadGeneral()
  } catch (error) {
    appState.reportError = error.message
    showToast(`Не удалось открыть отчёт: ${error.message}`, 'error', 8000)
  } finally {
    appState.reportLoading = false
  }
}

export function leaveReport() {
  if (!appState.reportId && !appState.report) return
  flushReportSettingsSave()
  appState.reportId = null
  appState.report = null
  appState.reportSets = []
  appState.reportDataVersion = ''
  appState.reportError = null
  appState.reportLoading = false
  appState.reportRecalculating = false
  appState.reportRefreshing = false
  appState.general = null
  appState.generalError = null
  appState.generalLoading = false
  appState.generalLoadingReportId = null
  appState.generalLoadingSheet = null
  appState.sheetId = DEFAULT_SHEET_ID
  resetSelectionIndex()
  clearSelection()
  closeDrawer()
  // Вне отчёта действует глобальный выбор моделей для синхронизации и «Моделей».
  appState.selectedModels = readSelectedModels()
  appState.viewerModelId = fromStorage(LS.viewerModelId)
  normalizeSelection()
}

function scheduleReportSave(delay = 450) {
  if (reportSettingsTimer) clearTimeout(reportSettingsTimer)
  reportSettingsTimer = setTimeout(() => {
    reportSettingsTimer = null
    flushReportSettingsSave()
  }, delay)
}

/** Сохранить настройки текущего листа (срез/поиск/графика) с дебаунсом. */
export function queueReportSettingsSave(patch, { delay = 450 } = {}) {
  if (!appState.reportId || !patch) return
  const sheetId = appState.sheetId || DEFAULT_SHEET_ID
  if (appState.report) {
    ensureReportSettings(appState.report)
    const settings = appState.report.settings
    const current = normalizeSheetSettings(settings.sheetSettings[sheetId], defaultSheetSettings(sheetId))
    settings.sheetSettings[sheetId] = normalizeSheetSettings({
      ...current,
      ...patch,
      viewer: patch.viewer ? { ...current.viewer, ...patch.viewer } : current.viewer,
    }, current)
    if (sheetId === DEFAULT_SHEET_ID) {
      const general = settings.sheetSettings[DEFAULT_SHEET_ID]
      settings.building = general.building
      settings.includeEmpty = general.includeEmpty
      settings.search = general.search
      settings.viewer = general.viewer
    }
  }
  const pending = pendingReportSettings[sheetId] || {}
  pendingReportSettings[sheetId] = {
    ...pending,
    ...patch,
    viewer: patch.viewer ? { ...(pending.viewer || {}), ...patch.viewer } : pending.viewer,
  }
  scheduleReportSave(delay)
}

export function flushReportSettingsSave() {
  if (reportSettingsTimer) {
    clearTimeout(reportSettingsTimer)
    reportSettingsTimer = null
  }
  const reportId = appState.reportId
  const sheetSettings = pendingReportSettings
  const dovnosPatch = pendingDovnos
  const dovnosPrev = new Map(pendingDovnosPrev)
  pendingReportSettings = {}
  pendingDovnos = {}
  pendingDovnosPrev.clear()
  const hasSheetSettings = Boolean(sheetSettings && Object.keys(sheetSettings).length)
  const hasDovnos = Boolean(
    dovnosPatch
    && Object.values(dovnosPatch).some((map) => map && Object.keys(map).length),
  )
  if (!reportId || (!hasSheetSettings && !hasDovnos)) return Promise.resolve(null)
  const settings = {}
  if (hasSheetSettings) settings.sheetSettings = sheetSettings
  if (hasDovnos) settings.dovnos = dovnosPatch
  return api.reportUpdate(reportId, { settings }).then((result) => {
    if (appState.reportId === reportId) refreshCurrentReportMeta(result)
    return result
  }).catch((error) => {
    // Откатываем довносы, для которых не появилось более новых правок.
    for (const [key, previous] of dovnosPrev) {
      const sep = key.indexOf('\u0001')
      if (sep < 0) continue
      const scope = key.slice(0, sep)
      const pathId = key.slice(sep + 1)
      if (Object.hasOwn(pendingDovnos[scope] || {}, pathId)) continue
      applyDovnosLocal(pathId, previous, scope)
    }
    showToast(
      `Не удалось сохранить ${hasDovnos && !hasSheetSettings ? 'довнос' : 'настройки отчёта'}: ${error.message}`,
      'error',
      7000,
    )
    return null
  })
}

/** Найти листовую статью матрицы по pathId. */
function findGeneralLeaf(pathId) {
  const id = String(pathId || '')
  let found = null
  const walk = (nodes) => {
    for (const node of nodes || []) {
      if (node.level >= 3 && String(node.pathId) === id) {
        found = node
        return
      }
      if (node.children?.length) walk(node.children)
      if (found) return
    }
  }
  walk(appState.general?.rows)
  return found
}

const round3 = (value) => Math.round(Number(value) * 1000) / 1000

/**
 * Локально применить довнос: BIM статьи = BIM модели + довнос, родительские
 * суммы и итоги пересчитываются от листьев (сервер при следующей загрузке отдаст то же).
 */
function applyDovnosLocal(pathId, value, scope = appState.general?.dovnosScope) {
  const general = appState.general
  if (scope === null || scope === undefined) return
  const nextValue = Number.isFinite(Number(value)) ? round3(Number(value)) : 0
  let changed = false

  const recompute = (node) => {
    if (node.level < 3) {
      let bim = null
      let bimBase = null
      let dovnos = 0
      for (const child of node.children || []) {
        recompute(child)
        if (child.bim !== null && child.bim !== undefined) {
          bim = (bim === null ? 0 : bim) + Number(child.bim)
        }
        if (child.bimBase !== null && child.bimBase !== undefined) {
          bimBase = (bimBase === null ? 0 : bimBase) + Number(child.bimBase)
        }
        dovnos += Number(child.dovnos) || 0
      }
      node.bim = bim === null ? null : round3(bim)
      node.bimBase = bimBase === null ? null : round3(bimBase)
      node.dovnos = round3(dovnos)
      return
    }

    if (String(node.pathId) !== String(pathId)) return
    const previousDovnos = Number(node.dovnos) || 0
    const base = node.bimBase === undefined
      ? round3((Number(node.bim) || 0) - previousDovnos)
      : node.bimBase
    node.bimBase = base
    node.dovnos = nextValue
    node.bim = nextValue === 0 && !Number.isFinite(base)
      ? null
      : round3((Number(base) || 0) + nextValue)
    changed = true
  }

  if (general?.rows?.length && scope === general.dovnosScope) {
    for (const root of general.rows) recompute(root)
    if (changed) {
      // Новый массив заставляет пересчитать отфильтрованные копии строк в таблице
      // (иначе суммы групп останутся снимком старых значений).
      appState.general.rows = [...general.rows]
    }
  }

  // Настройки отчёта — для немедленного отражения и следующего сохранения.
  const settings = appState.report?.settings
  if (settings) {
    const map = normalizeDovnos(settings.dovnos)
    const scoped = { ...(map[scope] || {}) }
    if (nextValue) scoped[pathId] = nextValue
    else delete scoped[pathId]
    if (Object.keys(scoped).length) map[scope] = scoped
    else delete map[scope]
    // Изменение в корпусе забирает старый общий довнос этого pathId в корпус.
    if (scope !== '' && map[''] && Object.hasOwn(map[''], pathId)) {
      delete map[''][pathId]
      if (!Object.keys(map['']).length) delete map['']
    }
    settings.dovnos = map
  }
}

/**
 * Задать довнос статьи (ручная корректировка BIM). Значение применяется сразу,
 * сохранение в отчёт — с общим дебаунсом настроек.
 */
export function setReportDovnos(pathId, value) {
  const id = String(pathId ?? '').trim()
  const reportId = appState.reportId
  const parsed = Number(value)
  const scope = appState.general?.dovnosScope
  if (!id || !reportId || !Number.isFinite(parsed)) return
  if (appState.general?.dovnosEditable === false || scope === null || scope === undefined) return
  const next = round3(parsed)
  const leaf = findGeneralLeaf(id)
  const previous = Number(leaf?.dovnos) || 0
  if (next === previous) return
  const prevKey = `${scope}\u0001${id}`
  if (!pendingDovnosPrev.has(prevKey)) pendingDovnosPrev.set(prevKey, previous)
  if (!pendingDovnos[scope]) pendingDovnos[scope] = {}
  pendingDovnos[scope][id] = next
  applyDovnosLocal(id, next, scope)
  scheduleReportSave()
}

/**
 * Выбрать источник довносов отчёта (этот сервис или внешний).
 * Значение сразу применяется локально и сохраняется в настройках отчёта.
 */
export async function setDovnosSource(source) {
  const next = normalizeDovnosSource(source)
  const reportId = appState.reportId
  if (!reportId) return false
  ensureReportSettings(appState.report)
  const previous = normalizeDovnosSource(appState.report?.settings?.dovnosSource)
  if (previous === next) return true
  // Сначала сохраняем отложенные настройки листов, иначе ответ об отчёте
  // перезапишет их локальное состояние до следующего flush.
  await flushReportSettingsSave()
  if (String(appState.reportId) !== String(reportId)) return false
  ensureReportSettings(appState.report)
  if (appState.report?.settings) appState.report.settings.dovnosSource = next
  try {
    const result = await api.reportUpdate(reportId, { settings: { dovnosSource: next } })
    if (String(appState.reportId) === String(reportId)) refreshCurrentReportMeta(result)
    showToast(
      `Источник довносов: ${next === 'external' ? 'внешний сервис' : 'этот сервис'}`,
      'success',
      4000,
    )
    return true
  } catch (error) {
    if (String(appState.reportId) === String(reportId)) {
      ensureReportSettings(appState.report)
      if (appState.report?.settings) appState.report.settings.dovnosSource = previous
    }
    showToast(`Не удалось сохранить источник довносов: ${error.message}`, 'error', 7000)
    return false
  }
}

/** Выбранный расчёт внешнего источника довносов (пусто — последний/по имени отчёта). */
export async function setDovnosCalculationId(calculationId) {
  const next = normalizeDovnosCalculationId(calculationId)
  const reportId = appState.reportId
  if (!reportId) return false
  ensureReportSettings(appState.report)
  const previous = normalizeDovnosCalculationId(appState.report?.settings?.dovnosCalculationId)
  if (previous === next) return true
  await flushReportSettingsSave()
  if (String(appState.reportId) !== String(reportId)) return false
  ensureReportSettings(appState.report)
  if (appState.report?.settings) appState.report.settings.dovnosCalculationId = next
  try {
    const result = await api.reportUpdate(reportId, { settings: { dovnosCalculationId: next } })
    if (String(appState.reportId) === String(reportId)) refreshCurrentReportMeta(result)
    return true
  } catch (error) {
    if (String(appState.reportId) === String(reportId)) {
      ensureReportSettings(appState.report)
      if (appState.report?.settings) appState.report.settings.dovnosCalculationId = previous
    }
    showToast(`Не удалось сохранить внешний расчёт: ${error.message}`, 'error', 7000)
    return false
  }
}

/** Идущее обновление снимка отчёта: { reportId, promise } — общий для всех вызовов. */
let refreshReportTask = null

/**
 * «Обновить отчёт»: перевести снимок на свежие наборы выбранных моделей.
 *
 * Возвращает `{ ok, changed }`; при ошибке `ok=false` (тост об ошибке уже показан).
 * `silent` — не показывать успешный тост (автоматическое обновление после синхронизации
 * показывает общий итоговый тост). Повторный вызов во время идущего обновления ждёт его
 * результат, а не запускает второй POST /refresh и не теряет обновление.
 */
export async function refreshCurrentReport(options = {}) {
  const silent = Boolean(options && typeof options === 'object' && options.silent)
  const reportId = appState.reportId
  if (!reportId) return { ok: false, changed: false }
  if (refreshReportTask) {
    if (refreshReportTask.reportId === reportId) return refreshReportTask.promise
    // Другой отчёт: дожидаемся старой задачи и начинаем свою.
    try { await refreshReportTask.promise } catch { /* ошибка уже показана */ }
  }
  if (appState.reportId !== reportId) return { ok: false, changed: false }
  appState.reportRefreshing = true
  const promise = (async () => {
    try {
      const result = await api.reportRefresh(reportId)
      if (appState.reportId !== reportId) return { ok: false, changed: false }
      clearSelection()
      closeDrawer()
      applyReportDetail(result, { applyFilters: false })
      await loadGeneral({ force: true })
      if (!silent) {
        showToast(
          result.changed
            ? 'Отчёт обновлён до свежих версий моделей'
            : 'Отчёт уже использует свежие версии моделей',
          result.changed ? 'success' : 'info',
        )
      }
      return { ok: true, changed: Boolean(result.changed) }
    } catch (error) {
      showToast(`Не удалось обновить отчёт: ${error.message}`, 'error', 8000)
      return { ok: false, changed: false, error: error.message }
    }
  })()
  const entry = { reportId, promise }
  refreshReportTask = entry
  try {
    return await promise
  } finally {
    if (refreshReportTask === entry) {
      refreshReportTask = null
      appState.reportRefreshing = false
    }
  }
}

/** Явный пересчёт совпадений отчёта. */
export async function recalculateCurrentReport() {
  if (!appState.reportId || appState.reportRecalculating) return
  const reportId = appState.reportId
  appState.reportRecalculating = true
  try {
    const result = await api.reportRecalculate(reportId)
    if (appState.reportId !== reportId) return
    clearSelection()
    closeDrawer()
    applyReportDetail(result, { applyFilters: false })
    await loadGeneral({ force: true })
    showToast('Совпадения отчёта пересчитаны', 'success')
  } catch (error) {
    showToast(`Не удалось пересчитать отчёт: ${error.message}`, 'error', 8000)
  } finally {
    appState.reportRecalculating = false
  }
}

/**
 * Переключить страницу листа отчёта и загрузить его настройки/матрицу.
 * `changed` — маршрут уже сменил appState.sheetId (applyOneRoute вызывает setRouteState
 * до переключения), поэтому смену листа можно передать явно; `force` — только свежий
 * запрос в обход кэша (например, возврат с «Позиций»).
 */
export async function switchReportSheet(sheetId, { load = true, force = false, changed = null } = {}) {
  if (!appState.reportId) return
  const next = String(sheetId || DEFAULT_SHEET_ID)
  const didChange = changed === null ? (force || next !== appState.sheetId) : Boolean(changed)
  appState.sheetId = next
  applyCurrentSheetSettings()
  if (!didChange && !force && appState.general) return
  clearSelection()
  closeDrawer()
  appState.general = null
  appState.generalError = null
  resetSelectionIndex()
  if (load) await loadGeneral({ force })
}

/** Создать лист отчёта; новый лист сразу появляется в вертикальной панели. */
export async function createReportSheet(name) {
  if (!appState.reportId) return null
  const reportId = appState.reportId
  try {
    const result = await api.reportSheetCreate(reportId, name)
    if (appState.reportId !== reportId) return result.sheet || null
    refreshCurrentReportMeta(result)
    showToast(`Лист «${result.sheet?.name || name}» создан`, 'success')
    return result.sheet || null
  } catch (error) {
    showToast(`Не удалось создать лист: ${error.message}`, 'error', 7000)
    throw error
  }
}

/** Переименовать лист отчёта (позиции остаются на месте). */
export async function renameReportSheet(sheetId, name) {
  if (!appState.reportId) return null
  const reportId = appState.reportId
  try {
    const result = await api.reportSheetRename(reportId, sheetId, name)
    if (appState.reportId !== reportId) return result.sheet || null
    refreshCurrentReportMeta(result)
    showToast(`Лист переименован: «${result.sheet?.name || name}»`, 'success')
    return result.sheet || null
  } catch (error) {
    showToast(`Не удалось переименовать лист: ${error.message}`, 'error', 7000)
    throw error
  }
}

/**
 * Удалить лист отчёта. Позиции листа сервер переносит на «Общее» (данные не теряются).
 * Если удаляется текущий лист, открываем «Общее».
 */
export async function deleteReportSheet(sheetId) {
  if (!appState.reportId) return false
  const reportId = appState.reportId
  const wasCurrent = appState.sheetId === String(sheetId)
  try {
    const result = await api.reportSheetDelete(reportId, sheetId)
    if (appState.reportId !== reportId) return true
    refreshCurrentReportMeta(result)
    if (wasCurrent) {
      appState.sheetId = DEFAULT_SHEET_ID
      appState.general = null
      appState.generalError = null
      applyCurrentSheetSettings()
      if (appState.section === 'sheet') {
        navigate(`/reports/${reportId}/general`)
      } else if (appState.section === 'general') {
        await loadGeneral()
      }
    }
    // Позиции удалённого листа переехали на «Общее» — обновляем конструктор, если он открыт.
    try {
      const positions = await import('./positions')
      if (positions.positionsState.reportId === reportId) {
        if (positions.positionsState.sheetFilter === String(sheetId)) positions.setPositionsSheetFilter('')
        if (positions.positionsDerived.isDirty.value) {
          showToast('Лист удалён, но в конструкторе есть несохранённые правки — обновите позиции вручную.', 'warn', 8000)
        } else {
          await positions.reloadPositions()
        }
      }
    } catch {
      /* конструктор не загружен — не критично */
    }
    showToast(`Лист «${result.sheet?.name || sheetId}» удалён${result.moved ? `, позиций перенесено: ${result.moved}` : ''}`, 'success', 6000)
    return true
  } catch (error) {
    showToast(`Не удалось удалить лист: ${error.message}`, 'error', 7000)
    throw error
  }
}

/* ------------------------------------------------------------------ */
/* роутинг (hash, без vue-router — минимальные зависимости)            */
/* ------------------------------------------------------------------ */
let skipNextGuard = false
let applyingRoute = false
let pendingRouteInfo = null

function setRouteState(info) {
  appState.route = info.path
  appState.routeInfo = info
  appState.page = info.page
  appState.section = info.section
  if (info.sheetId) appState.sheetId = info.sheetId
  appState.appliedRoute = info.path
  if (window.location.hash !== '#' + info.path) {
    try {
      window.history.replaceState(null, '', '#' + info.path)
    } catch {
      window.location.hash = '#' + info.path
    }
  }
}

async function applyOneRoute(info) {
  const previousPage = appState.page
  if (info.page === 'report') {
    const sameReport = previousPage === 'report' && String(appState.reportId) === String(info.reportId)
    const previousSection = appState.section
    if (previousPage === 'report' && !sameReport) {
      // leaveReport() должен увидеть старый reportId, чтобы сохранить настройки
      leaveReport()
    }
    const nextSheet = info.sheetId || appState.sheetId || DEFAULT_SHEET_ID
    const sheetChanged = nextSheet !== appState.sheetId
    setRouteState(info)
    appState.reportId = info.reportId
    if (sameReport && appState.report) {
      if (info.section === 'positions' || info.section === 'settings') return
      // после конструктора позиций и настроек матрица могла измениться — перечитываем её
      const fromPositions = previousSection === 'positions'
      const fromSettings = previousSection === 'settings'
      const needsReload = sheetChanged || !appState.general || fromPositions || fromSettings
      if (needsReload) {
        // Смена листа внутри приложения может взять данные из кэша (ключ включает лист),
        // а возврат с «Позиций»/«Настроек» всегда запрашивает свежую матрицу.
        await switchReportSheet(nextSheet, { load: true, force: fromPositions || fromSettings, changed: true })
      }
      return
    }
    await enterReport(info.reportId)
    return
  }

  if (previousPage === 'report') leaveReport()
  setRouteState(info)
  appState.reportId = null
  appState.section = null
  appState.sheetId = DEFAULT_SHEET_ID
  // Реестр отчётов грузит сама страница ReportsPage при монтировании (loadReportsList
  // с dedupe in-flight), чтобы на входе на #/reports был ровно один GET /api/reports.
  if (info.page === 'models' && !appState.models.length) await loadModels()
}

async function applyRoute(info, { force = false } = {}) {
  if (!info) return
  if (!force && info.path === appState.appliedRoute) return
  // Пока открывается отчёт, пользователь может уйти дальше — применяем последний маршрут.
  pendingRouteInfo = info
  if (applyingRoute) return

  applyingRoute = true
  try {
    while (pendingRouteInfo) {
      const next = pendingRouteInfo
      pendingRouteInfo = null
      if (!force && next.path === appState.appliedRoute) continue
      if (!skipNextGuard && typeof appState.beforeLeave === 'function' && appState.beforeLeave(next) === false) {
        if (window.location.hash !== '#' + appState.route) {
          skipNextGuard = true
          window.location.hash = '#' + appState.route
        }
        continue
      }
      skipNextGuard = false
      await applyOneRoute(next)
    }
  } finally {
    applyingRoute = false
  }
}

export function navigate(route) {
  const info = parseRoutePath(route)
  if (info.path === appState.route && info.path === appState.appliedRoute) return
  if (typeof appState.beforeLeave === 'function' && appState.beforeLeave(info) === false) return
  skipNextGuard = true
  if (window.location.hash !== '#' + info.path) {
    window.location.hash = '#' + info.path
  } else {
    skipNextGuard = false
    void applyRoute(info)
  }
}

function bindRouting() {
  window.addEventListener('hashchange', () => {
    const info = readHashRoute()
    if (info.path === appState.route && info.path === appState.appliedRoute) return
    void applyRoute(info)
  })
}

/* ------------------------------------------------------------------ */
/* статус                                                              */
/* ------------------------------------------------------------------ */
export async function loadStatus() {
  appState.statusLoading = true
  appState.statusError = null
  try {
    appState.status = await api.status()
  } catch (error) {
    appState.statusError = error.message
  } finally {
    appState.statusLoading = false
  }
}

export async function refreshToken() {
  appState.statusLoading = true
  try {
    appState.status = await api.refreshToken()
    showToast('Токен Tangl перечитан из конфига Revit', 'success')
    return true
  } catch (error) {
    appState.statusError = error.message
    showToast(`Не удалось обновить токен: ${error.message}`, 'error')
    return false
  } finally {
    appState.statusLoading = false
  }
}

let sourceSwitching = false
export async function setSource(source) {
  if (sourceSwitching || source === currentSource()) return
  sourceSwitching = true
  try {
    const result = await api.setSource(source)
    if (appState.status) appState.status.activeSource = result.activeSource
    appState.modelsPage = 1
    if (appState.reportId) {
      clearSelection()
      closeDrawer()
      resetSelectionIndex()
      applyReportSelection([])
      appState.reportSets = []
      appState.reportDataVersion = ''
      appState.general = null
      appState.reportRecalculating = false
    }
    const label = source === 'bimcontour'
      ? 'BimContour — выгрузки Revit-плагина'
      : source === 'dwh' ? 'DWH (резервный)' : 'Tangl Cloud'
    showToast(
      `Источник данных: ${label}`,
      'info',
    )
    await refreshData({ sourceChanged: true })
  } catch (error) {
    showToast(`Не удалось переключить источник: ${error.message}`, 'error')
  } finally {
    sourceSwitching = false
  }
}

/* ------------------------------------------------------------------ */
/* модели                                                              */
/* ------------------------------------------------------------------ */
let modelsRequest = 0
export async function loadModels({ refresh = false, force = false } = {}) {
  if (appState.modelsLoading && !force) return
  const seq = ++modelsRequest
  appState.modelsLoading = true
  appState.modelsError = null
  if (refresh) appState.modelsRefreshing = true
  try {
    const result = await api.models({
      search: appState.modelsSearch,
      page: appState.modelsPage,
      pageSize: appState.modelsPageSize,
      refresh,
      sort: appState.modelsSortKey || undefined,
      dir: appState.modelsSortDir || undefined,
    })
    if (seq !== modelsRequest) return
    appState.models = result.items || []
    appState.modelsTotal = result.total ?? appState.models.length
    appState.modelsUpdatedAt = result.updatedAt || null
  } catch (error) {
    if (seq === modelsRequest) appState.modelsError = error.message
  } finally {
    if (seq === modelsRequest) {
      appState.modelsLoading = false
      appState.modelsRefreshing = false
    }
  }
}

export function setModelsPage(page) {
  appState.modelsPage = Math.max(1, page)
  loadModels()
}

export function setModelsPageSize(size) {
  appState.modelsPageSize = Number(size) || 25
  appState.modelsPage = 1
  loadModels()
}

let searchTimer = null
export function setModelsSearch(value) {
  appState.modelsSearch = value
  if (searchTimer) clearTimeout(searchTimer)
  searchTimer = setTimeout(() => {
    appState.modelsPage = 1
    loadModels()
  }, 300)
}

/** Цикл сортировки списка моделей: новый ключ → asc, повтор → desc, ещё раз → без сортировки. */
export function setModelsSort(key) {
  if (!key) {
    appState.modelsSortKey = ''
    appState.modelsSortDir = ''
  } else if (appState.modelsSortKey !== key) {
    appState.modelsSortKey = key
    appState.modelsSortDir = 'asc'
  } else if (appState.modelsSortDir === 'asc') {
    appState.modelsSortDir = 'desc'
  } else {
    appState.modelsSortKey = ''
    appState.modelsSortDir = ''
  }
  toStorage(LS.modelsSortKey, appState.modelsSortKey)
  toStorage(LS.modelsSortDir, appState.modelsSortDir)
  appState.modelsPage = 1
  loadModels()
}

/* ------------------------------------------------------------------ */
/* отчёт «Общее»                                                       */
/* ------------------------------------------------------------------ */
/** Номер последнего запуска loadGeneral: устаревшие ответы кэша/сети игнорируются. */
let generalSeq = 0
/** Ключ (отчёт/лист/наборы/корпус) и dataVersion загрузки, которая сейчас реально в сети. */
let generalInFlightKey = ''
let generalInFlightVersion = ''

/** Сбросить состояние спиннера «Общего» (в т.ч. отменённой/устаревшей загрузки). */
function clearGeneralLoading() {
  appState.generalLoading = false
  appState.generalLoadingReportId = null
  appState.generalLoadingSheet = null
  generalInFlightKey = ''
  generalInFlightVersion = ''
}

export async function loadGeneral({ silent = false, force = false } = {}) {
  const reportId = appState.reportId
  const sheetId = appState.sheetId || DEFAULT_SHEET_ID
  // Детальные листы (Монолит/Фасад/Двери/Помещения) рендерят свои страницы и сами грузят
  // данные через /pages/:page — общую матрицу «Общего» для них не запрашиваем.
  if (isDetailSheet(sheetId)) {
    generalSeq += 1
    appState.general = emptyGeneral()
    appState.generalError = null
    clearGeneralLoading()
    resetSelectionIndex()
    syncLegacyFields()
    return
  }
  const setIdList = selectedSetIds()
  const building = appState.building || ''
  const dataVersion = appState.reportDataVersion || ''
  const cacheKey = reportId && (setIdList.length || sheetId === TEP_SHEET_ID)
    ? generalCacheKey({ reportId, sheetId, setIds: setIdList, building })
    : ''

  // Повторный запрос того же отчёта/листа/наборов/корпуса/версии данных не нужен;
  // запрос другого (в т.ч. при смене dataVersion или корпуса) не блокируем.
  // force (пересчёт/обновление/смена моделей/возврат с «Позиций») запускает свежий запрос даже поверх идущего.
  if (!force && cacheKey && appState.generalLoading
    && appState.generalLoadingReportId === reportId
    && appState.generalLoadingSheet === sheetId
    && generalInFlightKey === cacheKey
    && generalInFlightVersion === dataVersion) return
  if (!silent) appState.generalError = null
  if (!reportId) {
    generalSeq += 1
    appState.general = emptyGeneral()
    clearGeneralLoading()
    return
  }
  if (!setIdList.length && sheetId !== TEP_SHEET_ID) {
    // в отчёте нет моделей/наборов — показываем пустую матрицу без запроса
    // (исключение — «ТЭП»: его строки-метрики заполняются довносом без данных Tangl)
    generalSeq += 1
    appState.general = emptyGeneral()
    appState.generalError = null
    clearGeneralLoading()
    resetSelectionIndex()
    syncLegacyFields()
    return
  }

  const seq = ++generalSeq
  const stillCurrent = () =>
    seq === generalSeq
    && appState.reportId === reportId
    && (appState.sheetId || DEFAULT_SHEET_ID) === sheetId
    && (appState.building || '') === building
    && (appState.reportDataVersion || '') === dataVersion
    && generalCacheKey({ reportId, sheetId, setIds: selectedSetIds(), building }) === cacheKey

  /* Клиентский кэш (IndexedDB): данные отдаём только при совпадении dataVersion и только
     в live-режиме (в mock API кэш отключён). force (явное обновление/пересчёт/смена
     моделей/возврат с «Позиций») — всегда в сеть. */
  if (!force && dataVersion && apiState.mode === 'live') {
    const cached = await getCachedReport(cacheKey, dataVersion)
    if (!stillCurrent()) return
    if (cached) {
      appState.general = cached
      appState.generalError = null
      /* Этот запуск — последний: старая сетевая загрузка (другой лист/корпус/версия)
         отменена по seq, её спиннер не должен залипнуть. */
      clearGeneralLoading()
      resetSelectionIndex()
      syncLegacyFields()
      // клик в 3D должен работать и после cache-hit — индекс статей строим заново
      scheduleSelectionIndex()
      return
    }
  }
  if (!stillCurrent()) return

  appState.generalLoading = true
  appState.generalLoadingReportId = reportId
  appState.generalLoadingSheet = sheetId
  generalInFlightKey = cacheKey
  generalInFlightVersion = dataVersion
  try {
    const result = await api.reportGeneral({
      reportId,
      sheet: sheetId,
      setIds: setIdList.join(','),
      building: building || undefined,
      includeEmpty: 1,
    })
    if (!stillCurrent()) return
    appState.general = result
    resetSelectionIndex()
    syncLegacyFields()
    scheduleSelectionIndex()
    const resultVersion = result?.meta?.dataVersion || ''
    /* Если detail не принёс dataVersion, берём её из ответа general — иначе кэш не включится. */
    if (!dataVersion && resultVersion) appState.reportDataVersion = resultVersion
    const effectiveVersion = dataVersion || resultVersion
    if (effectiveVersion && apiState.mode === 'live') putCachedReport(cacheKey, effectiveVersion, result)
  } catch (error) {
    if (seq === generalSeq && appState.reportId === reportId && appState.sheetId === sheetId) appState.generalError = error.message
  } finally {
    if (seq === generalSeq) clearGeneralLoading()
  }
}

export async function setBuilding(building) {
  const value = building === appState.building ? '' : building
  appState.building = value || ''
  if (appState.reportId) queueReportSettingsSave({ building: appState.building })
  else toStorage(LS.building, appState.building)
  clearSelection()
  if (appState.reportId) await flushReportSettingsSave()
  loadGeneral()
}

export function setIncludeEmpty(value) {
  appState.includeEmpty = Boolean(value)
  if (appState.reportId) queueReportSettingsSave({ includeEmpty: appState.includeEmpty })
  else toStorage(LS.includeEmpty, appState.includeEmpty ? '1' : '0')
}

export function setSearch(value) {
  appState.search = value
  if (appState.reportId) queueReportSettingsSave({ search: appState.search })
}

const setIdsParam = () => selectedSetIds().join(',') || undefined

function collectTypeIds(node) {
  if (!node) return []
  if (node.level >= 3) return node.typeIds || []
  return (node.children || []).flatMap(collectTypeIds)
}

function rowParams(row) {
  const base = {
    reportId: appState.reportId || undefined,
    sheet: appState.sheetId || undefined,
    setIds: setIdsParam(),
    building: appState.building || undefined,
  }
  if (row.pathId) return { ...base, pathId: row.pathId }
  return { ...base, typeIds: collectTypeIds(row) }
}

/*
 * Полный список ElNum для подсветки во вьюере — без лимита 5000.
 * Сервер отдаёт максимум 50 000 ids за страницу; при большем количестве
 * добираем страницы по offset, пока не соберём total.
 */
const IDS_PAGE_SIZE = 50000
const IDS_MAX_PAGES = 20

async function fetchAllElementIds(params = {}) {
  const items = []
  let offset = 0
  let total = 0
  for (let pageIndex = 0; pageIndex < IDS_MAX_PAGES; pageIndex += 1) {
    const result = await api.reportElementIds({
      ...params,
      limit: IDS_PAGE_SIZE,
      offset,
    })
    const chunk = result.items || []
    items.push(...chunk)
    total = Number(result.total ?? items.length)
    if (!chunk.length || items.length >= total) break
    offset += chunk.length
  }
  return { items, total }
}

/* ------------------------------------------------------------------ */
/* индекс ElNum → статья (клик в 3D подсвечивает строку матрицы)       */
/* ------------------------------------------------------------------ */
/** ключ `${modelVersionId}|${elNum}` — ElNum уникален только внутри версии */
const elNumIndex = new Map()
let selectionIndexKey = ''
let selectionIndexBuilding = false
let selectionIndexToken = 0

function walkRows(nodes, visitor) {
  for (const node of nodes || []) {
    visitor(node)
    if (node.children?.length) walkRows(node.children, visitor)
  }
}

function findRowById(rowId) {
  let found = null
  walkRows(appState.general?.rows, (node) => {
    if (!found && node.id === rowId) found = node
  })
  return found
}

/** Сбросить индекс статей и отменить его текущее построение (устаревший ответ игнорируется). */
function resetSelectionIndex() {
  selectionIndexToken += 1
  selectionIndexBuilding = false
  selectionIndexKey = ''
  elNumIndex.clear()
  appState.selectionIndex = { status: 'idle', size: 0, key: '' }
}

function scheduleSelectionIndex(delay = 1200) {
  if (appState.selectionIndex.status === 'building') return
  setTimeout(() => {
    buildSelectionIndex().catch(() => {})
  }, delay)
}

/**
 * Разложить ответ /report/selection-index по строкам матрицы: элементы группируются
 * по pathId, строки обходятся в порядке walkRows; при множественных совпадениях
 * побеждает первая строка (mapKey уже занят). Возвращает компактный вид для кэша:
 * { rows: [[rowId, pathId, label], ...], items: [[mapKey, rowIndex, setId], ...] }.
 */
function applySelectionIndexItems(rows, items) {
  const itemsByPath = new Map()
  for (const item of items || []) {
    if (!item || item.pathId === undefined || item.pathId === null) continue
    const pathId = String(item.pathId)
    if (!pathId) continue
    let group = itemsByPath.get(pathId)
    if (!group) {
      group = []
      itemsByPath.set(pathId, group)
    }
    group.push(item)
  }
  const compactItems = []
  for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
    const row = rows[rowIndex]
    const group = itemsByPath.get(String(row[1]))
    if (!group || !group.length) continue
    for (const item of group) {
      const versionId = item.modelVersionId || ''
      const mapKey = `${versionId}|${item.elNum}`
      if (elNumIndex.has(mapKey)) continue
      elNumIndex.set(mapKey, {
        rowId: row[0],
        pathId: row[1],
        label: row[2],
        versionId,
        setId: item.setId,
      })
      compactItems.push([mapKey, rowIndex, item.setId ?? null])
    }
  }
  return compactItems
}

/** Восстановить elNumIndex из компактного вида; false — запись кэша непригодна. */
function restoreSelectionIndex(cached) {
  if (!cached || typeof cached !== 'object') return false
  const rows = cached.rows
  const items = cached.items
  if (!Array.isArray(rows) || !rows.length || !Array.isArray(items)) return false
  elNumIndex.clear()
  for (const raw of items) {
    if (!Array.isArray(raw)) continue
    const mapKey = raw[0]
    const row = rows[raw[1]]
    if (typeof mapKey !== 'string' || !mapKey || !Array.isArray(row)) continue
    if (elNumIndex.has(mapKey)) continue
    const sep = mapKey.indexOf('|')
    const versionId = sep >= 0 ? mapKey.slice(0, sep) : ''
    elNumIndex.set(mapKey, {
      rowId: row[0],
      pathId: row[1],
      label: row[2] ?? '',
      versionId,
      setId: raw[2],
    })
  }
  return true
}

/** Запасной путь для старого сервера без /report/selection-index: обход листьев через /report/elements/ids. */
async function collectSelectionIndexLegacy({ leaves, reportId, sheetId, setIds, building, isCurrent, compactItems }) {
  let cursor = 0
  const worker = async () => {
    while (cursor < leaves.length) {
      if (!isCurrent()) return
      const rowIndex = cursor
      const leaf = leaves[rowIndex]
      cursor += 1
      try {
        const result = await fetchAllElementIds({
          reportId: reportId || undefined,
          sheet: sheetId,
          pathId: leaf.pathId || undefined,
          typeIds: leaf.pathId ? undefined : leaf.typeIds,
          setIds,
          building: building || undefined,
        })
        if (!isCurrent()) return
        for (const item of result.items || []) {
          const versionId = item.modelVersionId || ''
          const mapKey = `${versionId}|${item.elNum}`
          if (elNumIndex.has(mapKey)) continue
          elNumIndex.set(mapKey, {
            rowId: leaf.id,
            pathId: leaf.pathId,
            label: leaf.label ?? '',
            versionId,
            setId: item.setId,
          })
          compactItems.push([mapKey, rowIndex, item.setId ?? null])
        }
        appState.selectionIndex.size = elNumIndex.size
      } catch {
        /* лист без данных / ошибка — остальные листья всё равно проиндексируем */
      }
    }
  }
  await Promise.all([worker(), worker(), worker(), worker()])
}

/**
 * Строим карту `versionId|ElNum` → лист статьи: клик в 3D сразу подсвечивает
 * нужную строку матрицы. Один запрос /report/selection-index на лист (вместо
 * обхода всех статей); при наличии dataVersion результат кэшируется в IndexedDB.
 */
async function buildSelectionIndex() {
  if (apiState.mode !== 'live') {
    appState.selectionIndex = { status: 'mock-skip', size: 0, key: '' }
    return
  }
  const general = appState.general
  const reportId = appState.reportId
  const sheetId = appState.sheetId || DEFAULT_SHEET_ID
  const setIds = selectedSetIds().join(',')
  const building = appState.building || ''
  const dataVersion = appState.reportDataVersion || ''
  /* Внутренний ключ skip-логики включает dataVersion: при её смене индекс пересобирается. */
  const key = `${reportId}|${sheetId}|${setIds}|${building}|${dataVersion}`
  if (!general || !setIds || selectionIndexBuilding || key === selectionIndexKey) return

  const leaves = []
  walkRows(general.rows, (node) => {
    if (node.level >= 3 && node.elements > 0 && node.pathId) {
      leaves.push(node)
    }
  })
  if (!leaves.length) return
  const rows = leaves.map((node) => [node.id, node.pathId, node.label ?? ''])

  const token = ++selectionIndexToken
  const stillCurrent = () =>
    token === selectionIndexToken
    && appState.reportId === reportId
    && (appState.sheetId || DEFAULT_SHEET_ID) === sheetId
    && (appState.building || '') === building
    && (appState.reportDataVersion || '') === dataVersion
    && selectedSetIds().join(',') === setIds

  selectionIndexBuilding = true
  selectionIndexKey = key
  elNumIndex.clear()
  appState.selectionIndex = { status: 'building', size: 0, key }

  try {
    const cacheKey = dataVersion
      ? selectionIndexCacheKey({ reportId, sheetId, setIds, building })
      : ''
    if (cacheKey) {
      const cached = await getCachedReport(cacheKey, dataVersion)
      if (!stillCurrent()) return
      if (restoreSelectionIndex(cached)) {
        appState.selectionIndex = { status: 'ready', size: elNumIndex.size, key }
        return
      }
    }
    if (!stillCurrent()) return

    let items = null
    try {
      const result = await api.reportSelectionIndex({
        reportId,
        sheet: sheetId,
        setIds,
        building: building || undefined,
      })
      items = Array.isArray(result?.items) ? result.items : []
    } catch {
      /* новый endpoint недоступен (старый сервер) — ниже запасной обход через /report/elements/ids */
      items = null
    }
    if (!stillCurrent()) return

    let compactItems = []
    if (items !== null) {
      compactItems = applySelectionIndexItems(rows, items)
    } else {
      await collectSelectionIndexLegacy({
        leaves,
        reportId,
        sheetId,
        setIds,
        building,
        isCurrent: stillCurrent,
        compactItems,
      })
      if (!stillCurrent()) return
    }
    if (cacheKey && apiState.mode === 'live') {
      putCachedReport(cacheKey, dataVersion, { rows, items: compactItems })
    }
    appState.selectionIndex = { status: 'ready', size: elNumIndex.size, key }
  } finally {
    if (token === selectionIndexToken) selectionIndexBuilding = false
  }
}

/* ------------------------------------------------------------------ */
/* строка матрицы / drawer / 3D                                        */
/* ------------------------------------------------------------------ */
function clearViewerFocus() {
  appState.viewerFocusElNums = []
  appState.viewerFocusVersionId = ''
  appState.viewerFocusItems = []
}

/**
 * Подсветить в 3D элементы выбранной строки детального листа (Монолит/Фасад/Двери).
 * Это отдельный от матрицы «Общего» фокус: он не ищет элементы через /report/elements,
 * а получает готовый список из /pages/:page/elements.
 *
 * items — [{ elNum, modelVersionId?, setId? }]; пустой список без label/rowId снимает выделение.
 * label — подпись выбранной строки для плашки над вьюером (ViewerPanel читает selection.row).
 * rowId — id выбранной строки листа (страница подсвечивает её по selection.rowId).
 * loading — идёт запрос элементов строки (ViewerPanel показывает спиннер).
 */
export function focusViewerItems(items, { label = '', rowId = null, loading = false } = {}) {
  const list = (Array.isArray(items) ? items : [])
    .map((item) => {
      const elNum = Number(item?.elNum ?? item?.elementId ?? item?.id)
      if (!Number.isFinite(elNum)) return null
      return {
        modelVersionId: item.modelVersionId || item.versionId || '',
        elNum,
        ...(item.setId !== undefined && item.setId !== null ? { setId: item.setId } : {}),
      }
    })
    .filter(Boolean)

  if (!list.length && !label && rowId === null) {
    clearSelection()
    return list
  }

  const primaryVersionId = getViewerVersionId()
  appState.viewerFocusItems = list
  appState.viewerFocusElNums = list
    .filter((item) => !item.modelVersionId || item.modelVersionId === primaryVersionId)
    .map((item) => item.elNum)
  appState.viewerFocusVersionId = list.length ? list[0].modelVersionId || primaryVersionId : ''

  appState.selection.rowId = rowId
  appState.selection.row = {
    id: rowId === null ? `detail-focus:${label}` : rowId,
    label: label || 'Выбранная строка',
    detailFocus: true,
  }
  appState.selection.elNumItems = list
  appState.selection.elNums = list.map((item) => item.elNum)
  appState.selection.idsTotal = list.length
  appState.selection.loading = Boolean(loading)
  appState.selection.error = null
  return list
}

/** Снять плашку/подсветку строки детального листа, сохранив выделение элементов в 3D. */
function clearDetailFocusRow() {
  if (!appState.selection.row?.detailFocus) return
  appState.selection.rowId = null
  appState.selection.row = null
  appState.selection.elNumItems = []
  appState.selection.elNums = []
  appState.selection.idsTotal = 0
  appState.selection.loading = false
  appState.selection.error = null
}

export function clearSelection() {
  appState.selection.rowId = null
  appState.selection.row = null
  appState.selection.elNums = []
  appState.selection.elNumItems = []
  appState.selection.idsTotal = 0
  appState.selection.error = null
  appState.selection.loading = false
  clearViewerFocus()
  appState.drawer.highlightedElNum = null
  appState.drawer.highlightedVersionId = ''
}

/**
 * Клик по строке матрицы:
 *  - лист (level=3): подсвечиваем элементы во вьюере; drawer «Элементы статьи»
 *    открывается только по явной кнопке (openDrawer=true) или если он уже открыт;
 *  - группа: подсвечиваем все элементы группы во вьюере.
 *
 * keepViewerFocus — для выбора, пришедшего из 3D (клик/рамка): не сбрасываем
 * viewerFocusItems на время загрузки элементов статьи, иначе вьюер на миг получает
 * пустое выделение и сбрасывает изоляцию/скрытие (рамка после «Изолировать»).
 */
export async function selectRow(row, { openDrawer = false, keepViewerFocus = false } = {}) {
  if (!row) return
  const reportId = appState.reportId
  const same = appState.selection.rowId === row.id
  appState.selection.rowId = row.id
  appState.selection.row = row
  appState.selection.error = null
  appState.selection.loading = true
  if (!keepViewerFocus) clearViewerFocus()
  appState.drawer.highlightedElNum = null
  appState.drawer.highlightedVersionId = ''
  try {
    const params = rowParams(row)
    // Строка матрицы — позиция/статья: в 3D выделяем только элементы, входящие в объём
    // (не частичные). Синтетические строки («Элементы без статьи», срез классификации)
    // не входят в объём — для них подсвечиваем все их элементы, как раньше.
    if (!row.synthetic) params.volumeOnly = 1
    const ids = await fetchAllElementIds(params)
    if (appState.reportId !== reportId || appState.selection.rowId !== row.id) return
    const items = ids.items || []
    appState.selection.elNumItems = items
    appState.selection.elNums = items.map((item) => item.elNum)
    appState.selection.idsTotal = ids.total ?? items.length
    if (row.level >= 3) {
      const shouldOpen = openDrawer || appState.drawer.open
      if (!same) {
        // не показываем элементы предыдущей статьи, пока грузится новая
        appState.drawer.data = null
        // фильтры и сортировка привязаны к статье — при смене статьи сбрасываем
        appState.drawer.filters = {}
        appState.drawer.sort = { key: '', dir: '', sortType: '' }
        appState.drawer.totalAll = null
      }
      if (shouldOpen) {
        appState.drawer.open = true
        appState.drawer.articleLabel = (row.path || [row.label]).join(' › ')
        if (!same || !appState.drawer.data) {
          await loadElementsForRow(row, { reset: true })
        }
      }
    } else {
      const shown = getViewerVersionId()
      const shownCount = items.filter((item) => item.modelVersionId === shown).length
      showToast(
        `Группа «${row.label}»: ${fmtInt(appState.selection.idsTotal)} эл.` +
          (shownCount ? `, из них ${fmtInt(shownCount)} на показанной модели` : ''),
        'info',
      )
    }
  } catch (error) {
    if (appState.reportId === reportId) {
      appState.selection.error = error.message
      showToast(`Не удалось получить элементы: ${error.message}`, 'error')
    }
  } finally {
    if (appState.reportId === reportId) appState.selection.loading = false
  }
}

/** Явное открытие drawer «Элементы статьи» для строки матрицы (кнопка у строки). */
export async function openElementsDrawer(row) {
  if (!row) return
  if (row.level < 3) {
    await selectRow(row)
    return
  }
  appState.drawer.open = true
  appState.drawer.articleLabel = (row.path || [row.label]).join(' › ')
  await selectRow(row, { openDrawer: true })
}

/* ------------------------------------------------------------------ */
/* фильтры по столбцам в drawer «Элементы статьи»                      */
/* ------------------------------------------------------------------ */
const DRAWER_TEXT_FILTERS = ['name', 'modelVersionId', 'category', 'building', 'floor', 'elNum', 'revitId']
const DRAWER_NUMBER_FILTERS = ['bimMin', 'bimMax']

/** Оставляем только непустые фильтры (контракт API: filters = URL-encoded JSON). */
export function normalizeDrawerFilters(raw = {}) {
  const out = {}
  for (const key of DRAWER_TEXT_FILTERS) {
    const value = raw[key]
    if (value === undefined || value === null) continue
    const text = String(value).trim()
    if (text) out[key] = text
  }
  for (const key of DRAWER_NUMBER_FILTERS) {
    const value = raw[key]
    if (value === undefined || value === null || value === '') continue
    const num = Number(String(value).replace(',', '.'))
    if (Number.isFinite(num)) out[key] = num
  }
  const status = String(raw.status ?? '').trim().toLowerCase()
  if (status === 'filled' || status === 'partial') out.status = status
  const fields = {}
  for (const [key, value] of Object.entries(raw.fields || {})) {
    if (value === undefined || value === null) continue
    const text = String(value).trim()
    if (text) fields[key] = text
  }
  if (Object.keys(fields).length) out.fields = fields
  const fieldRanges = {}
  for (const [key, range] of Object.entries(raw.fieldRanges || {})) {
    if (!range || typeof range !== 'object' || Array.isArray(range)) continue
    const nextRange = {}
    for (const bound of ['min', 'max']) {
      const value = range[bound]
      if (value === undefined || value === null || value === '') continue
      const num = Number(String(value).replace(',', '.'))
      if (Number.isFinite(num)) nextRange[bound] = num
    }
    if (Object.keys(nextRange).length) fieldRanges[key] = nextRange
  }
  if (Object.keys(fieldRanges).length) out.fieldRanges = fieldRanges
  return out
}

/** Число активных фильтров (для бейджа в шапке drawer). */
export function countDrawerFilters(filters = {}) {
  let count = 0
  for (const key of DRAWER_TEXT_FILTERS) if (filters[key]) count += 1
  for (const key of DRAWER_NUMBER_FILTERS) if (filters[key] !== undefined) count += 1
  if (filters.status) count += 1
  if (filters.fields) count += Object.keys(filters.fields).length
  if (filters.fieldRanges) count += Object.keys(filters.fieldRanges).length
  return count
}

function reloadDrawer() {
  const row = appState.selection.row
  if (row) loadElementsForRow(row, { reset: true })
}

export function setDrawerSearch(value) {
  appState.drawer.search = String(value ?? '')
  reloadDrawer()
}

export function setDrawerFilters(filters) {
  appState.drawer.filters = normalizeDrawerFilters(filters)
  reloadDrawer()
}

export function clearDrawerFilters() {
  appState.drawer.filters = {}
  reloadDrawer()
}

/** Серверная сортировка элементов: { key, dir: 'asc'|'desc', sortType: 'num'|'text' }. */
export function setDrawerSort(sort) {
  if (!sort || !sort.key || !sort.dir) {
    appState.drawer.sort = { key: '', dir: '', sortType: '' }
  } else {
    appState.drawer.sort = {
      key: sort.key,
      dir: sort.dir === 'desc' ? 'desc' : 'asc',
      sortType: sort.sortType === 'num' ? 'num' : 'text',
    }
  }
  reloadDrawer()
}

export async function loadElementsForRow(row, { reset = false, search, filters, sort } = {}) {
  if (!row) return
  const activeSearch = search !== undefined ? search : appState.drawer.search
  const activeFilters =
    filters !== undefined ? normalizeDrawerFilters(filters) : appState.drawer.filters
  const activeSort = sort !== undefined ? sort : appState.drawer.sort
  const reportId = appState.reportId
  const rowId = row.id
  appState.drawer.loading = true
  appState.drawer.error = null
  try {
    const result = await api.reportElements({
      ...rowParams(row),
      limit: 100,
      offset: 0,
      search: activeSearch || undefined,
      filters: activeFilters,
      sort: activeSort?.key || undefined,
      dir: activeSort?.dir || undefined,
      sortType: activeSort?.sortType || undefined,
    })
    if (appState.reportId !== reportId || appState.selection.rowId !== rowId) return
    appState.drawer.data = result
    appState.drawer.totalAll = result.totalAll ?? result.total ?? null
    if (reset) {
      appState.drawer.highlightedElNum = null
      appState.drawer.highlightedVersionId = ''
    }
  } catch (error) {
    if (appState.reportId === reportId) appState.drawer.error = error.message
  } finally {
    if (appState.reportId === reportId) appState.drawer.loading = false
  }
}

export function closeDrawer() {
  appState.drawer.open = false
  appState.drawer.loading = false
}

/** Клик по элементу в drawer — выделяем только его в 3D (мультимодельная сцена). */
export function focusElementInViewer(item) {
  if (!item) return
  const versionId = item.modelVersionId || getViewerVersionId()
  appState.drawer.highlightedElNum = item.elNum
  appState.drawer.highlightedVersionId = versionId
  appState.viewerFocusElNums = [item.elNum]
  appState.viewerFocusVersionId = versionId
  appState.viewerFocusItems = [{ modelVersionId: versionId, elNum: item.elNum }]
}

/** Нормализуем событие `select` вьюера: [ElNum] (старый) или [{modelVersionId, elNum}] (мульти). */
function normalizeViewerSelection(payload, primaryVersionId) {
  if (!Array.isArray(payload) || !payload.length) return []
  return payload
    .map((item) => {
      if (typeof item === 'number') {
        return { modelVersionId: primaryVersionId, elNum: item }
      }
      if (item && typeof item === 'object') {
        const elNum = Number(item.elNum ?? item.elementId ?? item.id)
        if (!Number.isFinite(elNum)) return null
        return {
          modelVersionId: item.modelVersionId || item.versionId || primaryVersionId,
          elNum,
        }
      }
      return null
    })
    .filter(Boolean)
}

/**
 * Элемент не найден в индексе текущего среза: ищем его среди всех корпусов отчёта.
 * Нужно, чтобы отличить «элемент вне выбранного среза „Корпус“» от «элемент без
 * совпадений по правилам» и показать понятную подсказку при клике в 3D.
 * Возвращает элемент (с полем building) или null.
 */
async function findElementHiddenByBuildingSlice({ elNum, modelVersionId } = {}) {
  const reportId = appState.reportId
  const building = String(appState.building || '').trim()
  if (!reportId || !building) return null
  try {
    const result = await api.reportElements({
      reportId,
      setIds: selectedSetIds().join(','),
      filters: {
        elNum: String(elNum),
        ...(modelVersionId ? { modelVersionId } : {}),
      },
      limit: 10,
    })
    const list = (Array.isArray(result?.items) ? result.items : [])
      .filter((item) => Number(item.elNum) === Number(elNum))
    // Версия важна: ElNum уникален только внутри версии модели.
    const exact = modelVersionId
      ? list.filter((item) => item.modelVersionId === modelVersionId)
      : list
    return exact.find((item) => String(item.building ?? '').trim() !== building) || null
  } catch {
    return null
  }
}

/** Клик в 3D (TanglViewer: событие select). */
export async function onViewerSelect(payload) {
  const primaryVersionId = getViewerVersionId()
  const items = normalizeViewerSelection(payload, primaryVersionId)
  appState.viewerFocusItems = items
  appState.viewerFocusElNums = items
    .filter((item) => !item.modelVersionId || item.modelVersionId === primaryVersionId)
    .map((item) => item.elNum)
  appState.viewerFocusVersionId = items.length ? items[0].modelVersionId : ''
  if (!items.length) {
    /* Клик по пустому месту 3D — сбрасываем выделение целиком.
       Иначе viewerSelectionItems() снова возьмёт элементы выбранной строки матрицы,
       и вьюер восстановит «всё выделено» после клика по фону. */
    clearSelection()
    appState.selection.loading = false
    return
  }

  /* Клик в 3D на детальном листе (Монолит/Фасад/Двери): индекс статей «Общего» там
     не ведётся. Снимаем подсветку строки листа, оставляя в 3D выбранные элементы. */
  const detailFocus = Boolean(appState.selection.row?.detailFocus)
  if (detailFocus) clearDetailFocusRow()

  /* Выделение области в 3D (рамка/лассо) приходит пачкой элементов.
     Если все они из одной статьи — подсветим её строку; если из разных — оставляем
     матрицу как есть, иначе одна случайная статья «поглотит» выделение области
     (а элементы вне правил вообще показали бы warn-тост). */
  if (items.length > 1) {
    appState.drawer.highlightedElNum = null
    appState.drawer.highlightedVersionId = ''
    const indexed = items
      .map((item) => elNumIndex.get(`${item.modelVersionId}|${item.elNum}`))
      .filter(Boolean)
    const rowIds = new Set(indexed.map((entry) => entry.rowId))
    if (rowIds.size === 1) {
      const row = findRowById([...rowIds][0])
      if (row && row.id !== appState.selection.rowId) {
        const task = selectRow(row, { openDrawer: appState.drawer.open, keepViewerFocus: true })
        /* selectRow() с keepViewerFocus не трогает viewerFocusItems: выделение области
           остаётся в сцене и не сбрасывает изоляцию, пока грузятся элементы статьи. */
        appState.viewerFocusItems = items
        appState.viewerFocusElNums = items
          .filter((item) => !item.modelVersionId || item.modelVersionId === primaryVersionId)
          .map((item) => item.elNum)
        appState.viewerFocusVersionId = items[0].modelVersionId
        await task
      }
    } else {
      showToast(`В 3D выделено ${fmtInt(items.length)} эл.`, 'info')
    }
    return
  }

  const firstItem = items[0]

  // 1) элемент уже в открытом списке drawer — подсвечиваем строку
  const drawerItems = appState.drawer.data?.items || []
  const inDrawer = drawerItems.find(
    (item) =>
      item.elNum === firstItem.elNum &&
      (!item.modelVersionId || item.modelVersionId === firstItem.modelVersionId),
  )
  if (inDrawer) {
    appState.drawer.highlightedElNum = inDrawer.elNum
    appState.drawer.highlightedVersionId = inDrawer.modelVersionId || firstItem.modelVersionId
    /* Drawer не открываем автоматически — только если он уже открыт. */
    return
  }

  // 2) нашли по индексу versionId|ElNum → лист статьи — выделяем строку матрицы
  const hit = items
    .map((item) => elNumIndex.get(`${item.modelVersionId}|${item.elNum}`))
    .find(Boolean)
  if (hit) {
    const row = findRowById(hit.rowId)
    if (row) {
      const drawerWasOpen = appState.drawer.open
      await selectRow(row, { openDrawer: drawerWasOpen, keepViewerFocus: true })
      appState.viewerFocusItems = items
      appState.viewerFocusElNums = items
        .filter((item) => !item.modelVersionId || item.modelVersionId === primaryVersionId)
        .map((item) => item.elNum)
      appState.viewerFocusVersionId = firstItem.modelVersionId
      appState.drawer.highlightedElNum = firstItem.elNum
      appState.drawer.highlightedVersionId = firstItem.modelVersionId
      return
    }
  }

  /* Клик по элементу на детальном листе: в 3D он уже выделен, а статьи «Общего» там нет. */
  if (detailFocus) return
  if (appState.section === 'sheet' && DETAIL_SHEET_IDS.has(String(appState.sheetId || ''))) return

  /* 3D показывает все модели, а матрица и индекс статей — только элементы активного
     среза «Корпус» (по умолчанию — все корпуса). Клик по элементу скрытого корпуса —
     это не «нет совпадений»: объясняем, какой срез его прячет и как переключить. */
  if (appState.selectionIndex.status === 'ready' && appState.building) {
    const hidden = await findElementHiddenByBuildingSlice({
      elNum: firstItem.elNum,
      modelVersionId: firstItem.modelVersionId,
    })
    if (hidden) {
      const hiddenBuilding = String(hidden.building ?? '').trim()
      const activeBuilding = String(appState.building).trim()
      showToast(
        hiddenBuilding
          ? `ElNum ${firstItem.elNum}: элемент корпуса «${hiddenBuilding}» скрыт срезом «${activeBuilding}». `
            + `Выберите «Все корпусы» или «${hiddenBuilding}» в срезе «Корпус».`
          : `ElNum ${firstItem.elNum}: элемент без корпуса скрыт срезом «${activeBuilding}». `
            + 'Выберите «Все корпусы» в срезе «Корпус».',
        'warn',
        6500,
      )
      return
    }
  }

  if (appState.selection.row || appState.drawer.open) {
    showToast(
      `ElNum ${firstItem.elNum}: элемент не относится к выбранной статье`,
      'warn',
    )
    return
  }
  showToast(
    appState.selectionIndex.status === 'ready'
      ? `ElNum ${firstItem.elNum}: статья не найдена (элемент без совпадений по правилам)`
      : `ElNum ${firstItem.elNum}: индекс статей ещё строится, повторите клик через пару секунд`,
    'warn',
  )
}

/* ------------------------------------------------------------------ */
/* наборы                                                              */
/* ------------------------------------------------------------------ */
export async function loadSyncSets() {
  appState.syncSetsLoading = true
  try {
    const result = await api.syncSets()
    appState.syncSets = result.items || []
    if (appState.status?.db) appState.status.db.syncedSets = appState.syncSets.length
  } catch {
    appState.syncSets = []
  } finally {
    appState.syncSetsLoading = false
  }
}

/* ------------------------------------------------------------------ */
/* общее обновление                                                    */
/* ------------------------------------------------------------------ */
export async function refreshData({ refreshModels = false, sourceChanged = false } = {}) {
  appState.revision += 1
  const catalog = Promise.allSettled([loadStatus(), loadModels({ refresh: refreshModels, force: sourceChanged })])
  const syncedSets = loadSyncSets()
  if (appState.reportId) {
    const reportId = appState.reportId
    try {
      const detail = await api.report(reportId)
      await syncedSets
      if (appState.reportId === reportId && (!detail.source || detail.source === currentSource())) {
        appState.reportError = null
        const selected = appState.selectedModels.map((model) => model.setId)
        const sets = detail.sets || []
        if (sets.length !== selected.length || sets.some((set, index) => set.set_id !== selected[index])) {
          clearSelection()
          closeDrawer()
          resetSelectionIndex()
          applyReportDetail(detail)
        } else {
          refreshCurrentReportMeta(detail)
        }
        await loadGeneral({ silent: true })
      }
    } catch (error) {
      if (appState.reportId === reportId) appState.reportError = error.message
    }
    await catalog
    return
  }
  await Promise.all([catalog, syncedSets])
  await ensureSelection()
  if (appState.page === 'reports') await loadReportsList({ force: sourceChanged })
}

let apiModeWatcher = null
/** Пока идёт первичная загрузка, смена режима не должна запускать параллельный refreshData. */
let apiBootInProgress = false

export async function initApp() {
  if (appState.initialized) return
  appState.initialized = true
  bindRouting()

  apiModeWatcher = watch(
    () => apiState.mode,
    (mode, previous) => {
      /* Первое подключение connecting→live/mock не должен повторять стартовые загрузки:
         initApp уже грузит status/models/syncSets/отчёт. refreshData нужен только при
         смене устойчивого режима: mock→live (backend восстановился) или live→mock. */
      if (apiBootInProgress) return
      if (previous && previous !== 'connecting' && previous !== mode) refreshData()
    },
  )

  apiBootInProgress = true
  try {
    await probeBackend()
    startApiWatchdog()
    await Promise.allSettled([loadStatus(), loadModels()])
    await loadSyncSets()
    await ensureSelection()
    await applyRoute(readHashRoute(), { force: true })
  } catch (error) {
    appState.bootError = error.message
  } finally {
    apiBootInProgress = false
  }
}

export { apiState }

// Отладка в dev-режиме: window.__tbi.appState / __tbi.apiState
if (import.meta.env.DEV && typeof window !== 'undefined') {
  window.__tbi = {
    appState,
    apiState,
    onViewerSelect,
    selectRow,
    focusViewerItems,
    elNumIndex,
    selectedSetIds,
    selectedSyncedModels,
    toggleModelSelection,
    clearModelSelection,
    selectAllSyncedModels,
    setViewerModel,
  }
}
