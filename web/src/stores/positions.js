/**
 * Store конструктора позиций отчёта.
 *
 * Позиция = 1 строка матрицы отчёта (лист, ключ КЛ_Ключ). У неё:
 *   - `conditions` — дерево условий по полям Tangl (И/ИЛИ/НЕ);
 *   - `formula` — Excel-подобное выражение количества;
 *   - место в матрице: path/levels/sort, ед.изм., включение.
 *
 * Совпадения множественные: элемент попадает во ВСЕ подошедшие позиции. Сохранение
 * пересчитывает report_matches отчёта по снимку его наборов.
 */
import { computed, reactive } from 'vue'

import { api } from '@/api'
import { ApiError } from '@/api/client'
import { positionsApi } from '@/api/positions'
import { appState, loadSyncSets, refreshCurrentReportMeta, showToast } from '@/stores/app'
import { fmtInt } from '@/utils/format'
import { downloadBlob } from '@/utils/download'
import {
  GROUP_LABELS,
  OPERATORS,
  OPERATOR_INFO,
  conditionFields,
  conditionLeafCount,
  createGroup,
  createLeaf,
  createPosition,
  formulaFields,
  operatorKind,
  positionFields,
  slugify,
} from '@/pages/positions/positionUtils'
import {
  BASE_COLUMN_KEYS,
  FIELD_LIMIT,
  batchCount,
  buildFieldTree,
  fieldGroupKey,
  fieldLabel,
  normalizeFieldKind,
  requestsWord,
} from '@/pages/positions/fieldUtils'

const LS_SELECTED = 'bimcontour:position'

const clone = (value) => (value === undefined || value === null ? value : JSON.parse(JSON.stringify(value)))

function readSelected() {
  try {
    return window.localStorage.getItem(LS_SELECTED) || ''
  } catch {
    return ''
  }
}

function persistSelected(key) {
  try {
    if (key) window.localStorage.setItem(LS_SELECTED, String(key))
  } catch {
    /* localStorage может быть недоступен */
  }
}

export const positionsState = reactive({
  /* отчёт, которому принадлежит справочник */
  reportId: null,
  /* данные */
  loading: false,
  error: null,
  positions: [],
  baseline: [],
  meta: null,
  updatedAt: null,

  /* выбор / фильтры */
  selectedKey: readSelected(),
  search: '',
  /** фильтр списка по листу: '' — все листы, иначе id листа */
  sheetFilter: '',

  /* каталог полей Tangl */
  columns: [],
  columnsLoading: false,
  columnsError: null,
  columnsVersionId: '',
  catalogSearch: '',
  catalogKind: 'all',
  /** ключ поля, которое сейчас перетаскивают из дерева каталога */
  dragFieldKey: '',
  /** путь до условия, в которое вставится поле из каталога */
  conditionTarget: null,

  /* синхронизированная версия */
  syncedSet: null,

  /* предпросмотр */
  previewLoading: false,
  previewError: null,
  preview: null,
  previewAt: null,

  /* экспорт таблицы параметров для Revit */
  exporting: false,
  exportResult: null,

  /* операции */
  saving: false,
  resetting: false,
  removing: false,
})

/* ------------------------------------------------------------------ */
/* производные значения                                                */
/* ------------------------------------------------------------------ */

/** Поля позиции, которые уходят на сервер и участвуют в сравнении «изменено». */
function pickPosition(position) {
  return {
    id: position.id || '',
    code: position.code || '',
    name: position.name || '',
    group: position.group || '',
    sheet: position.sheet || 'general',
    path: Array.isArray(position.path) ? position.path : [],
    levels: position.levels || null,
    sort: Array.isArray(position.sort) ? position.sort : [],
    unit: position.unit || '',
    measure: position.measure || '',
    formula: position.formula || '',
    fields: Array.isArray(position.fields) ? [...position.fields] : [],
    conditions: position.conditions || { op: 'and', children: [] },
    typeId: position.typeId || null,
    enabled: position.enabled !== false,
    source: position.source || 'api',
  }
}

const baselineById = computed(() => {
  const map = new Map()
  for (const position of positionsState.baseline) map.set(position.id || position.code, position)
  return map
})

const dirtyByKey = computed(() => {
  const result = {}
  for (const position of positionsState.positions) {
    const base = baselineById.value.get(position.id || position.code)
    if (!base) {
      result[position._key] = true
      continue
    }
    result[position._key] = JSON.stringify(pickPosition(position)) !== JSON.stringify(base)
  }
  return result
})
const dirtyCount = computed(() => Object.values(dirtyByKey.value).filter(Boolean).length)
const isDirty = computed(() => dirtyCount.value > 0)

const selectedPosition = computed(
  () => positionsState.positions.find((position) => position._key === positionsState.selectedKey) || null,
)

const enabledCount = computed(() => positionsState.positions.filter((p) => p.enabled !== false).length)
const configuredCount = computed(
  () => positionsState.positions.filter((p) => conditionLeafCount(p.conditions) > 0).length,
)
const positionsCount = computed(() => positionsState.positions.length)

const fieldPasses = computed(() => batchCount(positionsState.meta?.fieldsUnion?.length || 0))

/** Листы отчёта: из настроек отчёта, с запасным «Общее». */
export const sheetOptions = computed(() => {
  const list = appState.report?.settings?.sheets
  if (Array.isArray(list) && list.length) {
    return [...list].sort((a, b) => (a.order || 0) - (b.order || 0))
  }
  return [{ id: 'general', name: 'Общее', order: 0 }]
})

const sheetNameById = computed(() => new Map(sheetOptions.value.map((sheet) => [sheet.id, sheet.name])))

function matchesSearch(position, query) {
  if (!query) return true
  const haystack = [
    position.name,
    position.code,
    position.group,
    position.id,
    position.unit,
    position.formula,
    sheetNameById.value.get(position.sheet || 'general') || '',
  ]
    .join(' ')
    .toLowerCase()
  return haystack.includes(query)
}

/** Позиции с учётом фильтра по листу и поиска. */
const visiblePositions = computed(() => {
  const query = positionsState.search.trim().toLowerCase()
  const sheetFilter = positionsState.sheetFilter
  return positionsState.positions.filter(
    (position) => (!sheetFilter || (position.sheet || 'general') === sheetFilter) && matchesSearch(position, query),
  )
})

/** Позиции, сгруппированные по group (Ур.1), с учётом поиска и фильтра листа. */
const groupedPositions = computed(() => {
  const groups = new Map()
  const order = []
  for (const position of visiblePositions.value) {
    const groupId = position.group || 'Без группы'
    if (!groups.has(groupId)) {
      groups.set(groupId, { id: groupId, label: groupId, items: [] })
      order.push(groupId)
    }
    groups.get(groupId).items.push(position)
  }
  return order.map((id) => groups.get(id))
})

/** Двухуровневое дерево для списка: лист → группа → позиции. */
const sheetTree = computed(() => {
  const query = positionsState.search.trim().toLowerCase()
  const sheetFilter = positionsState.sheetFilter
  const bySheet = new Map()
  for (const sheet of sheetOptions.value) {
    if (sheetFilter && sheet.id !== sheetFilter) continue
    bySheet.set(sheet.id, { id: sheet.id, label: sheet.name, groups: new Map(), order: [], count: 0 })
  }
  for (const position of positionsState.positions) {
    const sheetId = position.sheet || 'general'
    if (sheetFilter && sheetId !== sheetFilter) continue
    if (!matchesSearch(position, query)) continue
    let sheet = bySheet.get(sheetId)
    if (!sheet) {
      sheet = {
        id: sheetId,
        label: sheetNameById.value.get(sheetId) || sheetId,
        groups: new Map(),
        order: [],
        count: 0,
      }
      bySheet.set(sheetId, sheet)
    }
    const groupId = position.group || 'Без группы'
    if (!sheet.groups.has(groupId)) {
      sheet.groups.set(groupId, { id: `${sheetId}:${groupId}`, label: groupId, items: [] })
      sheet.order.push(groupId)
    }
    sheet.groups.get(groupId).items.push(position)
    sheet.count += 1
  }
  return [...bySheet.values()]
    .filter((sheet) => sheet.count > 0)
    .map((sheet) => ({
      ...sheet,
      groups: sheet.order.map((groupId) => sheet.groups.get(groupId)),
    }))
})

/** Количество позиций, использующих поле (для каталога). */
const fieldUsage = computed(() => {
  const usage = new Map()
  for (const position of positionsState.positions) {
    for (const field of positionFields(position)) usage.set(field, (usage.get(field) || 0) + 1)
  }
  return usage
})

/**
 * Каталог полей с поиском/фильтрами — то же дерево, что в панели свойств элемента:
 * пути Tangl (`Pars.Тип.Pars[…]`) разворачиваются в раскрываемые группы.
 */
const catalog = computed(() => {
  const search = positionsState.catalogSearch.trim().toLowerCase()
  const kinds = positionsState.catalogKind
  const items = []
  for (const item of positionsState.columns) {
    if (kinds !== 'all' && item.kind !== kinds) continue
    if (search && !item.search.includes(search)) continue
    items.push(item)
  }
  return { roots: buildFieldTree(items), total: items.length }
})

const catalogKindCounts = computed(() => {
  const counts = { all: 0, type: 0, instance: 0, material: 0, bounding: 0, other: 0 }
  const search = positionsState.catalogSearch.trim().toLowerCase()
  for (const item of positionsState.columns) {
    if (search && !item.search.includes(search)) continue
    counts.all += 1
    counts[item.kind] = (counts[item.kind] || 0) + 1
  }
  return counts
})

/* ------------------------------------------------------------------ */
/* загрузка                                                            */
/* ------------------------------------------------------------------ */

function normalizeColumn(item) {
  const key = String(item.key || '')
  const label = item.label || fieldLabel(key)
  const path = Array.isArray(item.path) && item.path.length ? item.path : [key]
  const kind = normalizeFieldKind(item.kind, path)
  return {
    key,
    label: label || fieldLabel(key),
    path,
    depth: item.depth ?? Math.max(0, path.length - 1),
    kind,
    group: fieldGroupKey(path),
    search: [key, label, fieldLabel(key), path.join(' ')].join(' ').toLowerCase(),
  }
}

/** При смене отчёта справочник полностью перезагружается — данные не смешиваются. */
function resetForReport(reportId) {
  if (positionsState.reportId === reportId) return
  positionsState.reportId = reportId
  positionsState.positions = []
  positionsState.baseline = []
  positionsState.meta = null
  positionsState.updatedAt = null
  positionsState.selectedKey = ''
  positionsState.search = ''
  positionsState.sheetFilter = ''
  positionsState.preview = null
  positionsState.previewError = null
  positionsState.previewAt = null
  positionsState.exporting = false
  positionsState.exportResult = null
  positionsState.syncedSet = null
  positionsState.columns = []
  positionsState.columnsVersionId = ''
  positionsState.columnsError = null
  positionsState.catalogSearch = ''
  positionsState.catalogKind = 'all'
  positionsState.dragFieldKey = ''
  positionsState.conditionTarget = null
}

/**
 * Набор из снимка отчёта (snake_case из report_sets), а не «самый свежий»
 * глобальный syncSet: конструктор и предпросмотр работают с версиями снимка.
 */
async function resolveSyncedSet() {
  if (!(appState.syncSets || []).length) {
    try {
      await loadSyncSets()
    } catch {
      /* backend недоступен */
    }
  }
  const reportSets = appState.reportSets || []
  let preferred = null
  if (reportSets.length) {
    const set = reportSets.find((item) => item.version_id === appState.selectedVersionId) || reportSets[0]
    preferred = {
      setId: set.set_id,
      modelId: set.model_id,
      modelName: set.model_name,
      versionId: set.version_id,
      versionIndex: set.version_index,
      versionDate: set.version_date,
      elements: set.elements,
      fields: set.fields,
    }
  } else {
    const sets = appState.syncSets || []
    const set = sets.find((item) => item.versionId === appState.selectedVersionId) || sets[0] || null
    preferred = set
      ? {
          setId: set.setId,
          modelId: set.modelId,
          modelName: set.modelName,
          versionId: set.versionId,
          versionIndex: set.versionIndex,
          versionDate: set.versionDate,
          elements: set.elements,
          fields: set.fields,
        }
      : null
  }
  positionsState.syncedSet = preferred
  return positionsState.syncedSet
}

async function loadPositions() {
  const reportId = positionsState.reportId
  const versionId = positionsState.syncedSet?.versionId || appState.selectedVersionId || undefined
  const result = await positionsApi.getPositions(reportId, { modelVersionId: versionId, withStats: true })
  const items = (result.positions || []).map((position) => ({
    ...position,
    _key: position.id || `new-${Math.random().toString(36).slice(2, 9)}`,
  }))
  positionsState.positions = items
  positionsState.baseline = items.map((position) => pickPosition(position))
  positionsState.meta = result.meta || null
  positionsState.updatedAt = result.meta?.updatedAt || null
  ensureSelected()
}

function ensureSelected() {
  const list = positionsState.positions
  if (!list.length) {
    positionsState.selectedKey = ''
    return
  }
  if (list.some((position) => position._key === positionsState.selectedKey)) return
  const fallback = list[0]
  positionsState.selectedKey = fallback._key
  persistSelected(fallback.id)
}

async function loadColumns({ force = false } = {}) {
  const versionId = positionsState.syncedSet?.versionId
  if (!versionId) {
    positionsState.columnsError =
      'Нет синхронизированной версии модели — каталог полей Tangl недоступен. Синхронизируйте модель на странице «Модели».'
    return
  }
  if (!force && positionsState.columnsVersionId === versionId && positionsState.columns.length) return
  positionsState.columnsLoading = true
  positionsState.columnsError = null
  try {
    const result = await positionsApi.getColumns(versionId)
    positionsState.columns = (result.items || []).map(normalizeColumn)
    positionsState.columnsVersionId = versionId
    positionsState.catalogSearch = ''
    positionsState.catalogKind = 'all'
    positionsState.dragFieldKey = ''
  } catch (error) {
    positionsState.columnsError = error.message
  } finally {
    positionsState.columnsLoading = false
  }
}

export async function loadPositionsConstructor({ force = false, reportId = appState.reportId } = {}) {
  if (positionsState.loading) return
  const id = Number(reportId)
  if (!Number.isInteger(id) || id <= 0) {
    positionsState.error = 'Отчёт не открыт — конструктор позиций недоступен.'
    return
  }
  resetForReport(id)
  positionsState.loading = true
  positionsState.error = null
  try {
    await resolveSyncedSet()
    await loadPositions()
    await loadColumns({ force })
  } catch (error) {
    positionsState.error =
      error instanceof ApiError && error.code === 'network'
        ? 'Нет связи с API (backend на порту 8790 не отвечает). Конструктор работает только с живым backend — запустите сервер и повторите.'
        : error.message || 'Не удалось загрузить позиции отчёта'
  } finally {
    positionsState.loading = false
  }
}

export async function ensurePositionsLoaded(reportId = appState.reportId) {
  const id = Number(reportId)
  if (!Number.isInteger(id) || id <= 0) return
  if (positionsState.reportId !== id) resetForReport(id)
  if (positionsState.loading) return
  if (positionsState.positions.length) {
    const previousSetId = positionsState.syncedSet?.setId
    const reportSetIds = (appState.reportSets || []).map((set) => set.set_id)
    if (previousSetId && reportSetIds.length && !reportSetIds.includes(previousSetId)) {
      if (isDirty.value) {
        showToast('Снимок данных отчёта изменился. Сохраните или отмените правки, затем обновите позиции.', 'warn', 7000)
        return
      }
      resetForReport(id)
      await loadPositionsConstructor({ reportId: id })
      return
    }
    if (!positionsState.syncedSet) await resolveSyncedSet()
    if (positionsState.syncedSet && !positionsState.columns.length && !positionsState.columnsLoading) {
      await loadColumns()
    }
    return
  }
  await loadPositionsConstructor({ reportId: id })
}

async function refreshReportAfterChange() {
  const reportId = positionsState.reportId
  if (!reportId) return
  try {
    const detail = await api.report(reportId)
    if (positionsState.reportId === reportId) refreshCurrentReportMeta(detail)
  } catch {
    /* метаданные отчёта не критичны для конструктора */
  }
}

export async function reloadPositions({ force = true } = {}) {
  if (isDirty.value) positionsState.positions = clone(positionsState.baseline).map((p) => ({ ...p, _key: p.id }))
  positionsState.preview = null
  const reportId = positionsState.reportId || appState.reportId
  if (reportId) {
    try {
      const detail = await api.report(reportId)
      refreshCurrentReportMeta(detail)
    } catch {
      /* backend недоступен — loadPositionsConstructor покажет ошибку */
    }
  }
  await loadPositionsConstructor({ force, reportId })
}

export async function reloadColumns() {
  if (!positionsState.syncedSet) await resolveSyncedSet()
  await loadColumns({ force: true })
}

/* ------------------------------------------------------------------ */
/* выбор и фильтры                                                     */
/* ------------------------------------------------------------------ */

export function selectPosition(key) {
  const position = positionsState.positions.find((item) => item._key === key)
  if (!position) return
  positionsState.selectedKey = key
  if (position.id) persistSelected(position.id)
  positionsState.conditionTarget = null
}

export function setPositionsSearch(value) {
  positionsState.search = String(value ?? '')
}

/** Фильтр списка по листу. '' — все листы. */
export function setPositionsSheetFilter(sheetId) {
  const next = String(sheetId ?? '')
  if (next === positionsState.sheetFilter) return
  positionsState.sheetFilter = next
  ensureSelectedInFilter()
}

function ensureSelectedInFilter() {
  const list = visiblePositions.value
  if (!list.length) return
  if (list.some((position) => position._key === positionsState.selectedKey)) return
  const first = list[0]
  positionsState.selectedKey = first._key
  if (first.id) persistSelected(first.id)
}

/** Переместить выбранную позицию на другой лист (сохраняется вместе с позициями). */
export function setPositionSheet(sheetId) {
  const position = selected()
  if (!position) return
  const next = String(sheetId || 'general')
  if ((position.sheet || 'general') === next) return
  position.sheet = next
}

export function setCatalogSearch(value) {
  positionsState.catalogSearch = String(value ?? '')
}

export function setCatalogKind(kind) {
  positionsState.catalogKind = kind || 'all'
}

export function setDraggingField(key) {
  positionsState.dragFieldKey = key ? String(key) : ''
}

/* ------------------------------------------------------------------ */
/* редактирование позиции                                             */
/* ------------------------------------------------------------------ */

function selected() {
  return positionsState.positions.find((position) => position._key === positionsState.selectedKey) || null
}

function syncSort(position) {
  const levels = position.levels || {}
  const nums = [1, 2, 3, 4, 5].map((index) => Number(levels[`level${index}`]?.num) || 0)
  position.sort = [...nums, position.code || '']
}

function renamePathLabel(position, index) {
  const levels = position.levels || {}
  const key = `level${index + 1}`
  levels[key] = { ...(levels[key] || { num: 0 }), label: position.path[index] || '' }
  position.levels = levels
}

export function setPositionEnabled(key, enabled) {
  const position = positionsState.positions.find((item) => item._key === key)
  if (!position) return
  position.enabled = Boolean(enabled)
}

export function toggleSelectedEnabled() {
  const position = selected()
  if (position) position.enabled = position.enabled === false
}

export function setPositionField(field, value) {
  const position = selected()
  if (!position) return
  if (field === 'code') {
    position.code = String(value ?? '')
    syncSort(position)
    return
  }
  if (field === 'name') {
    position.name = String(value ?? '')
    position.path[3] = position.name
    renamePathLabel(position, 3)
    return
  }
  if (field === 'group') {
    position.group = String(value ?? '')
    position.path[0] = position.group
    renamePathLabel(position, 0)
    return
  }
  position[field] = value
}

export function setPositionPath(index, value) {
  const position = selected()
  if (!position) return
  position.path[index] = String(value ?? '')
  renamePathLabel(position, index)
  if (index === 3 && !position.name) position.name = position.path[3]
}

export function setPositionLevelNum(index, value) {
  const position = selected()
  if (!position) return
  const key = `level${index + 1}`
  position.levels = position.levels || {}
  position.levels[key] = { ...(position.levels[key] || { label: position.path[index] || '' }), num: Number(value) || 0 }
  syncSort(position)
}

export function setFormula(value) {
  const position = selected()
  if (!position) return
  position.formula = String(value ?? '')
}

export function insertFieldIntoFormula(key) {
  const position = selected()
  if (!position || !key) return
  const token = `[${key}]`
  const formula = position.formula || ''
  const needsSpace = formula && !/[\s(=+\-*/,]$/.test(formula)
  position.formula = `${formula}${needsSpace ? ' ' : ''}${token}`
}

/* --- поля Tangl для колонок «Элементов статьи» ---------------------- */

/**
 * Вставить поле в колонки «Элементы статьи» на позицию `index` (drop из каталога).
 * Если поле уже есть — оно переносится на новое место; базовые колонки не добавляются.
 */
export function insertPositionField(key, index = null) {
  const position = selected()
  if (!position || !key) return false
  if (BASE_COLUMN_KEYS.has(key)) return false
  if (!Array.isArray(position.fields)) position.fields = []
  const fields = position.fields
  const from = fields.indexOf(key)
  let to = index === null || index === undefined ? fields.length : Number(index)
  if (!Number.isFinite(to)) to = fields.length
  to = Math.max(0, Math.min(Math.trunc(to), fields.length))
  if (from < 0) {
    fields.splice(to, 0, key)
    return true
  }
  fields.splice(from, 1)
  if (from < to) to -= 1
  to = Math.max(0, Math.min(to, fields.length))
  fields.splice(to, 0, key)
  return true
}

export function removePositionField(key) {
  const position = selected()
  if (!position) return
  position.fields = (position.fields || []).filter((field) => field !== key)
}

export function movePositionField(key, delta) {
  const position = selected()
  if (!position) return
  const fields = position.fields || []
  const index = fields.indexOf(key)
  const target = index + Number(delta || 0)
  if (index < 0 || target < 0 || target >= fields.length) return
  const next = fields.slice()
  next.splice(index, 1)
  next.splice(target, 0, key)
  position.fields = next
}

/* --- условия ------------------------------------------------------- */

function nodeAt(root, path) {
  let node = root
  for (const index of path) {
    if (!node || !Array.isArray(node.children) || !node.children[index]) return null
    node = node.children[index]
  }
  return node
}

function parentOf(root, path) {
  if (!path.length) return null
  return nodeAt(root, path.slice(0, -1))
}

function selectedConditions() {
  const position = selected()
  return position ? position.conditions : null
}

export function setConditionTarget(path) {
  positionsState.conditionTarget = Array.isArray(path) ? [...path] : null
}

export function addCondition(path = []) {
  const root = selectedConditions()
  if (!root) return
  let node = nodeAt(root, path)
  if (!node) return
  if (!Array.isArray(node.children)) return
  if (node.op === 'not') {
    showToast('В группе «НЕ» может быть только одно условие — добавьте группу И/ИЛИ', 'warn', 5000)
    return
  }
  node.children.push(createLeaf())
  positionsState.conditionTarget = [...path, node.children.length - 1]
}

/**
 * Перетащили поле из каталога на группу условий: добавить новый лист с этим полем.
 * `path` — путь группы, в которую бросили (по умолчанию корень).
 */
export function addConditionWithField(key, path = []) {
  if (!key) return false
  const root = selectedConditions()
  if (!root) return false
  const node = nodeAt(root, Array.isArray(path) ? path : [])
  if (!node || !Array.isArray(node.children)) return false
  if (node.op === 'not') {
    showToast('В группе «НЕ» может быть только одно условие — добавьте группу И/ИЛИ', 'warn', 5000)
    return false
  }
  node.children.push({ ...createLeaf(), field: String(key) })
  positionsState.conditionTarget = [...path, node.children.length - 1]
  return true
}

export function addGroup(path = [], op = 'or') {
  const root = selectedConditions()
  if (!root) return
  const node = nodeAt(root, path)
  if (!node || !Array.isArray(node.children)) return
  if (node.op === 'not') {
    showToast('В группе «НЕ» может быть только одно условие', 'warn', 5000)
    return
  }
  node.children.push(createGroup(op))
}

export function removeNode(path) {
  const root = selectedConditions()
  if (!root || !path.length) return
  const parent = parentOf(root, path)
  if (!parent || !Array.isArray(parent.children)) return
  parent.children.splice(path[path.length - 1], 1)
  positionsState.conditionTarget = null
}

export function setGroupOp(path, op) {
  const root = selectedConditions()
  if (!root) return
  const node = nodeAt(root, path)
  if (!node || !Array.isArray(node.children)) return
  if (!['and', 'or', 'not'].includes(op)) return
  node.op = op
  if (op === 'not' && node.children.length !== 1) node.children = node.children.slice(0, 1)
}

export function setLeafField(path, field) {
  const root = selectedConditions()
  if (!root) return
  const node = nodeAt(root, path)
  if (!node || Array.isArray(node.children)) return
  node.field = String(field ?? '')
}

export function setLeafOperator(path, operator) {
  const root = selectedConditions()
  if (!root) return
  const node = nodeAt(root, path)
  if (!node || Array.isArray(node.children)) return
  const kind = operatorKind(operator)
  node.operator = operator
  node.value = kind === 'list' ? [] : kind === 'range' ? [null, null] : kind === 'number' ? null : ''
}

export function setLeafValue(path, value) {
  const root = selectedConditions()
  if (!root) return
  const node = nodeAt(root, path)
  if (!node || Array.isArray(node.children)) return
  node.value = value
}

export function insertFieldIntoCondition(key) {
  if (!key) return
  const path = positionsState.conditionTarget
  if (Array.isArray(path)) {
    setLeafField(path, key)
    return
  }
  showToast('Выберите условие (клик по полю условия), чтобы вставить поле', 'info', 4000)
}

/* ------------------------------------------------------------------ */
/* добавление / удаление                                               */
/* ------------------------------------------------------------------ */

export function addPosition() {
  const sequence = positionsState.positions.length + 1
  const sheet = positionsState.sheetFilter || 'general'
  const position = createPosition(sequence, sheet)
  position._key = `new-${Date.now()}`
  positionsState.positions.push(position)
  positionsState.selectedKey = position._key
  positionsState.conditionTarget = null
  return position
}

/** Суффикс копии в названии: «… - копия 2» (снимается при копировании копии). */
const COPY_NAME_RE = /\s*[-–—]\s*копия\s*\d+\s*$/i
/** Суффикс копии в коде: «…-копия-2» (снимается, чтобы коды не разрастались). */
const COPY_CODE_RE = /-копия-\d+$/i

/** Следующий свободный номер копии: и имя, и код должны быть уникальны. */
function nextCopyNumber(baseName, baseCode) {
  const names = new Set(positionsState.positions.map((position) => String(position.name || '').trim().toLowerCase()))
  const codes = new Set(positionsState.positions.map((position) => String(position.code || '').trim()))
  let number = 1
  while (number < 1000) {
    const name = `${baseName} - копия ${number}`.toLowerCase()
    const code = baseCode ? `${baseCode}-копия-${number}` : `копия-${number}`
    if (!names.has(name) && !codes.has(code)) return number
    number += 1
  }
  return 1
}

/** Уникальный id копии (slug), чтобы сервер не склеил длинные названия в один id. */
function uniqueCopyId(base, number) {
  const root = String(base || 'position').replace(/[^a-z0-9_-]+/gi, '-').replace(/^-+|-+$/g, '') || 'position'
  const used = new Set(positionsState.positions.map((position) => position.id).filter(Boolean))
  let n = number
  let candidate = `${root}-copy-${n}`
  while (used.has(candidate)) {
    n += 1
    candidate = `${root}-copy-${n}`
  }
  return candidate
}

/**
 * Копия позиции: условия, формула, поля, место в матрице и лист сохраняются.
 * Название получает суффикс «- копия N», код — «-копия-N» (коды уникальны в отчёте).
 * Копия добавляется сразу после оригинала и становится выбранной.
 */
export function copyPosition(key) {
  const source = positionsState.positions.find((position) => position._key === key)
  if (!source) return null

  const baseName = String(source.name || '').trim().replace(COPY_NAME_RE, '').trim()
  const baseCode = String(source.code || '').trim().replace(COPY_CODE_RE, '').trim()
  const number = nextCopyNumber(baseName || 'Позиция', baseCode)
  const name = `${baseName || 'Позиция'} - копия ${number}`
  const code = baseCode ? `${baseCode}-копия-${number}` : `копия-${number}`

  const copy = clone(source)
  delete copy.stats
  copy._new = true
  copy.id = uniqueCopyId(source.id || slugify(`${name}-${code}`), number)
  copy.typeId = null
  copy.source = 'api'
  copy.name = name
  copy.code = code
  copy.path = Array.isArray(copy.path) ? [...copy.path] : []
  while (copy.path.length < 4) copy.path.push('')
  copy.path[3] = name
  copy.levels = copy.levels && typeof copy.levels === 'object' ? copy.levels : {}
  copy.levels.level4 = { ...(copy.levels.level4 || {}), label: name }
  copy.sort = Array.isArray(copy.sort) ? [...copy.sort] : [0, 0, 0, 0, 0, code]
  copy.sort[5] = code
  copy.enabled = source.enabled !== false
  copy._key = `new-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`

  const index = positionsState.positions.findIndex((position) => position._key === key)
  positionsState.positions.splice(index + 1, 0, copy)
  positionsState.selectedKey = copy._key
  positionsState.conditionTarget = null
  return copy
}

export async function removePosition(key) {
  const position = positionsState.positions.find((item) => item._key === key)
  if (!position) return false
  if (!position.id || position._new) {
    positionsState.positions = positionsState.positions.filter((item) => item._key !== key)
    ensureSelected()
    return true
  }
  if (positionsState.removing) return false
  positionsState.removing = true
  try {
    const result = await positionsApi.deletePosition(positionsState.reportId, position.id)
    await loadPositions()
    await refreshReportAfterChange()
    positionsState.preview = null
    showToast(`Позиция удалена, совпадений пересчитано: ${result.apply?.matchesTotal ?? 0}`, 'success')
    return true
  } catch (error) {
    showToast(`Не удалось удалить позицию: ${error.message}`, 'error', 8000)
    return false
  } finally {
    positionsState.removing = false
  }
}

/* ------------------------------------------------------------------ */
/* сохранение / сброс                                                  */
/* ------------------------------------------------------------------ */

export async function savePositions() {
  if (positionsState.saving || !isDirty.value) return false
  positionsState.saving = true
  const selectedCode = selectedPosition.value?.code || ''
  const draft = positionsState.positions.map((position) => pickPosition(position))
  try {
    const result = await positionsApi.savePositions(positionsState.reportId, draft)
    await loadPositions()
    await refreshReportAfterChange()
    if (selectedCode) {
      const match = positionsState.positions.find(
        (position) => position.code === selectedCode || position.id === selectedCode,
      )
      if (match) selectPosition(match._key)
    }
    positionsState.preview = null
    positionsState.updatedAt = result.updatedAt || new Date().toISOString()
    const apply = result.apply || {}
    showToast(
      `Сохранено позиций: ${result.count}, совпадений: ${apply.matchesTotal ?? 0}` +
        (apply.sets?.length ? ` (наборов ${apply.sets.length})` : '') +
        (apply.overlapElementsTotal ? `, пересечений: ${apply.overlapElementsTotal}` : ''),
      'success',
      7000,
    )
    return true
  } catch (error) {
    const details = Array.isArray(error?.details) ? error.details : []
    const first = details.length
      ? `${details[0].path ? details[0].path + ' — ' : ''}${details[0].message}`
      : ''
    showToast(`Ошибка сохранения: ${first || error.message || 'не удалось сохранить позиции'}`, 'error', 9000)
    return false
  } finally {
    positionsState.saving = false
  }
}

export function cancelChanges({ silent = false } = {}) {
  if (!isDirty.value) return
  positionsState.positions = clone(positionsState.baseline).map((position) => ({
    ...position,
    _key: position.id || `new-${Math.random().toString(36).slice(2, 9)}`,
  }))
  positionsState.preview = null
  ensureSelected()
  if (!silent) showToast('Изменения отменены — восстановлен сохранённый справочник', 'info')
}

export async function resetPositionsFromSeed() {
  if (positionsState.resetting) return false
  positionsState.resetting = true
  try {
    const result = await positionsApi.resetPositions(positionsState.reportId)
    await loadPositions()
    await refreshReportAfterChange()
    positionsState.preview = null
    showToast(
      `Справочник сброшен из сида: ${result.count} позиций, совпадений ${result.apply?.matchesTotal ?? 0}`,
      'success',
      7000,
    )
    return true
  } catch (error) {
    showToast(`Не удалось сбросить позиции: ${error.message}`, 'error', 8000)
    return false
  } finally {
    positionsState.resetting = false
  }
}

/* ------------------------------------------------------------------ */
/* предпросмотр                                                        */
/* ------------------------------------------------------------------ */

export function previewFor(id) {
  const position = positionsState.positions.find((entry) => entry.id === id)
  const item = previewItemFor(position)
  if (item) return { ...item, source: 'preview' }
  const stats = position?.stats
  if (stats && (stats.elements || stats.measure)) {
    return { matched: stats.elements || 0, measureSum: stats.measure ?? null, unit: position.unit, sample: [], source: 'stats' }
  }
  return null
}

/** Результат предпросмотра для позиции: по id, а для новой (ещё без id) — по коду. */
export function previewItemFor(position) {
  if (!position || !positionsState.preview) return null
  return (
    positionsState.preview.byId?.[position.id] ||
    positionsState.preview.byCode?.[position.code] ||
    null
  )
}

export async function runPositionsPreview() {
  if (positionsState.previewLoading) return
  const versionId = positionsState.syncedSet?.versionId
  if (!versionId) {
    positionsState.previewError =
      'Нет синхронизированной версии — предпросмотр недоступен. Синхронизируйте модель на странице «Модели».'
    showToast(positionsState.previewError, 'warn', 6000)
    return
  }
  positionsState.previewLoading = true
  positionsState.previewError = null
  try {
    const started = Date.now()
    const result = await positionsApi.previewPositions(positionsState.reportId, {
      modelVersionId: versionId,
      positions: positionsState.positions.map((position) => pickPosition(position)),
    })
    const byId = {}
    const byCode = {}
    for (const item of result.items || []) {
      byId[item.id] = item
      byCode[item.code] = item
    }
    positionsState.preview = {
      byId,
      byCode,
      items: result.items || [],
      summary: result.summary || null,
      setId: result.setId,
      modelVersionId: result.modelVersionId,
    }
    positionsState.previewAt = new Date().toISOString()
    const summary = result.summary || {}
    showToast(
      `Предпросмотр за ${((Date.now() - started) / 1000).toFixed(1)} с: элементов ${summary.matchedElements ?? 0}` +
        `, пересечений ${summary.overlapElements ?? 0}`,
      'success',
    )
  } catch (error) {
    positionsState.previewError =
      error?.code === 'version_not_synced'
        ? 'Версия не синхронизирована — сначала выполните синхронизацию модели.'
        : error.message || 'Не удалось выполнить предпросмотр'
    showToast(`Предпросмотр: ${positionsState.previewError}`, 'error', 7000)
  } finally {
    positionsState.previewLoading = false
  }
}

export function clearPositionsPreview() {
  positionsState.preview = null
  positionsState.previewError = null
  positionsState.previewAt = null
}

/* ------------------------------------------------------------------ */
/* экспорт семантической модели отчёта и xlsx для Revit                */
/* ------------------------------------------------------------------ */

/**
 * Общий запуск экспорта.
 *
 * `json` — семантическая модель отчёта: статьи позиций, правила классификации
 * (описание по классификатору отдельно) и параметры расчёта. `xlsx-model` — та же
 * семантическая модель в .xlsx. `xlsx` — совместимая
 * «Таблица по заполнению BIM-модели» для CodeSchedules.
 *
 * Позиции уходят как есть, поэтому несохранённые правки тоже попадают в файл.
 */
async function runExport(format = 'json') {
  if (positionsState.exporting) return null
  const kind = ['json', 'xlsx', 'xlsx-model'].includes(format) ? format : 'json'
  const reportId = appState.reportId
  if (!reportId) {
    showToast('Не удалось экспортировать: отчёт не открыт', 'error', 9000)
    return null
  }
  positionsState.exporting = true
  try {
    // Экспорт доступен и со страницы настроек, где конструктор ещё не загружался:
    // тогда уходит пустой черновик, и сервер берёт сохранённый справочник.
    const hasDraft = String(positionsState.reportId) === String(reportId)
      && positionsState.positions.length > 0
    const snapshot = hasDraft
      ? positionsState.positions.map((position) => pickPosition(position))
      : null
    const withDraft = Boolean(hasDraft && isDirty.value)
    const result = kind === 'xlsx'
      ? await positionsApi.exportParametersXlsx(reportId, snapshot)
      : kind === 'xlsx-model'
        ? await positionsApi.exportReportModelXlsx(reportId, snapshot)
        : await positionsApi.exportReportModel(reportId, snapshot)
    downloadBlob(result.blob, result.filename)
    positionsState.exportResult = {
      rows: result.rows,
      parameters: result.parameters,
      at: new Date().toISOString(),
      withDraft,
      format: kind,
    }
    const suffix = withDraft ? ' (включая несохранённые правки)' : ''
    if (result.rows) {
      showToast(
        kind !== 'xlsx'
          ? `Семантическая модель${kind === 'xlsx-model' ? ' (xlsx)' : ''}: ${fmtInt(result.rows)} позиций, ${fmtInt(result.parameters)} параметров${suffix}`
          : `Таблица параметров: ${fmtInt(result.rows)} строк, ${fmtInt(result.parameters)} параметров${suffix}`,
        'success',
        6000,
      )
    } else if (kind !== 'xlsx') {
      showToast('В отчёте нет позиций для семантической модели', 'warn', 7000)
    } else {
      showToast(
        'Таблица параметров пуста: ни одна позиция не отобрала элементы на моделях отчёта. ' +
          'Проверьте условия позиций и синхронизацию моделей.',
        'warn',
        9000,
      )
    }
    return result
  } catch (error) {
    showToast(`Не удалось экспортировать: ${error.message}`, 'error', 9000)
    return null
  } finally {
    positionsState.exporting = false
  }
}

export function exportReportModel() {
  return runExport('json')
}

export function exportReportModelXlsx() {
  return runExport('xlsx-model')
}

export function exportPositionsTableXlsx() {
  return runExport('xlsx')
}

/* ------------------------------------------------------------------ */
/* экспорт для компонентов                                             */
/* ------------------------------------------------------------------ */

export const positionsDerived = {
  dirtyByKey,
  dirtyCount,
  isDirty,
  selectedPosition,
  enabledCount,
  configuredCount,
  positionsCount,
  fieldPasses,
  groupedPositions,
  sheetTree,
  sheetOptions,
  visiblePositions,
  fieldUsage,
  catalog,
  catalogKindCounts,
}

export const positionsActions = {
  loadPositionsConstructor,
  ensurePositionsLoaded,
  reloadPositions,
  reloadColumns,
  selectPosition,
  setPositionsSearch,
  setPositionsSheetFilter,
  setPositionSheet,
  setCatalogSearch,
  setCatalogKind,
  setDraggingField,
  setPositionEnabled,
  toggleSelectedEnabled,
  setPositionField,
  setPositionPath,
  setPositionLevelNum,
  setFormula,
  insertFieldIntoFormula,
  insertPositionField,
  removePositionField,
  movePositionField,
  addCondition,
  addConditionWithField,
  addGroup,
  removeNode,
  setGroupOp,
  setLeafField,
  setLeafOperator,
  setLeafValue,
  setConditionTarget,
  insertFieldIntoCondition,
  addPosition,
  copyPosition,
  removePosition,
  savePositions,
  cancelChanges,
  resetPositionsFromSeed,
  previewFor,
  previewItemFor,
  runPositionsPreview,
  clearPositionsPreview,
  exportReportModel,
  exportReportModelXlsx,
  exportPositionsTableXlsx,
}

export { GROUP_LABELS, OPERATORS, OPERATOR_INFO, FIELD_LIMIT, batchCount, requestsWord, slugify, conditionFields, formulaFields, conditionLeafCount }
