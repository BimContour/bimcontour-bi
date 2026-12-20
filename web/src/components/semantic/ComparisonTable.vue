<script setup>
/**
 * Таблица «Сверка помещений» листа «Сопоставление помещений»: построчное
 * сравнение экспликации продукта и помещений BIM. Поиск, фильтры в заголовках
 * всех столбцов (включая мультивыбор «Результат проверки»), сортировка по
 * клику заголовка, цветовая подсветка отклонений площади (> 8% — красный,
 * в пределах 8% — зелёный), итоги по видимым строкам. Столбцы продукта и BIM
 * окрашены в свои цвета.
 */
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'

import { fmtCount, fmtInt, fmtNumber } from '@/utils/format'
import EmptyState from '@/components/common/EmptyState.vue'
import Icon from '@/components/common/Icon.vue'

const props = defineProps({
  title: { type: String, default: 'Сверка помещений' },
  columns: { type: Array, default: () => [] },
  rows: { type: Array, default: () => [] },
  /** Всего строк до фильтров (для подписи «из N»). */
  totalCount: { type: Number, default: null },
  loading: { type: Boolean, default: false },
  error: { type: String, default: '' },
  selectedKey: { type: String, default: '' },
  emptyTitle: { type: String, default: 'Нет данных для сопоставления' },
  emptyText: { type: String, default: '' },
})

const emit = defineEmits(['select', 'retry'])

const FALLBACK_COLUMNS = [
  { key: 'buildingProduct', label: 'Корпус продукта', kind: 'text' },
  { key: 'floorProduct', label: 'Этаж продукта', kind: 'text' },
  { key: 'numberProduct', label: 'Номер продукта', kind: 'text' },
  { key: 'nameProduct', label: 'Имя продукта', kind: 'text' },
  { key: 'numberBim', label: 'Номер BIM', kind: 'text' },
  { key: 'floorBim', label: 'Этаж BIM', kind: 'text' },
  { key: 'nameBim', label: 'Имя BIM', kind: 'text' },
  { key: 'areaProduct', label: 'Площадь продукта', kind: 'num' },
  { key: 'areaBim', label: 'Площадь BIM', kind: 'num' },
  { key: 'deltaArea', label: 'Дельта, м2', kind: 'num' },
  { key: 'deltaPercent', label: 'Дельта, %', kind: 'percent' },
  { key: 'result', label: 'Результат проверки', kind: 'text' },
]

const COLUMN_WIDTHS = {
  buildingProduct: 112,
  floorProduct: 96,
  numberProduct: 112,
  nameProduct: 160,
  numberBim: 96,
  floorBim: 92,
  nameBim: 160,
  areaProduct: 118,
  areaBim: 100,
  deltaArea: 96,
  deltaPercent: 92,
  result: 190,
}

const PRODUCT_COLUMNS = new Set(['buildingProduct', 'floorProduct', 'numberProduct', 'nameProduct', 'areaProduct'])
const BIM_COLUMNS = new Set(['numberBim', 'floorBim', 'nameBim', 'areaBim'])

const SORT_COLUMNS = {
  buildingProduct: { title: 'Корпус продукта', type: 'text', value: (row) => row.buildingProduct },
  floorProduct: { title: 'Этаж продукта', type: 'number', value: (row) => row.floorProduct },
  numberProduct: { title: 'Номер продукта', type: 'text', value: (row) => row.numberProduct },
  nameProduct: { title: 'Имя продукта', type: 'text', value: (row) => row.nameProduct },
  numberBim: { title: 'Номер BIM', type: 'text', value: (row) => row.numberBim },
  floorBim: { title: 'Этаж BIM', type: 'number', value: (row) => row.floorBim },
  nameBim: { title: 'Имя BIM', type: 'text', value: (row) => row.nameBim },
  areaProduct: { title: 'Площадь продукта', type: 'number', value: (row) => row.areaProduct },
  areaBim: { title: 'Площадь BIM', type: 'number', value: (row) => row.areaBim },
  deltaArea: { title: 'Дельта, м2', type: 'number', value: (row) => row.deltaArea },
  deltaPercent: { title: 'Дельта, %', type: 'number', value: (row) => row.deltaPercent },
  result: { title: 'Результат проверки', type: 'text', value: (row) => row.result },
}

const RESULT_ORDER = [
  'Отклонение в пределах 8%',
  'Отклонение более 8%',
  'Нет данных для сравнения',
  '1 к 1',
  '1 продукт -> несколько BIM',
  'Несколько продуктов -> 1 BIM',
  'Многие ко многим',
  'Только продукт',
  'Только BIM',
]

const RANGE_COLUMNS = {
  areaProduct: {
    from: 'areaProductFrom',
    to: 'areaProductTo',
    title: 'Площадь продукта',
    value: (row) => (row.areaProduct === null || row.areaProduct === undefined ? null : Number(row.areaProduct)),
  },
  areaBim: {
    from: 'areaBimFrom',
    to: 'areaBimTo',
    title: 'Площадь BIM',
    value: (row) => (row.areaBim === null || row.areaBim === undefined ? null : Number(row.areaBim)),
  },
  deltaArea: {
    from: 'deltaAreaFrom',
    to: 'deltaAreaTo',
    title: 'Дельта, м2',
    value: (row) => (row.deltaArea === null || row.deltaArea === undefined ? null : Number(row.deltaArea)),
  },
  deltaPercent: {
    from: 'deltaPercentFrom',
    to: 'deltaPercentTo',
    title: 'Дельта, %',
    value: (row) => (
      row.deltaPercent === null || row.deltaPercent === undefined ? null : Number(row.deltaPercent) * 100
    ),
  },
}

const FILTER_COLUMNS = [
  'buildingProduct', 'floorProduct', 'numberProduct', 'nameProduct',
  'numberBim', 'floorBim', 'nameBim', 'areaProduct', 'areaBim',
  'deltaArea', 'deltaPercent', 'result',
]

const search = ref('')
const scrollEl = ref(null)
const sortKey = ref('deltaArea')
const sortDir = ref('asc')
const openFilter = ref('')

const filters = reactive({
  buildingProduct: '',
  floorProduct: '',
  numberProduct: '',
  nameProduct: '',
  numberBim: '',
  floorBim: '',
  nameBim: '',
  areaProductFrom: '',
  areaProductTo: '',
  areaBimFrom: '',
  areaBimTo: '',
  deltaAreaFrom: '',
  deltaAreaTo: '',
  deltaPercentFrom: '',
  deltaPercentTo: '',
  results: [],
})

const columnList = computed(() =>
  (Array.isArray(props.columns) && props.columns.length ? props.columns : FALLBACK_COLUMNS)
    .filter((column) => column && column.key),
)

const normalizeText = (value) => String(value ?? '').trim().toLowerCase()
const needle = computed(() => normalizeText(search.value))
const searching = computed(() => needle.value.length > 0)

function floorText(value) {
  if (value === null || value === undefined) return '—'
  let text = String(value).trim()
  if (!text) return '—'
  if (/^-?\d+\.0+$/.test(text)) text = text.replace(/\.0+$/, '')
  return text
}

function fmtPercent(value) {
  if (value === null || value === undefined || value === '') return '—'
  const num = Number(value)
  if (!Number.isFinite(num)) return '—'
  return `${fmtNumber(num * 100, 2)} %`
}

function cellText(row, key) {
  if (!row) return '—'
  if (key === 'floorProduct' || key === 'floorBim') return floorText(row[key])
  if (key === 'areaProduct' || key === 'areaBim' || key === 'deltaArea') return fmtNumber(row[key], 2)
  if (key === 'deltaPercent') return fmtPercent(row.deltaPercent)
  const value = row[key]
  if (value === null || value === undefined || value === '') return '—'
  return String(value)
}

function cellTitle(row, key) {
  const text = cellText(row, key)
  return text === '—' ? undefined : text
}

function isOver(row) {
  if (!row || row.deltaPercent === null || row.deltaPercent === undefined) return false
  const percent = Number(row.deltaPercent)
  return Number.isFinite(percent) && Math.abs(percent) > 0.08
}

function isComparable(row) {
  return row?.status === '1 к 1' && row.deltaPercent !== null && row.deltaPercent !== undefined
}

function columnClass(key) {
  if (PRODUCT_COLUMNS.has(key)) return 'col-product'
  if (BIM_COLUMNS.has(key)) return 'col-bim'
  return ''
}

function cellClass(row, key) {
  const classes = []
  const group = columnClass(key)
  if (group) classes.push(group)
  if (key === 'areaProduct' || key === 'areaBim' || key === 'deltaArea' || key === 'deltaPercent') {
    classes.push('comparison-row__num')
  }
  if (key === 'deltaArea' || key === 'deltaPercent' || key === 'result') {
    if (isComparable(row) && isOver(row)) classes.push('is-over')
    else if (key !== 'result' && isComparable(row)) classes.push('is-ok')
    if (key === 'result' && row?.result === 'Отклонение более 8%') classes.push('is-over')
    else if (key === 'result' && row?.result === 'Отклонение в пределах 8%') classes.push('is-ok')
    else if (key === 'result') classes.push('is-muted')
  }
  return classes
}

function matches(row) {
  if (!needle.value) return true
  const values = [
    row.buildingProduct, row.buildingBim, row.floorProduct, row.floorBim,
    row.numberProduct, row.numberBim, row.nameProduct, row.nameBim,
    row.purposeProduct, row.purposeBim, row.result, row.status, row.key,
    row.areaProduct, row.areaBim, row.deltaArea, row.deltaPercent,
  ]
  return values.some((value) => normalizeText(value).includes(needle.value))
}

function numberBound(raw) {
  const text = String(raw ?? '').trim().replace(',', '.')
  if (!text) return null
  const num = Number(text)
  return Number.isFinite(num) ? num : null
}

function uniqueTextOptions(key) {
  const seen = new Set()
  for (const row of props.rows || []) {
    const value = String(row?.[key] ?? '').trim()
    if (value) seen.add(value)
  }
  return [...seen].sort((a, b) => a.localeCompare(b, 'ru', { numeric: true }))
}

function uniqueFloorOptions(key) {
  const seen = new Set()
  for (const row of props.rows || []) {
    const value = floorText(row?.[key])
    if (value && value !== '—') seen.add(value)
  }
  return [...seen].sort((a, b) => {
    const na = Number(a)
    const nb = Number(b)
    if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb
    return a.localeCompare(b, 'ru', { numeric: true })
  })
}

const buildingProductOptions = computed(() => uniqueTextOptions('buildingProduct'))
const floorProductOptions = computed(() => uniqueFloorOptions('floorProduct'))
const floorBimOptions = computed(() => uniqueFloorOptions('floorBim'))

const resultOptions = computed(() => {
  const counts = new Map()
  for (const row of props.rows || []) {
    const value = String(row?.result ?? '').trim()
    if (!value) continue
    counts.set(value, (counts.get(value) || 0) + 1)
  }
  const order = new Map(RESULT_ORDER.map((value, index) => [value, index]))
  return [...counts.entries()]
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) => {
      const ia = order.has(a.value) ? order.get(a.value) : 1000
      const ib = order.has(b.value) ? order.get(b.value) : 1000
      if (ia !== ib) return ia - ib
      return a.value.localeCompare(b.value, 'ru')
    })
})

function matchesRange(row, key) {
  const meta = RANGE_COLUMNS[key]
  if (!meta) return true
  const from = numberBound(filters[meta.from])
  const to = numberBound(filters[meta.to])
  if (from === null && to === null) return true
  const value = meta.value(row)
  if (value === null || !Number.isFinite(value)) return false
  if (from !== null && value < from) return false
  if (to !== null && value > to) return false
  return true
}

function matchesFilters(row) {
  if (filters.buildingProduct
    && normalizeText(row.buildingProduct) !== normalizeText(filters.buildingProduct)) return false
  if (filters.floorProduct && floorText(row.floorProduct) !== filters.floorProduct) return false
  if (filters.floorBim && floorText(row.floorBim) !== filters.floorBim) return false
  if (normalizeText(filters.numberProduct)
    && !normalizeText(row.numberProduct).includes(normalizeText(filters.numberProduct))) return false
  if (normalizeText(filters.nameProduct)
    && !normalizeText(row.nameProduct).includes(normalizeText(filters.nameProduct))) return false
  if (normalizeText(filters.numberBim)
    && !normalizeText(row.numberBim).includes(normalizeText(filters.numberBim))) return false
  if (normalizeText(filters.nameBim)
    && !normalizeText(row.nameBim).includes(normalizeText(filters.nameBim))) return false
  if (filters.results.length && !filters.results.includes(row.result)) return false
  for (const key of Object.keys(RANGE_COLUMNS)) {
    if (!matchesRange(row, key)) return false
  }
  return true
}

function hasColumnFilter(key) {
  if (key === 'result') return filters.results.length > 0
  if (RANGE_COLUMNS[key]) {
    const meta = RANGE_COLUMNS[key]
    return numberBound(filters[meta.from]) !== null || numberBound(filters[meta.to]) !== null
  }
  if (key === 'buildingProduct' || key === 'floorProduct' || key === 'floorBim') {
    return Boolean(trims(key))
  }
  if (key === 'numberProduct' || key === 'nameProduct' || key === 'numberBim' || key === 'nameBim') {
    return Boolean(normalizeText(filters[key]))
  }
  return false
}

function trims(key) {
  return String(filters[key] ?? '').trim()
}

const activeFilterCount = computed(() =>
  FILTER_COLUMNS.reduce((count, key) => count + (hasColumnFilter(key) ? 1 : 0), 0),
)
const filtersActive = computed(() => activeFilterCount.value > 0)

function compareRows(a, b) {
  const meta = SORT_COLUMNS[sortKey.value]
  if (!meta) return 0
  const dir = sortDir.value === 'desc' ? -1 : 1
  const rawA = meta.value(a)
  const rawB = meta.value(b)
  const emptyA = rawA === null || rawA === undefined || String(rawA).trim() === ''
  const emptyB = rawB === null || rawB === undefined || String(rawB).trim() === ''
  if (emptyA || emptyB) {
    if (emptyA && emptyB) return 0
    return emptyA ? 1 : -1
  }
  if (meta.type === 'number') {
    const numA = Number(rawA)
    const numB = Number(rawB)
    if (Number.isFinite(numA) && Number.isFinite(numB) && numA !== numB) return (numA - numB) * dir
    if (Number.isFinite(numA) && Number.isFinite(numB)) return 0
  }
  return String(rawA).localeCompare(String(rawB), 'ru', { numeric: true }) * dir
}

const visibleRows = computed(() => {
  const source = (Array.isArray(props.rows) ? props.rows : [])
    .filter((row) => matches(row) && matchesFilters(row))
  if (!sortKey.value || !SORT_COLUMNS[sortKey.value]) return source
  const order = new Map((props.rows || []).map((row, index) => [row, index]))
  return [...source].sort(
    (a, b) => compareRows(a, b) || (order.get(a) ?? 0) - (order.get(b) ?? 0),
  )
})

const sourceTotal = computed(() => {
  const total = Number(props.totalCount)
  if (Number.isFinite(total) && total >= 0) return total
  return (props.rows || []).length
})

const tableFiltered = computed(() => searching.value || filtersActive.value)
const filtered = computed(() => tableFiltered.value || visibleRows.value.length < sourceTotal.value)
const badgeText = computed(() => {
  if (!sourceTotal.value && !visibleRows.value.length) return ''
  if (filtered.value) return `${fmtInt(visibleRows.value.length)} из ${fmtInt(sourceTotal.value)}`
  return fmtCount(visibleRows.value.length, 'строка', 'строки', 'строк')
})

function sumNullable(key) {
  let total = 0
  let has = false
  for (const row of visibleRows.value) {
    const value = row?.[key]
    if (typeof value === 'number' && Number.isFinite(value)) {
      total += value
      has = true
    }
  }
  return has ? total : null
}

const totalProduct = computed(() => sumNullable('areaProduct'))
const totalBim = computed(() => sumNullable('areaBim'))
const totalDelta = computed(() => sumNullable('deltaArea'))
const overCount = computed(() => visibleRows.value.filter(isOver).length)

function toggleSort(key) {
  if (!SORT_COLUMNS[key]) return
  if (sortKey.value !== key) {
    sortKey.value = key
    sortDir.value = 'asc'
  } else if (sortDir.value === 'asc') {
    sortDir.value = 'desc'
  } else {
    sortKey.value = ''
    sortDir.value = ''
  }
}

function sortIndicator(key) {
  if (sortKey.value !== key) return '↕'
  return sortDir.value === 'asc' ? '↑' : '↓'
}

function sortTitle(key) {
  const meta = SORT_COLUMNS[key]
  if (!meta) return ''
  if (sortKey.value !== key) return `Сортировать по «${meta.title}» (по возрастанию)`
  if (sortDir.value === 'asc') return `Сортировать по «${meta.title}» (по убыванию)`
  return `Убрать сортировку по «${meta.title}»`
}

function ariaSort(key) {
  if (sortKey.value !== key) return 'none'
  return sortDir.value === 'asc' ? 'ascending' : 'descending'
}

function onSearchInput(event) {
  search.value = event.target.value
}

function resetSearch() {
  search.value = ''
}

function toggleFilter(key) {
  openFilter.value = openFilter.value === key ? '' : key
}

function closeFilter() {
  openFilter.value = ''
}

function filterButtonLabel(key) {
  const meta = SORT_COLUMNS[key]
  const title = meta?.title || key
  return hasColumnFilter(key) ? `Фильтр по «${title}» (активен)` : `Фильтр по «${title}»`
}

function resetColumnFilter(key) {
  if (key === 'result') {
    filters.results = []
    return
  }
  if (RANGE_COLUMNS[key]) {
    const meta = RANGE_COLUMNS[key]
    filters[meta.from] = ''
    filters[meta.to] = ''
    return
  }
  if (Object.prototype.hasOwnProperty.call(filters, key)) filters[key] = ''
}

function resetFilters() {
  for (const key of FILTER_COLUMNS) resetColumnFilter(key)
}

function resetAll() {
  resetSearch()
  resetFilters()
  closeFilter()
}

function onEmptyAction() {
  if (tableFiltered.value) resetAll()
}

function onSelectFilter(key, event) {
  filters[key] = String(event.target.value || '')
}

function toggleResultFilter(value) {
  if (filters.results.includes(value)) {
    filters.results = filters.results.filter((item) => item !== value)
  } else {
    filters.results = [...filters.results, value]
  }
}

function isSelected(row) {
  return Boolean(props.selectedKey) && row?.key === props.selectedKey
}

function onRowClick(row) {
  emit('select', row)
}

function cssEscape(value) {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(value)
  return String(value).replace(/["\\]/g, '\\$&')
}

function isPopoverRight(key) {
  return ['areaProduct', 'areaBim', 'deltaArea', 'deltaPercent', 'result'].includes(key)
}

const showEmpty = computed(() => !props.loading && !props.error && !visibleRows.value.length)

const emptyTitle = computed(() => (tableFiltered.value ? 'Ничего не найдено' : props.emptyTitle))
const emptyText = computed(() => {
  if (!tableFiltered.value) return props.emptyText
  const query = search.value.trim()
  if (query) {
    return `По запросу «${query}» и выбранным фильтрам строк сверки нет. Измените условия или сбросьте их.`
  }
  return 'По выбранным фильтрам строк сверки нет. Измените условия или сбросьте фильтры.'
})

function onDocumentPointerDown(event) {
  if (!openFilter.value) return
  const target = event.target
  if (target instanceof Element
    && (target.closest('.comparison-table__filter-popover')
      || target.closest('.comparison-table__filter-btn'))) return
  closeFilter()
}

function onDocumentKeydown(event) {
  if (event.key === 'Escape') closeFilter()
}

onMounted(() => {
  document.addEventListener('pointerdown', onDocumentPointerDown, true)
  document.addEventListener('keydown', onDocumentKeydown)
})

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onDocumentPointerDown, true)
  document.removeEventListener('keydown', onDocumentKeydown)
})

watch(
  () => props.selectedKey,
  async (key) => {
    if (!key) return
    await nextTick()
    const element = scrollEl.value?.querySelector(`tr[data-compare-key="${cssEscape(key)}"]`)
    element?.scrollIntoView({ block: 'center' })
  },
)

watch(
  () => props.rows,
  (rows) => {
    if (!rows?.length && (searching.value || filtersActive.value)) resetAll()
  },
)

defineExpose({ resetSearch, resetFilters, resetAll })
</script>

<template>
  <section class="pbi-card comparison-table">
    <header class="pbi-card__header comparison-table__header">
      <span class="pbi-card__title">{{ title }}</span>
      <span v-if="badgeText" class="pbi-badge pbi-badge--muted">{{ badgeText }}</span>
      <span class="comparison-table__legend" aria-hidden="true">
        <span class="comparison-table__legend-item">
          <span class="comparison-table__legend-dot comparison-table__legend-dot--product" />
          Продукт
        </span>
        <span class="comparison-table__legend-item">
          <span class="comparison-table__legend-dot comparison-table__legend-dot--bim" />
          BIM
        </span>
      </span>
      <span class="pbi-card__spacer" />
      <input
        class="pbi-input pbi-input--search comparison-table__search"
        placeholder="Поиск по номеру, имени, результату"
        :value="search"
        aria-label="Поиск по сверке помещений"
        @input="onSearchInput"
      />
      <button
        v-if="searching || filtersActive"
        type="button"
        class="pbi-btn pbi-btn--sm comparison-table__reset"
        title="Сбросить поиск и фильтры"
        @click="resetAll"
      >
        <Icon name="close" :size="11" />
        Сбросить
      </button>
    </header>

    <div v-if="error" class="comparison-table__error" role="alert">
      <Icon name="warning" :size="16" />
      <span class="grow">Не удалось загрузить сверку: {{ error }}</span>
      <button type="button" class="pbi-btn pbi-btn--sm" @click="emit('retry')">Повторить</button>
    </div>

    <div v-else-if="showEmpty" class="comparison-table__empty">
      <EmptyState
        icon="building"
        :title="emptyTitle"
        :text="emptyText"
        :action-label="tableFiltered ? 'Сбросить поиск и фильтры' : ''"
        @action="onEmptyAction"
      />
    </div>

    <div v-else ref="scrollEl" class="comparison-table__scroll">
      <table class="comparison-table__table">
        <colgroup>
          <col
            v-for="column in columnList"
            :key="column.key"
            :style="{ width: `${COLUMN_WIDTHS[column.key] || 110}px` }"
          />
        </colgroup>
        <thead>
          <tr>
            <th
              v-for="column in columnList"
              :key="column.key"
              scope="col"
              :class="columnClass(column.key)"
              :aria-sort="ariaSort(column.key)"
              :title="column.label"
            >
              <div class="comparison-table__th">
                <button
                  type="button"
                  class="comparison-table__sort"
                  :class="{ 'is-active': sortKey === column.key }"
                  :title="sortTitle(column.key)"
                  @click="toggleSort(column.key)"
                >
                  {{ column.label }}
                  <span class="comparison-table__sort-ind" aria-hidden="true">{{ sortIndicator(column.key) }}</span>
                </button>
                <button
                  type="button"
                  class="comparison-table__filter-btn"
                  :class="{ 'is-active': hasColumnFilter(column.key) }"
                  :data-column="column.key"
                  :aria-label="filterButtonLabel(column.key)"
                  :title="filterButtonLabel(column.key)"
                  :aria-expanded="openFilter === column.key"
                  @click.stop="toggleFilter(column.key)"
                >
                  <Icon name="filter" :size="10" />
                </button>

                <div
                  v-if="openFilter === column.key"
                  class="comparison-table__filter-popover"
                  :class="{ 'comparison-table__filter-popover--right': isPopoverRight(column.key) }"
                  role="dialog"
                  :aria-label="`Фильтр по «${column.label}»`"
                  @click.stop
                >
                  <template v-if="column.key === 'buildingProduct'">
                    <label class="comparison-table__filter-field">
                      <span class="comparison-table__filter-label">Корпус продукта</span>
                      <select
                        class="pbi-select"
                        :value="filters.buildingProduct"
                        aria-label="Фильтр по корпусу продукта"
                        @change="onSelectFilter('buildingProduct', $event)"
                      >
                        <option value="">Все корпуса</option>
                        <option v-for="option in buildingProductOptions" :key="option" :value="option">{{ option }}</option>
                      </select>
                    </label>
                  </template>
                  <template v-else-if="column.key === 'floorProduct'">
                    <label class="comparison-table__filter-field">
                      <span class="comparison-table__filter-label">Этаж продукта</span>
                      <select
                        class="pbi-select"
                        :value="filters.floorProduct"
                        aria-label="Фильтр по этажу продукта"
                        @change="onSelectFilter('floorProduct', $event)"
                      >
                        <option value="">Все этажи</option>
                        <option v-for="option in floorProductOptions" :key="option" :value="option">{{ option }}</option>
                      </select>
                    </label>
                  </template>
                  <template v-else-if="column.key === 'numberProduct'">
                    <label class="comparison-table__filter-field">
                      <span class="comparison-table__filter-label">Номер продукта содержит</span>
                      <input
                        v-model="filters.numberProduct"
                        type="search"
                        class="pbi-input"
                        placeholder="Например, 17.6"
                        aria-label="Фильтр по номеру продукта"
                      />
                    </label>
                  </template>
                  <template v-else-if="column.key === 'nameProduct'">
                    <label class="comparison-table__filter-field">
                      <span class="comparison-table__filter-label">Имя продукта содержит</span>
                      <input
                        v-model="filters.nameProduct"
                        type="search"
                        class="pbi-input"
                        placeholder="Например, Офисное"
                        aria-label="Фильтр по имени продукта"
                      />
                    </label>
                  </template>
                  <template v-else-if="column.key === 'numberBim'">
                    <label class="comparison-table__filter-field">
                      <span class="comparison-table__filter-label">Номер BIM содержит</span>
                      <input
                        v-model="filters.numberBim"
                        type="search"
                        class="pbi-input"
                        placeholder="Например, 17.6"
                        aria-label="Фильтр по номеру BIM"
                      />
                    </label>
                  </template>
                  <template v-else-if="column.key === 'floorBim'">
                    <label class="comparison-table__filter-field">
                      <span class="comparison-table__filter-label">Этаж BIM</span>
                      <select
                        class="pbi-select"
                        :value="filters.floorBim"
                        aria-label="Фильтр по этажу BIM"
                        @change="onSelectFilter('floorBim', $event)"
                      >
                        <option value="">Все этажи</option>
                        <option v-for="option in floorBimOptions" :key="option" :value="option">{{ option }}</option>
                      </select>
                    </label>
                  </template>
                  <template v-else-if="column.key === 'nameBim'">
                    <label class="comparison-table__filter-field">
                      <span class="comparison-table__filter-label">Имя BIM содержит</span>
                      <input
                        v-model="filters.nameBim"
                        type="search"
                        class="pbi-input"
                        placeholder="Например, Офисное"
                        aria-label="Фильтр по имени BIM"
                      />
                    </label>
                  </template>
                  <template v-else-if="column.key === 'areaProduct'">
                    <div class="comparison-table__filter-field">
                      <span class="comparison-table__filter-label">Площадь продукта</span>
                      <div class="comparison-table__filter-range">
                        <input
                          v-model="filters.areaProductFrom"
                          type="number"
                          step="0.01"
                          class="pbi-input"
                          placeholder="от"
                          aria-label="Площадь продукта от"
                        />
                        <span class="muted">—</span>
                        <input
                          v-model="filters.areaProductTo"
                          type="number"
                          step="0.01"
                          class="pbi-input"
                          placeholder="до"
                          aria-label="Площадь продукта до"
                        />
                      </div>
                    </div>
                  </template>
                  <template v-else-if="column.key === 'areaBim'">
                    <div class="comparison-table__filter-field">
                      <span class="comparison-table__filter-label">Площадь BIM</span>
                      <div class="comparison-table__filter-range">
                        <input
                          v-model="filters.areaBimFrom"
                          type="number"
                          step="0.01"
                          class="pbi-input"
                          placeholder="от"
                          aria-label="Площадь BIM от"
                        />
                        <span class="muted">—</span>
                        <input
                          v-model="filters.areaBimTo"
                          type="number"
                          step="0.01"
                          class="pbi-input"
                          placeholder="до"
                          aria-label="Площадь BIM до"
                        />
                      </div>
                    </div>
                  </template>
                  <template v-else-if="column.key === 'deltaArea'">
                    <div class="comparison-table__filter-field">
                      <span class="comparison-table__filter-label">Дельта, м2</span>
                      <div class="comparison-table__filter-range">
                        <input
                          v-model="filters.deltaAreaFrom"
                          type="number"
                          step="0.01"
                          class="pbi-input"
                          placeholder="от"
                          aria-label="Дельта, м2 от"
                        />
                        <span class="muted">—</span>
                        <input
                          v-model="filters.deltaAreaTo"
                          type="number"
                          step="0.01"
                          class="pbi-input"
                          placeholder="до"
                          aria-label="Дельта, м2 до"
                        />
                      </div>
                    </div>
                  </template>
                  <template v-else-if="column.key === 'deltaPercent'">
                    <div class="comparison-table__filter-field">
                      <span class="comparison-table__filter-label">Дельта, %</span>
                      <div class="comparison-table__filter-range">
                        <input
                          v-model="filters.deltaPercentFrom"
                          type="number"
                          step="0.01"
                          class="pbi-input"
                          placeholder="от"
                          aria-label="Дельта, % от"
                        />
                        <span class="muted">—</span>
                        <input
                          v-model="filters.deltaPercentTo"
                          type="number"
                          step="0.01"
                          class="pbi-input"
                          placeholder="до"
                          aria-label="Дельта, % до"
                        />
                      </div>
                    </div>
                  </template>
                  <template v-else-if="column.key === 'result'">
                    <div class="comparison-table__filter-field">
                      <span class="comparison-table__filter-label">Результат проверки</span>
                      <div class="comparison-table__filter-checks">
                        <label
                          v-for="option in resultOptions"
                          :key="option.value"
                          class="comparison-table__filter-check"
                          :data-result="option.value"
                        >
                          <input
                            type="checkbox"
                            :checked="filters.results.includes(option.value)"
                            @change="toggleResultFilter(option.value)"
                          />
                          <span class="comparison-table__filter-option">{{ option.value }}</span>
                          <span class="comparison-table__filter-count">{{ fmtInt(option.count) }}</span>
                        </label>
                      </div>
                    </div>
                  </template>
                  <div class="comparison-table__filter-actions">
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
          </tr>
        </thead>
        <tbody>
          <tr v-if="loading && !visibleRows.length">
            <td :colspan="columnList.length" class="comparison-table__loading">
              <span class="pbi-spinner pbi-spinner--sm" /> Загрузка сверки…
            </td>
          </tr>
          <tr
            v-for="row in visibleRows"
            :key="row.id || row.key"
            :data-compare-key="row.key"
            class="comparison-row"
            :class="{ 'is-selected': isSelected(row) }"
            :aria-selected="isSelected(row)"
            @click="onRowClick(row)"
          >
            <td
              v-for="column in columnList"
              :key="column.key"
              :class="cellClass(row, column.key)"
              :title="cellTitle(row, column.key)"
            >
              <span class="ellipsis">{{ cellText(row, column.key) }}</span>
            </td>
          </tr>
        </tbody>
        <tfoot v-if="visibleRows.length">
          <tr class="comparison-table__total">
            <td colspan="7" class="comparison-table__total-label">
              Итого: {{ fmtCount(visibleRows.length, 'строка', 'строки', 'строк') }}
              <span v-if="filtered" class="comparison-table__total-note">(из {{ fmtInt(sourceTotal) }})</span>
            </td>
            <td class="comparison-row__num col-product">{{ fmtNumber(totalProduct, 2) }}</td>
            <td class="comparison-row__num col-bim">{{ fmtNumber(totalBim, 2) }}</td>
            <td class="comparison-row__num">{{ fmtNumber(totalDelta, 2) }}</td>
            <td />
            <td class="comparison-table__total-note">Превышений 8%: {{ fmtInt(overCount) }}</td>
          </tr>
        </tfoot>
      </table>
    </div>

    <div v-if="loading && visibleRows.length" class="comparison-table__overlay">
      <span class="pbi-spinner pbi-spinner--sm" /> Обновление…
    </div>
  </section>
</template>

<style scoped>
.comparison-table {
  position: relative;
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

.comparison-table__header {
  flex-wrap: wrap;
  row-gap: 4px;
  min-height: 32px;
  height: auto;
}

.comparison-table__search {
  width: 260px;
  height: 24px;
  font-size: var(--pbi-fs-small);
}

.comparison-table__reset {
  flex: none;
}

.comparison-table__legend {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  margin-left: 4px;
  color: var(--pbi-fg-2);
  font-size: var(--pbi-fs-label);
  white-space: nowrap;
}

.comparison-table__legend-item {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.comparison-table__legend-dot {
  width: 9px;
  height: 9px;
  border-radius: 2px;
  border: 1px solid rgba(0, 0, 0, 0.16);
}

.comparison-table__legend-dot--product {
  background: #f3d5c5;
}

.comparison-table__legend-dot--bim {
  background: #cfe2f5;
}

.comparison-table__scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
  scrollbar-gutter: stable;
}

.comparison-table__table {
  width: 100%;
  min-width: 1424px;
  border-collapse: separate;
  border-spacing: 0;
  table-layout: fixed;
  font-size: var(--pbi-fs-small);
}

.comparison-table__table th {
  position: sticky;
  top: 0;
  z-index: 3;
  height: 28px;
  padding: 0;
  background: var(--pbi-surface);
  border-bottom: 1px solid var(--pbi-border);
  color: var(--pbi-fg);
  font-family: var(--pbi-font-semibold);
  font-size: var(--pbi-fs-header);
  font-weight: 600;
  text-align: left;
  white-space: nowrap;
  overflow: visible;
}

.comparison-table__table th.col-product {
  background: #f3d5c5;
}

.comparison-table__table th.col-bim {
  background: #cfe2f5;
}

.comparison-table__th {
  position: relative;
  display: flex;
  align-items: center;
  gap: 1px;
  height: 100%;
  min-width: 0;
}

.comparison-table__sort {
  flex: 1 1 auto;
  display: flex;
  align-items: center;
  gap: 3px;
  min-width: 0;
  width: auto;
  height: 100%;
  padding: 0 2px 0 4px;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  white-space: nowrap;
  cursor: pointer;
  overflow: hidden;
}

.comparison-table__sort:hover,
.comparison-table__sort:focus-visible,
.comparison-table__sort.is-active {
  color: var(--pbi-accent-dark);
}

.comparison-table__sort:focus-visible {
  outline: 2px solid var(--pbi-accent);
  outline-offset: -2px;
}

.comparison-table__sort-ind {
  flex: none;
  font-size: 9px;
  line-height: 1;
  opacity: 0.55;
}

.comparison-table__sort.is-active .comparison-table__sort-ind {
  opacity: 1;
}

.comparison-table__filter-btn {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 22px;
  padding: 0;
  border: 0;
  border-radius: 3px;
  background: transparent;
  color: var(--pbi-fg-3);
  cursor: pointer;
}

.comparison-table__filter-btn:hover,
.comparison-table__filter-btn:focus-visible {
  background: rgba(255, 255, 255, 0.6);
  color: var(--pbi-accent-dark);
}

.comparison-table__filter-btn:focus-visible {
  outline: 2px solid var(--pbi-accent);
  outline-offset: -2px;
}

.comparison-table__filter-btn.is-active {
  background: var(--pbi-accent-soft);
  color: var(--pbi-accent-dark);
}

.comparison-table__filter-popover {
  position: absolute;
  top: calc(100% + 3px);
  left: 0;
  z-index: 8;
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 230px;
  padding: 8px;
  border: 1px solid var(--pbi-border);
  border-radius: var(--pbi-radius-sm);
  background: var(--pbi-surface);
  box-shadow: var(--pbi-shadow-card);
  color: var(--pbi-fg);
  font-family: var(--pbi-font);
  font-size: var(--pbi-fs-small);
  font-weight: 400;
  text-align: left;
  white-space: normal;
}

.comparison-table__filter-popover--right {
  left: auto;
  right: 0;
}

.comparison-table__filter-field {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.comparison-table__filter-label {
  color: var(--pbi-fg-2);
  font-size: var(--pbi-fs-label);
}

.comparison-table__filter-popover .pbi-input,
.comparison-table__filter-popover .pbi-select {
  width: 100%;
  height: 24px;
  font-size: var(--pbi-fs-small);
}

.comparison-table__filter-range {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}

.comparison-table__filter-range .pbi-input {
  min-width: 0;
}

.comparison-table__filter-checks {
  display: flex;
  flex-direction: column;
  gap: 3px;
  max-height: 210px;
  overflow: auto;
}

.comparison-table__filter-check {
  display: flex;
  align-items: flex-start;
  gap: 5px;
  padding: 2px 3px;
  border-radius: 3px;
  cursor: pointer;
  line-height: 1.3;
}

.comparison-table__filter-check:hover {
  background: var(--pbi-bg);
}

.comparison-table__filter-check input {
  flex: none;
  margin: 2px 0 0;
  width: 12px;
  height: 12px;
  accent-color: var(--pbi-accent);
}

.comparison-table__filter-option {
  flex: 1;
  min-width: 0;
}

.comparison-table__filter-count {
  flex: none;
  color: var(--pbi-fg-2);
  font-size: var(--pbi-fs-label);
  font-variant-numeric: tabular-nums;
}

.comparison-table__filter-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
}

.comparison-row td {
  height: 24px;
  padding: 0 8px;
  border-bottom: 1px solid var(--pbi-grid);
  vertical-align: middle;
  cursor: pointer;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  text-align: left;
}

.comparison-row td.col-product {
  background: #fdf3ed;
}

.comparison-row td.col-bim {
  background: #eaf3fc;
}

.comparison-row td > .ellipsis {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.comparison-row:hover td {
  background: var(--pbi-bg);
}

.comparison-row:hover td.col-product {
  background: #f9e8df;
}

.comparison-row:hover td.col-bim {
  background: #dfeefb;
}

.comparison-row.is-selected td {
  background: var(--pbi-accent-soft);
}

.comparison-row.is-selected td.col-product {
  background: #f2d5c5;
}

.comparison-row.is-selected td.col-bim {
  background: #cfe2f5;
}

.comparison-row.is-selected td:first-child {
  box-shadow: inset 3px 0 0 var(--pbi-accent);
}

.comparison-row__num {
  font-variant-numeric: tabular-nums;
}

.comparison-row td.is-over {
  color: #c42b2b;
  font-weight: 600;
}

.comparison-row td.is-ok {
  color: #0b7a0b;
}

.comparison-row td.is-muted {
  color: var(--pbi-fg-2);
}

.comparison-table__loading {
  padding: 18px 10px !important;
  color: var(--pbi-fg-2);
  cursor: default;
  text-align: left;
}

.comparison-table__total td {
  position: sticky;
  bottom: 0;
  z-index: 3;
  height: 28px;
  padding: 0 8px;
  background: var(--pbi-bg);
  border-top: 1px solid var(--pbi-border-strong);
  border-bottom: none;
  font-family: var(--pbi-font-semibold);
  font-weight: 600;
  color: var(--pbi-fg);
  text-align: left;
  white-space: nowrap;
}

.comparison-table__total td.col-product {
  background: #f9e8df;
}

.comparison-table__total td.col-bim {
  background: #dfeefb;
}

.comparison-table__total-note {
  font-family: var(--pbi-font);
  font-size: var(--pbi-fs-label);
  font-weight: 400;
  color: var(--pbi-fg-2);
}

.comparison-table__error {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 12px;
  padding: 8px 10px;
  border: 1px solid rgba(214, 69, 84, 0.45);
  border-radius: var(--pbi-radius-sm);
  background: rgba(214, 69, 84, 0.08);
  color: #8a2c38;
  font-size: var(--pbi-fs-body);
}

.comparison-table__empty {
  flex: 1;
  min-height: 0;
  display: flex;
}

.comparison-table__overlay {
  position: absolute;
  top: 38px;
  right: 10px;
  z-index: 4;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px 8px;
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.92);
  border: 1px solid var(--pbi-border);
  color: var(--pbi-fg-2);
  font-size: var(--pbi-fs-small);
  box-shadow: var(--pbi-shadow-card);
}
</style>
