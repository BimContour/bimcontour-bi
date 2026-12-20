<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'

import {
  appState,
  clearDrawerFilters,
  closeDrawer,
  countDrawerFilters,
  focusElementInViewer,
  loadElementsForRow,
  normalizeDrawerFilters,
  setDrawerFilters,
  setDrawerSearch,
  setDrawerSort,
  showToast,
} from '@/stores/app'
import { fmtInt, fmtValue, shortModelName } from '@/utils/format'
import EmptyState from '@/components/common/EmptyState.vue'
import Icon from '@/components/common/Icon.vue'

const drawer = computed(() => appState.drawer)
const columns = computed(() => drawer.value.data?.columns || [])
const items = computed(() => drawer.value.data?.items || [])
const total = computed(() => drawer.value.data?.total ?? items.value.length)
const totalAll = computed(() => {
  const value = Number(drawer.value.totalAll)
  return Number.isFinite(value) ? value : null
})
const isNarrowed = computed(() => totalAll.value !== null && total.value < totalAll.value)
const rowLabel = computed(
  () => appState.selection.row?.label || drawer.value.articleLabel || 'статья не выбрана',
)
const highlightedElNum = computed(() => drawer.value.highlightedElNum)
const highlightedVersionId = computed(() => drawer.value.highlightedVersionId)

/* ------------------------------------------------------------------ */
/* серверные фильтры по столбцам                                       */
/* ------------------------------------------------------------------ */
const TEXT_FILTER_KEYS = ['revitId', 'name', 'modelVersionId', 'category', 'building', 'floor']
const NUMBER_FILTER_KEYS = ['bimMin', 'bimMax']

const filterDraft = reactive({
  revitId: '',
  name: '',
  modelVersionId: '',
  category: '',
  building: '',
  floor: '',
  bimMin: '',
  bimMax: '',
  status: '',
  fields: {},
  fieldRanges: {},
})
const openFilter = ref('')

let filterTimer = null
let searchTimer = null
const rowRefs = new Map()

const activeFilterCount = computed(() => countDrawerFilters(drawer.value.filters))
const hasFilters = computed(() => activeFilterCount.value > 0)
const searchText = computed(() => String(appState.drawer.search || '').trim())
const hasSearch = computed(() => searchText.value.length > 0)
// «Элементы без статьи» и «Не хватает параметров классификации» — не статьи:
// статус заполнения у них не считается.
const showStatus = computed(() => !appState.selection.row?.synthetic)
const colspan = computed(() => (showStatus.value ? 9 : 7) + columns.value.length)

const STATUS_FILTER_OPTIONS = [
  { value: '', label: 'Все' },
  { value: 'filled', label: 'Заполнен' },
  { value: 'partial', label: 'Частично заполнен' },
]

function resetSearch() {
  appState.drawer.search = ''
  setDrawerSearch('')
}

/* ------------------------------------------------------------------ */
/* серверная сортировка по столбцам                                    */
/* ------------------------------------------------------------------ */
// Ключи sort для API: базовые колонки + динамические поля (ключ колонки).
// sortType: num для Ид (Revit ID)/BIM/числовых полей, text для строковых.
const SORT_FIELDS = {
  revitId: { sort: 'revitId', sortType: 'num', title: 'Ид' },
  name: { sort: 'name', sortType: 'text', title: 'Наименование' },
  modelVersionId: { sort: 'model', sortType: 'text', title: 'Модель' },
  category: { sort: 'category', sortType: 'text', title: 'Категория' },
  building: { sort: 'building', sortType: 'text', title: 'Корпус' },
  floor: { sort: 'floor', sortType: 'num', title: 'Этаж' },
  bim: { sort: 'measure', sortType: 'num', title: 'BIM' },
  status: { sort: 'status', sortType: 'num', title: 'Статус' },
}

const BASE_HEAD_COLUMNS = [
  { key: 'revitId', label: 'Ид', sort: SORT_FIELDS.revitId, thClass: 'elements-table__num' },
  { key: 'name', label: 'Наименование', sort: SORT_FIELDS.name },
  { key: 'modelVersionId', label: 'Модель', sort: SORT_FIELDS.modelVersionId },
  { key: 'category', label: 'Категория', sort: SORT_FIELDS.category },
  { key: 'building', label: 'Корпус', sort: SORT_FIELDS.building },
  { key: 'floor', label: 'Этаж', sort: SORT_FIELDS.floor },
  { key: 'bim', label: 'BIM', sort: SORT_FIELDS.bim },
  { key: 'status', label: 'Статус', sort: SORT_FIELDS.status, statusOnly: true },
]
const headColumns = computed(
  () => BASE_HEAD_COLUMNS.filter((column) => !column.statusOnly || showStatus.value),
)

function fieldFilterKey(column) {
  return `field:${column.key}`
}

function isNumericColumn(column) {
  return Boolean(column?.unit)
}

function rangeForColumn(key) {
  if (!filterDraft.fieldRanges[key]) filterDraft.fieldRanges[key] = { min: '', max: '' }
  return filterDraft.fieldRanges[key]
}

function hasColumnFilter(key) {
  const filters = drawer.value.filters || {}
  if (key === 'bim') return filters.bimMin !== undefined || filters.bimMax !== undefined
  if (key.startsWith('field:')) {
    const fieldKey = key.slice('field:'.length)
    const column = columns.value.find((item) => item.key === fieldKey)
    if (isNumericColumn(column)) return Boolean(filters.fieldRanges?.[fieldKey])
    return Boolean(filters.fields?.[fieldKey])
  }
  return Boolean(filters[key])
}

function filterButtonLabel(key, title) {
  return hasColumnFilter(key)
    ? `Фильтр по «${title}» (активен)`
    : `Фильтр по «${title}»`
}

function isFilterPopoverRight(key) {
  return key === 'bim' || key === 'status' || key.startsWith('field:')
}

function toggleFilter(key) {
  openFilter.value = openFilter.value === key ? '' : key
}

function closeFilter() {
  openFilter.value = ''
}

const FILL_STATUS_LABELS = {
  filled: 'Заполнен',
  partial: 'Частично заполнен',
}

function fillStatusLabel(item) {
  return FILL_STATUS_LABELS[item?.fillStatus] || '—'
}

function fillStatusClass(item) {
  if (item?.fillStatus === 'partial') return 'pbi-badge--warn'
  if (item?.fillStatus === 'filled') return 'pbi-badge--good'
  return 'pbi-badge--muted'
}

/**
 * Подсказка статуса: у «частичного» перечисляем реальные причины — пустой
 * обязательный параметр («KS_Номер корпуса», правило на сервере) и/или
 * нерассчитанный объём.
 */
function fillStatusHint(item) {
  if (item?.fillStatus === 'filled') {
    return 'Объём рассчитан (больше 0), обязательные параметры заполнены'
  }
  const reasons = []
  const missing = missingFieldsText(item)
  if (missing) reasons.push(`не заполнено: ${missing}`)
  if (!(Number(item?.measure) > 0)) {
    reasons.push('объём не рассчитан (0 или пусто)')
  }
  return `Частично заполнен: ${reasons.join('; ') || 'недостаточно данных для расчёта'}; объём частично заполненных элементов не входит в BIM статьи`
}

function missingFieldsText(item) {
  if (!Array.isArray(item?.missingFields) || !item.missingFields.length) return ''
  return item.missingFields.join(', ')
}

/**
 * Текст колонки «Не заполнено»: имена пустых параметров из ответа API.
 * Если объём не рассчитан, а пустых параметров нет (например, в модели стоит 0),
 * показываем причину статуса, чтобы ячейка не выглядела пустой у частичного элемента.
 */
function missingCellText(item) {
  const missing = missingFieldsText(item)
  if (missing) return missing
  if (item?.fillStatus === 'partial' && !(Number(item?.measure) > 0)) {
    return 'Объём не рассчитан (0 или пусто)'
  }
  return ''
}

function missingCellTitle(item) {
  const missing = missingCellText(item)
  if (missing) return `Не заполнено: ${missing}`
  if (item?.fillStatus === 'filled') return 'Все обязательные параметры заполнены'
  return 'Обязательные параметры заполнены'
}

const currentSort = computed(() => drawer.value.sort || { key: '', dir: '', sortType: '' })

function descriptorForColumn(column) {
  return {
    // контракт API: произвольная колонка = field:<key из columns>
    sort: `field:${column.key}`,
    sortType: column.unit ? 'num' : 'text',
    title: column.label || column.key,
  }
}

function toggleSort(descriptor) {
  if (!descriptor?.sort) return
  const current = currentSort.value
  let next
  if (current.key !== descriptor.sort) {
    next = { key: descriptor.sort, dir: 'asc', sortType: descriptor.sortType || 'text' }
  } else if (current.dir === 'asc') {
    next = { key: descriptor.sort, dir: 'desc', sortType: descriptor.sortType || 'text' }
  } else {
    next = { key: '', dir: '', sortType: '' }
  }
  setDrawerSort(next)
}

function sortIndicator(descriptor) {
  const current = currentSort.value
  if (!descriptor?.sort || current.key !== descriptor.sort) return '↕'
  return current.dir === 'asc' ? '↑' : '↓'
}

function sortTitle(descriptor) {
  if (!descriptor?.sort) return ''
  if (currentSort.value.key !== descriptor.sort) {
    return `Сортировать по «${descriptor.title}» (по возрастанию)`
  }
  if (currentSort.value.dir === 'asc') {
    return `Сортировать по «${descriptor.title}» (по убыванию)`
  }
  return `Убрать сортировку по «${descriptor.title}»`
}

const sortLabel = computed(() => {
  const current = currentSort.value
  if (!current.key) return ''
  const base = Object.values(SORT_FIELDS).find((field) => field.sort === current.key)
  const fieldKey = current.key.startsWith('field:') ? current.key.slice('field:'.length) : ''
  const column =
    columns.value.find((item) => item.key === current.key) ||
    columns.value.find((item) => item.key === fieldKey)
  const title = base?.title || column?.label || fieldKey || current.key
  return `${title} ${current.dir === 'asc' ? '↑' : '↓'}`
})

function syncDraftFromStore() {
  const filters = drawer.value.filters || {}
  for (const key of TEXT_FILTER_KEYS) filterDraft[key] = filters[key] ?? ''
  for (const key of NUMBER_FILTER_KEYS) filterDraft[key] = filters[key] ?? ''
  filterDraft.status = filters.status ?? ''
  const nextFields = {}
  const nextRanges = {}
  for (const column of columns.value) {
    nextFields[column.key] = filters.fields?.[column.key] ?? ''
    const range = filters.fieldRanges?.[column.key] || {}
    nextRanges[column.key] = { min: range.min ?? '', max: range.max ?? '' }
  }
  filterDraft.fields = nextFields
  filterDraft.fieldRanges = nextRanges
}

watch(
  () => [appState.drawer.articleLabel, columns.value.map((column) => column.key).join('|')],
  () => syncDraftFromStore(),
  { immediate: true },
)

function buildDraftFilters() {
  return normalizeDrawerFilters({
    revitId: filterDraft.revitId,
    name: filterDraft.name,
    modelVersionId: filterDraft.modelVersionId,
    category: filterDraft.category,
    building: filterDraft.building,
    floor: filterDraft.floor,
    bimMin: filterDraft.bimMin,
    bimMax: filterDraft.bimMax,
    status: filterDraft.status,
    fields: filterDraft.fields,
    fieldRanges: filterDraft.fieldRanges,
  })
}

function applyFiltersNow() {
  if (filterTimer) {
    clearTimeout(filterTimer)
    filterTimer = null
  }
  const next = buildDraftFilters()
  if (JSON.stringify(next) === JSON.stringify(drawer.value.filters)) return
  setDrawerFilters(next)
}

function scheduleFilters() {
  if (filterTimer) clearTimeout(filterTimer)
  filterTimer = setTimeout(applyFiltersNow, 280)
}

function setStatusFilter(value) {
  filterDraft.status = value
  applyFiltersNow()
}

function onSelectFilterChange(key, event) {
  filterDraft[key] = String(event?.target?.value ?? '')
  applyFiltersNow()
}

function resetFilters() {
  if (filterTimer) clearTimeout(filterTimer)
  for (const key of TEXT_FILTER_KEYS) filterDraft[key] = ''
  for (const key of NUMBER_FILTER_KEYS) filterDraft[key] = ''
  filterDraft.status = ''
  filterDraft.fields = Object.fromEntries(columns.value.map((column) => [column.key, '']))
  filterDraft.fieldRanges = Object.fromEntries(
    columns.value.map((column) => [column.key, { min: '', max: '' }]),
  )
  openFilter.value = ''
  if (hasFilters.value) clearDrawerFilters()
}

function resetColumnFilter(key) {
  if (filterTimer) {
    clearTimeout(filterTimer)
    filterTimer = null
  }
  if (key === 'bim') {
    filterDraft.bimMin = ''
    filterDraft.bimMax = ''
  } else if (key === 'status') {
    filterDraft.status = ''
  } else if (key.startsWith('field:')) {
    const fieldKey = key.slice('field:'.length)
    const column = columns.value.find((item) => item.key === fieldKey)
    if (isNumericColumn(column)) filterDraft.fieldRanges[fieldKey] = { min: '', max: '' }
    else filterDraft.fields[fieldKey] = ''
  } else if (Object.prototype.hasOwnProperty.call(filterDraft, key)) {
    filterDraft[key] = ''
  }
  applyFiltersNow()
}

/* ------------------------------------------------------------------ */
/* общий поиск по элементам (независим от column-фильтров)             */
/* ------------------------------------------------------------------ */
function onSearchInput(event) {
  appState.drawer.search = event.target.value
  if (searchTimer) clearTimeout(searchTimer)
  searchTimer = setTimeout(() => {
    setDrawerSearch(appState.drawer.search)
  }, 320)
}

/* ------------------------------------------------------------------ */
/* значения для выпадающих фильтров Категории / Корпуса / Этажа       */
/* ------------------------------------------------------------------ */
// Копим увиденные значения по статье: после применения фильтра текущая
// страница сужается, но выбор в popover не должен из-за этого пропадать.
const optionPool = reactive({ category: [], building: [], floor: [] })
watch(
  items,
  (list) => {
    for (const item of list || []) {
      for (const key of ['category', 'building', 'floor']) {
        const value = String(item?.[key] ?? '').trim()
        if (value && !optionPool[key].includes(value)) optionPool[key].push(value)
      }
    }
  },
  { immediate: true },
)
watch(
  () => [appState.reportId, appState.drawer.articleLabel],
  () => {
    optionPool.category = []
    optionPool.building = []
    optionPool.floor = []
  },
)

function withSelected(options, selected) {
  const value = String(selected ?? '').trim()
  if (!value || options.includes(value)) return options
  return [...options, value]
}

const categoryOptions = computed(() => [...optionPool.category]
  .sort((a, b) => a.localeCompare(b, 'ru')))
const buildingOptions = computed(() => {
  const result = new Set(appState.general?.buildings || [])
  for (const value of optionPool.building) result.add(value)
  return [...result]
})
const floorOptions = computed(() => [...optionPool.floor].sort((a, b) => {
  const na = Number(a)
  const nb = Number(b)
  if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb
  return a.localeCompare(b, 'ru')
}))
const categoryFilterOptions = computed(
  () => withSelected(categoryOptions.value, filterDraft.category),
)
const buildingFilterOptions = computed(
  () => withSelected(buildingOptions.value, filterDraft.building),
)
const floorFilterOptions = computed(
  () => withSelected(floorOptions.value, filterDraft.floor),
)
const modelFilterOptions = computed(() => {
  const options = modelOptions.value
  const value = filterDraft.modelVersionId
  if (!value || options.some((option) => option.value === value)) return options
  return [...options, { value, label: modelByVersion.value.get(value)?.short || value }]
})

/**
 * Модели/файлы, загруженные в снимок отчёта: активные наборы (обычно 3), а не все
 * синхронизированные версии из каталога. Источник — activeSets ответа /report/elements;
 * запасной — reportSets из /api/reports/:id (mock и ответы без activeSets).
 */
const reportModelSets = computed(() => {
  const fromDrawer = Array.isArray(drawer.value.data?.activeSets) ? drawer.value.data.activeSets : []
  const source = fromDrawer.length ? fromDrawer : (appState.reportSets || [])
  return source
    .map((set) => ({
      modelName: set?.modelName ?? set?.model_name ?? '',
      versionId: set?.versionId ?? set?.version_id ?? '',
      versionIndex: set?.versionIndex ?? set?.version_index ?? 0,
    }))
    .filter((set) => set.versionId)
})

const modelOptions = computed(() => {
  const seen = new Set()
  const options = []
  for (const set of reportModelSets.value) {
    if (seen.has(set.versionId)) continue
    seen.add(set.versionId)
    options.push({
      value: set.versionId,
      label: `${shortModelName(set.modelName)} · v${set.versionIndex}`,
    })
  }
  return options
})

/** versionId → подпись модели (колонка «Модель» и подсветка). */
const modelByVersion = computed(() => {
  const map = new Map()
  const add = (set) => {
    if (!set?.versionId || map.has(set.versionId)) return
    map.set(set.versionId, {
      short: shortModelName(set.modelName),
      name: set.modelName,
      versionIndex: set.versionIndex,
    })
  }
  for (const set of reportModelSets.value) add(set)
  // Запасной словарь подписей: если строки пришли из версии вне текущего снимка.
  for (const set of appState.syncSets || []) add(set)
  return map
})

function modelLabel(item) {
  const info = modelByVersion.value.get(item?.modelVersionId)
  if (info) return `${info.short} · v${info.versionIndex}`
  return item?.modelVersionId ? String(item.modelVersionId).slice(0, 8) : '—'
}

function rowKey(item) {
  return `${item?.modelVersionId || ''}|${item?.elNum}`
}

function isHighlighted(item) {
  if (item?.elNum !== highlightedElNum.value) return false
  if (!highlightedVersionId.value) return true
  return item?.modelVersionId === highlightedVersionId.value
}

function setRowRef(elNum, el) {
  if (el) rowRefs.set(elNum, el)
  else rowRefs.delete(elNum)
}

watch([highlightedElNum, highlightedVersionId], async ([elNum, versionId]) => {
  if (elNum === null || elNum === undefined) return
  await nextTick()
  const key = `${versionId || ''}|${elNum}`
  const element = rowRefs.get(key)
  if (element) element.scrollIntoView({ block: 'nearest' })
})

function onKeydown(event) {
  if (event.key !== 'Escape') return
  if (openFilter.value) {
    openFilter.value = ''
    return
  }
  if (drawer.value.open) onClose()
}

function onFilterPointerDown(event) {
  if (!openFilter.value) return
  const target = event.target
  if (target instanceof Element
    && (target.closest('.elements-table__filter-popover')
      || target.closest('.elements-table__filter-btn'))) return
  openFilter.value = ''
}

/* ------------------------------------------------------------------ */
/* правый клик по ячейке: копирование её значения                      */
/* ------------------------------------------------------------------ */
const cellMenu = ref(null)
const cellMenuEl = ref(null)

/** Пустое значение ячейки → '' (меню предлагает «пусто» и не копирует). */
function cellText(value) {
  if (value === null || value === undefined) return ''
  return String(value)
}

function closeCellMenu() {
  if (!cellMenu.value) return
  cellMenu.value = null
  document.removeEventListener('pointerdown', onCellMenuOutside, true)
  document.removeEventListener('keydown', onCellMenuKeydown, true)
  window.removeEventListener('scroll', closeCellMenu, true)
  window.removeEventListener('resize', closeCellMenu)
}

function onCellMenuOutside(event) {
  if (cellMenuEl.value && cellMenuEl.value.contains(event.target)) return
  closeCellMenu()
}

function onCellMenuKeydown(event) {
  if (event.key !== 'Escape') return
  event.stopPropagation()
  closeCellMenu()
}

function openCellMenu(event) {
  const cell = event.target instanceof Element ? event.target.closest('td') : null
  if (!cell) return
  closeCellMenu()
  const width = 260
  const height = 78
  const x = Math.max(6, Math.min(event.clientX, window.innerWidth - width - 6))
  const y = Math.max(6, Math.min(event.clientY, window.innerHeight - height - 6))
  cellMenu.value = { x, y, value: cellText(cell.dataset.copy) }
  document.addEventListener('pointerdown', onCellMenuOutside, true)
  document.addEventListener('keydown', onCellMenuKeydown, true)
  window.addEventListener('scroll', closeCellMenu, true)
  window.addEventListener('resize', closeCellMenu)
}

/** Запасной путь для http-контекста, где нет navigator.clipboard. */
function fallbackCopy(text) {
  try {
    const area = document.createElement('textarea')
    area.value = text
    area.setAttribute('readonly', '')
    area.style.position = 'fixed'
    area.style.top = '-1000px'
    area.style.opacity = '0'
    document.body.appendChild(area)
    area.select()
    const ok = document.execCommand('copy')
    area.remove()
    return ok
  } catch {
    return false
  }
}

async function copyCellValue() {
  const value = cellMenu.value?.value || ''
  closeCellMenu()
  if (!value) return
  let ok = false
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value)
      ok = true
    }
  } catch {
    ok = false
  }
  if (!ok) ok = fallbackCopy(value)
  showToast(ok ? `Скопировано: ${value}` : 'Не удалось скопировать значение', ok ? 'success' : 'error')
}

onMounted(() => {
  document.addEventListener('keydown', onKeydown)
  document.addEventListener('pointerdown', onFilterPointerDown, true)
})
onBeforeUnmount(() => {
  closeCellMenu()
  document.removeEventListener('keydown', onKeydown)
  document.removeEventListener('pointerdown', onFilterPointerDown, true)
  if (filterTimer) clearTimeout(filterTimer)
  if (searchTimer) clearTimeout(searchTimer)
})

function reload() {
  const row = appState.selection.row
  if (row) loadElementsForRow(row, { reset: true })
}

function onClose() {
  closeDrawer()
}
</script>

<template>
  <Teleport to="body">
    <Transition name="drawer">
      <div v-if="drawer.open" class="elements-drawer">
        <section class="elements-drawer__panel" role="dialog" aria-label="Элементы статьи">
          <header class="elements-drawer__header">
            <Icon name="table" :size="15" class="elements-drawer__icon" />
            <span class="elements-drawer__title">Элементы статьи</span>
            <span class="pbi-badge pbi-badge--accent elements-drawer__label" :title="rowLabel">
              {{ rowLabel }}
            </span>
            <span class="pbi-badge pbi-badge--muted">
              {{ fmtInt(total) }} {{ total === 1 ? 'элемент' : 'элементов' }}
            </span>
            <span
              v-if="activeFilterCount"
              class="pbi-badge pbi-badge--accent"
              title="Активные фильтры по столбцам"
            >
              фильтров: {{ activeFilterCount }}
            </span>
            <button
              v-if="activeFilterCount"
              type="button"
              class="pbi-btn pbi-btn--xs"
              title="Сбросить фильтры по столбцам"
              @click="resetFilters"
            >
              <Icon name="close" :size="10" />
              Сбросить фильтры
            </button>
            <span
              v-if="sortLabel"
              class="pbi-badge pbi-badge--muted elements-drawer__sort-badge"
              title="Активная сортировка (клик по заголовку меняет направление)"
            >
              сортировка: {{ sortLabel }}
            </span>
            <span class="pbi-card__spacer" />
            <span v-if="drawer.loading" class="pbi-spinner pbi-spinner--sm" />
            <input
              class="pbi-input pbi-input--search elements-drawer__search"
              placeholder="Поиск по элементам"
              :value="appState.drawer.search"
              @input="onSearchInput"
            />
            <button type="button" class="pbi-btn pbi-btn--icon" title="Закрыть" @click="onClose">
              <Icon name="close" :size="13" />
            </button>
          </header>

          <div class="elements-drawer__body">
            <div v-if="drawer.loading && !drawer.data" class="elements-drawer__loading">
              <span class="pbi-spinner" />
              <span>Загрузка элементов…</span>
            </div>

            <EmptyState
              v-else-if="drawer.error && !drawer.data"
              icon="warning"
              compact
              title="Не удалось загрузить элементы"
              :text="drawer.error"
              action-label="Повторить"
              @action="reload"
            />

            <template v-else-if="drawer.data">
              <div v-if="drawer.error" class="elements-drawer__error">
                <Icon name="warning" :size="13" />
                <span class="grow">{{ drawer.error }}</span>
                <button type="button" class="pbi-btn pbi-btn--xs" @click="reload">
                  Повторить
                </button>
              </div>

              <table class="elements-table">
                <thead>
                  <tr class="elements-table__head">
                    <th
                      v-for="column in headColumns"
                      :key="column.key"
                      :class="[column.thClass, { 'is-filter-open': openFilter === column.key }]"
                    >
                      <div class="elements-table__th">
                        <button
                          type="button"
                          class="elements-table__sort"
                          :class="{ 'is-active': currentSort.key === column.sort.sort }"
                          :title="sortTitle(column.sort)"
                          @click="toggleSort(column.sort)"
                        >
                          {{ column.label }}
                          <span class="elements-table__sort-ind">{{ sortIndicator(column.sort) }}</span>
                        </button>
                        <button
                          type="button"
                          class="elements-table__filter-btn"
                          :class="{ 'is-active': hasColumnFilter(column.key) }"
                          :data-column="column.key"
                          :title="filterButtonLabel(column.key, column.label)"
                          :aria-label="filterButtonLabel(column.key, column.label)"
                          :aria-expanded="openFilter === column.key"
                          @click.stop="toggleFilter(column.key)"
                        >
                          <Icon name="filter" :size="10" />
                        </button>

                        <div
                          v-if="openFilter === column.key"
                          class="elements-table__filter-popover"
                          :class="{ 'elements-table__filter-popover--right': isFilterPopoverRight(column.key) }"
                          role="dialog"
                          :aria-label="`Фильтр по «${column.label}»`"
                          @click.stop
                        >
                          <label v-if="column.key === 'revitId'" class="elements-table__filter-field">
                            <span class="elements-table__filter-label">ID Revit</span>
                            <input
                              v-model="filterDraft.revitId"
                              type="search"
                              class="pbi-input"
                              inputmode="numeric"
                              placeholder="Например, 7859241"
                              aria-label="Фильтр по Ид (Revit)"
                              @input="scheduleFilters"
                            />
                            <span class="elements-table__filter-hint">Число — точное совпадение, текст — содержит</span>
                          </label>

                          <label v-else-if="column.key === 'name'" class="elements-table__filter-field">
                            <span class="elements-table__filter-label">Наименование содержит</span>
                            <input
                              v-model="filterDraft.name"
                              type="search"
                              class="pbi-input"
                              placeholder="Например, Плита"
                              aria-label="Фильтр по наименованию"
                              @input="scheduleFilters"
                            />
                          </label>

                          <label v-else-if="column.key === 'modelVersionId'" class="elements-table__filter-field">
                            <span class="elements-table__filter-label">Модель</span>
                            <select
                              :value="filterDraft.modelVersionId"
                              class="pbi-select"
                              aria-label="Фильтр по модели"
                              title="Фильтр по модели"
                              @change="onSelectFilterChange('modelVersionId', $event)"
                            >
                              <option value="">Все модели</option>
                              <option
                                v-for="option in modelFilterOptions"
                                :key="option.value"
                                :value="option.value"
                              >
                                {{ option.label }}
                              </option>
                            </select>
                          </label>

                          <label v-else-if="column.key === 'category'" class="elements-table__filter-field">
                            <span class="elements-table__filter-label">Категория</span>
                            <select
                              :value="filterDraft.category"
                              class="pbi-select"
                              aria-label="Фильтр по категории"
                              title="Фильтр по категории"
                              @change="onSelectFilterChange('category', $event)"
                            >
                              <option value="">Все категории</option>
                              <option v-for="option in categoryFilterOptions" :key="option" :value="option">
                                {{ option }}
                              </option>
                            </select>
                          </label>

                          <label v-else-if="column.key === 'building'" class="elements-table__filter-field">
                            <span class="elements-table__filter-label">Корпус</span>
                            <select
                              :value="filterDraft.building"
                              class="pbi-select"
                              aria-label="Фильтр по корпусу"
                              title="Фильтр по корпусу"
                              @change="onSelectFilterChange('building', $event)"
                            >
                              <option value="">Все корпуса</option>
                              <option v-for="option in buildingFilterOptions" :key="option" :value="option">
                                {{ option }}
                              </option>
                            </select>
                          </label>

                          <label v-else-if="column.key === 'floor'" class="elements-table__filter-field">
                            <span class="elements-table__filter-label">Этаж</span>
                            <select
                              :value="filterDraft.floor"
                              class="pbi-select"
                              aria-label="Фильтр по этажу"
                              title="Фильтр по этажу"
                              @change="onSelectFilterChange('floor', $event)"
                            >
                              <option value="">Все этажи</option>
                              <option v-for="option in floorFilterOptions" :key="option" :value="option">
                                {{ option }}
                              </option>
                            </select>
                          </label>

                          <div v-else-if="column.key === 'bim'" class="elements-table__filter-field">
                            <span class="elements-table__filter-label">BIM</span>
                            <div class="elements-table__filter-range">
                              <input
                                v-model="filterDraft.bimMin"
                                type="number"
                                step="any"
                                class="pbi-input"
                                placeholder="от"
                                :disabled="appState.selection.row?.synthetic"
                                aria-label="BIM от"
                                @input="scheduleFilters"
                              />
                              <span class="muted">—</span>
                              <input
                                v-model="filterDraft.bimMax"
                                type="number"
                                step="any"
                                class="pbi-input"
                                placeholder="до"
                                :disabled="appState.selection.row?.synthetic"
                                aria-label="BIM до"
                                @input="scheduleFilters"
                              />
                            </div>
                            <span v-if="appState.selection.row?.synthetic" class="elements-table__filter-hint">
                              У строк матрицы вне статей нет BIM — фильтр недоступен
                            </span>
                          </div>

                          <div v-else-if="column.key === 'status'" class="elements-table__filter-field">
                            <span class="elements-table__filter-label">Статус заполнения</span>
                            <div
                              class="elements-table__filter-segments"
                              role="group"
                              aria-label="Фильтр по статусу заполнения"
                            >
                              <button
                                v-for="option in STATUS_FILTER_OPTIONS"
                                :key="option.value"
                                type="button"
                                class="elements-table__filter-segment"
                                :class="{ 'is-active': filterDraft.status === option.value }"
                                :aria-pressed="filterDraft.status === option.value"
                                @click="setStatusFilter(option.value)"
                              >
                                {{ option.label }}
                              </button>
                            </div>
                          </div>

                          <div class="elements-table__filter-actions">
                            <button
                              type="button"
                              class="pbi-btn pbi-btn--xs pbi-btn--ghost"
                              :disabled="!hasColumnFilter(column.key)"
                              @click="resetColumnFilter(column.key)"
                            >
                              Сбросить
                            </button>
                            <button type="button" class="pbi-btn pbi-btn--xs pbi-btn--primary" @click="closeFilter">
                              Готово
                            </button>
                          </div>
                        </div>
                      </div>
                    </th>
                    <th v-if="showStatus" class="elements-table__missing-head" title="Какие параметры не заполнены у элемента">
                      Не заполнено
                    </th>
                    <th
                      v-for="column in columns"
                      :key="column.key"
                      :class="{ 'is-filter-open': !column.readonly && openFilter === fieldFilterKey(column) }"
                    >
                      <div class="elements-table__th">
                        <button
                          v-if="!column.readonly"
                          type="button"
                          class="elements-table__sort"
                          :class="{ 'is-active': currentSort.key === column.key || currentSort.key === `field:${column.key}` }"
                          :title="sortTitle(descriptorForColumn(column))"
                          @click="toggleSort(descriptorForColumn(column))"
                        >
                          {{ column.label }}
                          <span v-if="column.unit" class="elements-table__unit">{{ column.unit }}</span>
                          <span class="elements-table__sort-ind">{{ sortIndicator(descriptorForColumn(column)) }}</span>
                        </button>
                        <template v-else>
                          {{ column.label }}
                          <span v-if="column.unit" class="elements-table__unit">{{ column.unit }}</span>
                        </template>
                        <template v-if="!column.readonly">
                          <button
                            type="button"
                            class="elements-table__filter-btn"
                            :class="{ 'is-active': hasColumnFilter(fieldFilterKey(column)) }"
                            :data-column="fieldFilterKey(column)"
                            :title="filterButtonLabel(fieldFilterKey(column), column.label)"
                            :aria-label="filterButtonLabel(fieldFilterKey(column), column.label)"
                            :aria-expanded="openFilter === fieldFilterKey(column)"
                            @click.stop="toggleFilter(fieldFilterKey(column))"
                          >
                            <Icon name="filter" :size="10" />
                          </button>
                          <div
                            v-if="openFilter === fieldFilterKey(column)"
                            class="elements-table__filter-popover elements-table__filter-popover--right"
                            role="dialog"
                            :aria-label="`Фильтр по «${column.label}»`"
                            @click.stop
                          >
                            <template v-if="isNumericColumn(column)">
                              <div class="elements-table__filter-field">
                                <span class="elements-table__filter-label">
                                  {{ column.label }}<template v-if="column.unit">, {{ column.unit }}</template>
                                </span>
                                <div class="elements-table__filter-range">
                                  <input
                                    v-model="rangeForColumn(column.key).min"
                                    type="number"
                                    step="any"
                                    class="pbi-input"
                                    placeholder="от"
                                    :aria-label="`${column.label} от`"
                                    @input="scheduleFilters"
                                  />
                                  <span class="muted">—</span>
                                  <input
                                    v-model="rangeForColumn(column.key).max"
                                    type="number"
                                    step="any"
                                    class="pbi-input"
                                    placeholder="до"
                                    :aria-label="`${column.label} до`"
                                    @input="scheduleFilters"
                                  />
                                </div>
                              </div>
                            </template>
                            <label v-else class="elements-table__filter-field">
                              <span class="elements-table__filter-label">{{ column.label }} содержит</span>
                              <input
                                v-model="filterDraft.fields[column.key]"
                                type="search"
                                class="pbi-input"
                                placeholder="Значение"
                                :aria-label="`Фильтр по полю «${column.label}»`"
                                @input="scheduleFilters"
                              />
                            </label>
                            <div class="elements-table__filter-actions">
                              <button
                                type="button"
                                class="pbi-btn pbi-btn--xs pbi-btn--ghost"
                                :disabled="!hasColumnFilter(fieldFilterKey(column))"
                                @click="resetColumnFilter(fieldFilterKey(column))"
                              >
                                Сбросить
                              </button>
                              <button type="button" class="pbi-btn pbi-btn--xs pbi-btn--primary" @click="closeFilter">
                                Готово
                              </button>
                            </div>
                          </div>
                        </template>
                      </div>
                    </th>
                  </tr>
                </thead>
                <tbody @contextmenu.prevent="openCellMenu">
                  <tr v-if="!items.length">
                    <td :colspan="colspan" class="elements-table__empty">
                      <template v-if="drawer.loading">
                        <span class="pbi-spinner pbi-spinner--sm" /> Загрузка…
                      </template>
                      <template v-else-if="hasFilters">
                        <Icon name="filter" :size="14" />
                        По фильтрам ничего не найдено.
                        <button type="button" class="pbi-btn pbi-btn--xs" @click="resetFilters">
                          Сбросить фильтры
                        </button>
                      </template>
                      <template v-else-if="hasSearch">
                        <Icon name="search" :size="14" />
                        По поиску «{{ searchText }}» ничего не найдено.
                        <button type="button" class="pbi-btn pbi-btn--xs" @click="resetSearch">
                          Сбросить поиск
                        </button>
                      </template>
                      <template v-else>
                        {{ appState.selection.row?.synthetic
                          ? 'По этой строке нет синхронизированных элементов.'
                          : 'По этой статье нет синхронизированных элементов.' }}
                      </template>
                    </td>
                  </tr>
                  <tr
                    v-for="item in items"
                    :key="rowKey(item) + '|' + (item.guid || '')"
                    :ref="(el) => setRowRef(rowKey(item), el)"
                    class="elements-table__row"
                    :class="{ 'is-highlighted': isHighlighted(item) }"
                    :title="item.revitId ? `Revit ID ${item.revitId} — выделить элемент в 3D` : `ElNum ${item.elNum} — выделить элемент в 3D`"
                    @click="focusElementInViewer(item)"
                  >
                    <td class="elements-table__num num" :data-copy="cellText(item.revitId)">{{ item.revitId || '—' }}</td>
                    <td class="elements-table__name" :data-copy="cellText(item.name)">{{ item.name }}</td>
                    <td
                      class="elements-table__model"
                      :data-copy="cellText(modelLabel(item))"
                      :title="item.modelVersionId"
                    >
                      {{ modelLabel(item) }}
                    </td>
                    <td class="muted" :data-copy="cellText(item.category)">{{ item.category || '—' }}</td>
                    <td class="muted" :data-copy="cellText(item.building)">{{ item.building || '—' }}</td>
                    <td class="muted" :data-copy="cellText(item.floor)">{{ item.floor || '—' }}</td>
                    <td
                      class="num"
                      :data-copy="item.measure === null || item.measure === undefined ? '' : fmtValue(item.measure)"
                    >
                      <span :class="{ 'elements-table__measure': item.measure !== null }">
                        {{ fmtValue(item.measure) }}
                      </span>
                      <span v-if="item.unit" class="elements-table__unit">{{ item.unit }}</span>
                    </td>
                    <td
                      v-if="showStatus"
                      class="elements-table__status"
                      :data-copy="item.fillStatus ? fillStatusLabel(item) : ''"
                    >
                      <span
                        v-if="item.fillStatus"
                        class="pbi-badge"
                        :class="fillStatusClass(item)"
                        :title="fillStatusHint(item)"
                      >
                        {{ fillStatusLabel(item) }}
                      </span>
                      <span v-else class="muted">—</span>
                    </td>
                    <td
                      v-if="showStatus"
                      class="elements-table__missing"
                      :class="{ 'is-empty': !missingCellText(item) }"
                      :data-copy="missingCellText(item)"
                      :title="missingCellTitle(item)"
                    >
                      {{ missingCellText(item) || '—' }}
                    </td>
                    <td
                      v-for="column in columns"
                      :key="column.key"
                      class="muted"
                      :data-copy="cellText(item.fields?.[column.key])"
                    >
                      {{ item.fields?.[column.key] ?? '—' }}
                    </td>
                  </tr>
                </tbody>
              </table>

              <div v-if="drawer.loading" class="elements-drawer__loading-overlay">
                <span class="pbi-spinner pbi-spinner--sm" /> Фильтрация…
              </div>
            </template>
          </div>

          <footer class="elements-drawer__footer">
            <span class="grow">
              Показано {{ fmtInt(items.length) }} из {{ fmtInt(total) }}
              <template v-if="isNarrowed">
                (отфильтровано из {{ fmtInt(totalAll) }})
              </template>
              <template v-if="activeFilterCount"> · фильтров: {{ activeFilterCount }}</template>
              · клик по элементу выделяет его в 3D
              · правый клик по ячейке — копировать значение
            </span>
            <button
              v-if="activeFilterCount"
              type="button"
              class="pbi-btn pbi-btn--sm"
              @click="resetFilters"
            >
              Сбросить фильтры
            </button>
            <button type="button" class="pbi-btn pbi-btn--sm" @click="onClose">Закрыть</button>
          </footer>
        </section>

        <div
          v-if="cellMenu"
          ref="cellMenuEl"
          class="elements-drawer__cell-menu"
          role="menu"
          :style="{ left: cellMenu.x + 'px', top: cellMenu.y + 'px' }"
          @contextmenu.prevent
        >
          <div class="elements-drawer__cell-menu-value" :title="cellMenu.value || 'пусто'">
            {{ cellMenu.value || 'пусто' }}
          </div>
          <button
            type="button"
            class="elements-drawer__cell-menu-item"
            role="menuitem"
            :disabled="!cellMenu.value"
            @click="copyCellValue"
          >
            <Icon name="copy" :size="11" />
            Копировать значение
          </button>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.elements-drawer {
  position: fixed;
  inset: 0;
  z-index: 100;
  display: flex;
  flex-direction: column;
  justify-content: flex-end;
  pointer-events: none;
}

.elements-drawer__panel {
  pointer-events: auto;
  position: relative;
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: min(46vh, 470px);
  background: var(--pbi-surface);
  border-top: 1px solid var(--pbi-border-strong);
  border-radius: 8px 8px 0 0;
  box-shadow: 0 -8px 28px rgba(0, 0, 0, 0.18);
  overflow: hidden;
}

/* Контекстное меню ячейки: fixed рядом с курсором, поверх панели. */
.elements-drawer__cell-menu {
  position: fixed;
  z-index: 101;
  min-width: 190px;
  max-width: 260px;
  padding: 4px;
  border: 1px solid var(--pbi-border-strong);
  border-radius: 4px;
  background: var(--pbi-surface);
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.22);
  font-size: var(--pbi-fs-small);
  pointer-events: auto;
}

.elements-drawer__cell-menu-value {
  margin-bottom: 3px;
  padding: 2px 6px 4px;
  border-bottom: 1px solid var(--pbi-border);
  color: var(--pbi-fg-3);
  font-size: var(--pbi-fs-label);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.elements-drawer__cell-menu-item {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  padding: 4px 6px;
  border: none;
  border-radius: 3px;
  background: transparent;
  color: var(--pbi-fg);
  font: inherit;
  font-size: var(--pbi-fs-small);
  text-align: left;
  cursor: pointer;
}

.elements-drawer__cell-menu-item:hover:not(:disabled) {
  background: var(--pbi-accent-soft);
  color: var(--pbi-accent-dark);
}

.elements-drawer__cell-menu-item:disabled {
  color: var(--pbi-fg-3);
  cursor: default;
}

.elements-drawer__header {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
  padding: 6px 10px;
  border-bottom: 1px solid var(--pbi-border);
  background: var(--pbi-surface-alt);
}

.elements-drawer__icon {
  color: var(--pbi-accent-dark);
}

.elements-drawer__title {
  font-family: var(--pbi-font-semibold);
  font-size: 13px;
  font-weight: 600;
}

.elements-drawer__label {
  max-width: 320px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.elements-drawer__search {
  width: 220px;
  height: 26px;
}

.elements-drawer__body {
  position: relative;
  flex: 1;
  min-height: 0;
  overflow: auto;
}

.elements-drawer__error {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 10px;
  border-bottom: 1px solid rgba(214, 69, 84, 0.4);
  background: rgba(214, 69, 84, 0.08);
  color: #8a2c38;
  font-size: var(--pbi-fs-small);
}

.elements-drawer__loading,
.elements-drawer__loading-overlay {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  color: var(--pbi-fg-2);
  font-size: var(--pbi-fs-body);
}

.elements-drawer__loading {
  padding: 36px;
}

.elements-drawer__loading-overlay {
  position: sticky;
  bottom: 8px;
  float: right;
  margin-right: 12px;
  padding: 2px 8px;
  border: 1px solid var(--pbi-border);
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.94);
  font-size: var(--pbi-fs-label);
}

.elements-table {
  width: 100%;
  min-width: 1120px;
  border-collapse: separate;
  border-spacing: 0;
  font-size: var(--pbi-fs-body);
}

.elements-table th {
  position: sticky;
  top: 0;
  z-index: 3;
  padding: 6px 8px;
  background: var(--pbi-surface);
  border-bottom: 1px solid var(--pbi-border);
  font-family: var(--pbi-font-semibold);
  font-size: var(--pbi-fs-header);
  font-weight: 600;
  text-align: left;
  white-space: nowrap;
}

.elements-table__head th {
  height: 28px;
}

.elements-table__head th.is-filter-open {
  z-index: 20;
}

.elements-table__th {
  position: relative;
  display: flex;
  align-items: center;
  gap: 2px;
  min-width: 0;
  height: 100%;
}

.elements-table__th .elements-table__sort {
  flex: 0 1 auto;
  min-width: 0;
}

.elements-table__sort {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  max-width: 100%;
  padding: 0;
  border: none;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  border-radius: 2px;
}

.elements-table__sort:hover {
  color: var(--pbi-accent-dark);
  text-decoration: underline;
  text-underline-offset: 2px;
}

.elements-table__sort.is-active {
  color: var(--pbi-accent-dark);
}

.elements-table__sort-ind {
  width: 10px;
  font-size: 10px;
  color: var(--pbi-fg-3);
  text-align: center;
  flex: none;
}

.elements-table__sort.is-active .elements-table__sort-ind {
  color: var(--pbi-accent);
  font-weight: 700;
}

.elements-drawer__sort-badge {
  white-space: nowrap;
}

/* Кнопка-воронка возле заголовка столбца и её popover. */
.elements-table__filter-btn {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  padding: 0;
  border: 0;
  border-radius: 2px;
  background: transparent;
  color: var(--pbi-fg-3);
  cursor: pointer;
}

.elements-table__filter-btn:hover,
.elements-table__filter-btn:focus-visible {
  background: var(--pbi-accent-soft);
  color: var(--pbi-accent-dark);
}

.elements-table__filter-btn:focus-visible {
  outline: 2px solid var(--pbi-accent);
  outline-offset: -2px;
}

.elements-table__filter-btn.is-active {
  color: var(--pbi-accent);
  background: var(--pbi-accent-soft);
}

.elements-table__filter-popover {
  position: absolute;
  top: 22px;
  left: 0;
  z-index: 30;
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: 250px;
  padding: 10px;
  border: 1px solid var(--pbi-border);
  border-radius: var(--pbi-radius);
  background: var(--pbi-surface);
  box-shadow: var(--pbi-shadow-pop);
  color: var(--pbi-fg);
  font-family: var(--pbi-font);
  font-size: var(--pbi-fs-body);
  font-weight: 400;
  text-align: left;
  white-space: normal;
  cursor: default;
}

.elements-table__filter-popover--right {
  left: auto;
  right: 0;
}

.elements-table__filter-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.elements-table__filter-label {
  color: var(--pbi-fg-2);
  font-size: var(--pbi-fs-label);
}

.elements-table__filter-hint {
  color: var(--pbi-fg-3);
  font-size: var(--pbi-fs-label);
  line-height: 1.25;
}

.elements-table__filter-popover .pbi-input,
.elements-table__filter-popover .pbi-select {
  width: 100%;
  height: 26px;
  font-size: var(--pbi-fs-small);
}

.elements-table__filter-range {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.elements-table__filter-range .pbi-input {
  flex: 1 1 0;
  min-width: 0;
}

.elements-table__filter-segments {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.elements-table__filter-segment {
  height: 24px;
  padding: 0 8px;
  border: 1px solid var(--pbi-border);
  border-radius: 12px;
  background: var(--pbi-surface);
  color: var(--pbi-fg-2);
  font-family: var(--pbi-font);
  font-size: var(--pbi-fs-small);
  cursor: pointer;
}

.elements-table__filter-segment:hover {
  border-color: var(--pbi-accent);
  color: var(--pbi-accent-dark);
}

.elements-table__filter-segment.is-active {
  border-color: var(--pbi-accent);
  background: var(--pbi-accent-soft);
  color: var(--pbi-accent-dark);
  font-family: var(--pbi-font-semibold);
}

.elements-table__filter-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
  padding-top: 6px;
  border-top: 1px solid var(--pbi-border);
}

.elements-table td {
  height: 24px;
  padding: 2px 8px;
  border-bottom: 1px solid var(--pbi-grid);
  white-space: nowrap;
}

.elements-table__empty {
  padding: 22px 10px !important;
  text-align: center;
  color: var(--pbi-fg-2);
  white-space: normal !important;
}

.elements-table__empty .pbi-btn {
  margin-left: 8px;
}

.elements-table__row {
  cursor: pointer;
}

.elements-table__row:hover td {
  background: var(--pbi-bg);
}

.elements-table__row.is-highlighted td {
  background: var(--pbi-accent-soft);
}

.elements-table__row.is-highlighted td:first-child {
  box-shadow: inset 3px 0 0 var(--pbi-accent);
}

.elements-table__num {
  width: 80px;
  color: var(--pbi-fg-2);
  font-size: var(--pbi-fs-small);
}

.elements-table__name {
  max-width: 320px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.elements-table__model {
  color: var(--pbi-accent-dark);
  font-size: var(--pbi-fs-small);
  font-family: var(--pbi-font-semibold);
  white-space: nowrap;
}

.elements-table__unit {
  margin-left: 3px;
  font-size: var(--pbi-fs-label);
  color: var(--pbi-fg-3);
}

.elements-table__measure {
  font-family: var(--pbi-font-semibold);
}

/* Статус заполнения: зелёный «Заполнен», жёлтый «Частично заполнен». */
.elements-table__status {
  width: 132px;
}

.elements-table__status .pbi-badge {
  height: 18px;
  padding: 0 6px;
  font-size: 10px;
}

/* Какие параметры не заполнены: только чтение, без фильтра и сортировки. */
.elements-table__missing-head {
  min-width: 150px;
}

.elements-table__missing {
  min-width: 150px;
  max-width: 280px;
  color: #7a6500;
  white-space: normal !important;
  overflow-wrap: anywhere;
}

.elements-table__missing.is-empty {
  color: var(--pbi-fg-3);
}

.elements-drawer__footer {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
  padding: 4px 10px;
  border-top: 1px solid var(--pbi-border);
  background: var(--pbi-surface-alt);
  font-size: var(--pbi-fs-small);
  color: var(--pbi-fg-2);
}

.drawer-enter-active,
.drawer-leave-active {
  transition: opacity 0.15s ease;
}

.drawer-enter-active .elements-drawer__panel,
.drawer-leave-active .elements-drawer__panel {
  transition: transform 0.18s ease;
}

.drawer-enter-from,
.drawer-leave-to {
  opacity: 0;
}

.drawer-enter-from .elements-drawer__panel,
.drawer-leave-to .elements-drawer__panel {
  transform: translateY(24px);
}
</style>
