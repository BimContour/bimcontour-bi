<script setup>
/**
 * Таблица помещений листа «Помещения»: плоский список комнат выбранного корпуса/этажа,
 * поиск, цвет назначения, итог по площади, сортировка и фильтры в заголовках столбцов.
 * Корпус/этаж в заголовках — те же фильтры, что и селекторы плана: изменение в таблице
 * меняет план (и наоборот), поэтому строка и комната всегда остаются в одной области.
 * Клик по строке эмитит `select(row)`; выбранная строка подсвечивается по `selectedKey`.
 */
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'

import { floorLabel } from '@/components/semantic/planUtils'
import { fmtCount, fmtInt, fmtNumber } from '@/utils/format'
import EmptyState from '@/components/common/EmptyState.vue'
import Icon from '@/components/common/Icon.vue'

const props = defineProps({
  title: { type: String, default: 'Помещения' },
  badge: { type: String, default: '' },
  rows: { type: Array, default: () => [] },
  loading: { type: Boolean, default: false },
  error: { type: String, default: '' },
  selectedKey: { type: String, default: '' },
  emptyTitle: { type: String, default: 'Помещений нет' },
  emptyText: { type: String, default: '' },
  /** Все корпуса листа — для фильтра в заголовке «Корпус». */
  buildings: { type: Array, default: () => [] },
  /** Все этажи листа ({ building, floor, label }) — для фильтра в заголовке «Этаж». */
  floors: { type: Array, default: () => [] },
  /** Текущий корпус (совпадает с селектором плана). */
  building: { type: String, default: '' },
  /** Текущий этаж (совпадает с селектором плана). */
  floor: { type: String, default: '' },
})

const emit = defineEmits(['select', 'retry', 'update:building', 'update:floor'])

const search = ref('')
/** Открытый popover фильтра столбца: '' | building | floor | number | name | department | area. */
const openFilter = ref('')
const scrollEl = ref(null)

/** Текстовые/числовые фильтры столбцов; корпус и этаж приходят из плана (props). */
const filters = reactive({
  number: '',
  name: '',
  department: '',
  areaFrom: '',
  areaTo: '',
})

const sortKey = ref('')
const sortDir = ref('')

/** Сортируемые столбцы: тип значения и как его получить из строки. */
const SORT_COLUMNS = {
  building: { title: 'Корпус', type: 'text', value: (row) => row.building },
  floor: { title: 'Этаж', type: 'floor', value: (row) => row.floor },
  number: { title: 'Номер', type: 'text', value: (row) => row.number },
  name: { title: 'Наименование', type: 'text', value: (row) => row.name },
  department: { title: 'Назначение', type: 'text', value: (row) => row.department },
  area: { title: 'Площадь', type: 'number', value: (row) => row.area },
}

const normalizeText = (value) => String(value ?? '').trim().toLowerCase()

/** Порядок и подписи столбцов таблицы (для заголовков, сортировки и фильтров). */
const COLUMN_LIST = [
  { key: 'building', label: 'Корпус' },
  { key: 'floor', label: 'Этаж' },
  { key: 'number', label: 'Номер' },
  { key: 'name', label: 'Наименование' },
  { key: 'department', label: 'Назначение' },
  { key: 'area', label: 'Площадь, м²' },
]

const needle = computed(() => normalizeText(search.value))
const filterNumber = computed(() => normalizeText(filters.number))
const filterName = computed(() => normalizeText(filters.name))

function areaBound(value) {
  const raw = String(value ?? '').trim().replace(',', '.')
  if (!raw) return null
  const parsed = Number(raw)
  return Number.isFinite(parsed) ? parsed : null
}

const areaFromValue = computed(() => areaBound(filters.areaFrom))
const areaToValue = computed(() => areaBound(filters.areaTo))

const activeFilterCount = computed(() => {
  let count = 0
  if (filterNumber.value) count += 1
  if (filterName.value) count += 1
  if (filters.department) count += 1
  if (areaFromValue.value !== null) count += 1
  if (areaToValue.value !== null) count += 1
  return count
})
const filtersActive = computed(() => activeFilterCount.value > 0)

function matches(row) {
  if (!needle.value) return true
  return [row.number, row.name, row.department, row.floor, row.building, row.area]
    .some((value) => String(value ?? '').toLowerCase().includes(needle.value))
}

function matchesFilters(row) {
  if (filterNumber.value && !normalizeText(row.number).includes(filterNumber.value)) return false
  if (filterName.value && !normalizeText(row.name).includes(filterName.value)) return false
  if (filters.department && String(row.department ?? '').trim() !== filters.department) return false
  const from = areaFromValue.value
  const to = areaToValue.value
  if (from !== null || to !== null) {
    const area = Number(row.area)
    if (!Number.isFinite(area)) return false
    if (from !== null && area < from) return false
    if (to !== null && area > to) return false
  }
  return true
}

const searching = computed(() => needle.value.length > 0)
const tableFiltered = computed(() => searching.value || filtersActive.value)

/** Уникальные назначения текущего корпуса/этажа для выпадающего фильтра. */
const departmentOptions = computed(() => {
  const seen = new Set()
  for (const row of props.rows || []) {
    const value = String(row.department ?? '').trim()
    if (value) seen.add(value)
  }
  return [...seen].sort((a, b) => a.localeCompare(b, 'ru'))
})

/** Корпуса для фильтра в заголовке «Корпус» (из плана/строк). */
const buildingOptions = computed(() => {
  const out = []
  const seen = new Set()
  const push = (value) => {
    const text = String(value ?? '').trim()
    if (!text || seen.has(text)) return
    seen.add(text)
    out.push(text)
  }
  for (const value of props.buildings || []) push(value)
  if (!out.length) for (const item of props.floors || []) push(item?.building)
  if (!out.length) for (const row of props.rows || []) push(row?.building)
  return out
})

/** Этажи текущего корпуса для фильтра в заголовке «Этаж». */
const floorOptions = computed(() => {
  const currentBuilding = String(props.building ?? '').trim()
  const out = []
  const seen = new Set()
  const push = (value, label) => {
    const text = String(value ?? '').trim()
    if (!text || text === '—' || seen.has(text)) return
    seen.add(text)
    const title = String(label ?? '').trim()
    out.push({ value: text, label: title || `Этаж ${text}` })
  }
  for (const item of props.floors || []) {
    if (!item) continue
    const itemBuilding = String(item.building ?? '').trim()
    if (currentBuilding && itemBuilding && itemBuilding !== currentBuilding) continue
    push(item.floor, item.label)
  }
  if (!out.length && currentBuilding) {
    for (const row of props.rows || []) {
      if (String(row?.building ?? '').trim() !== currentBuilding) continue
      push(row?.floor, floorLabel(row?.floor))
    }
  }
  return out
})

function floorOrder(value) {
  const text = String(value ?? '').trim()
  if (!text || text === '—') return null
  const parsed = Number(text.replace(',', '.'))
  return Number.isFinite(parsed) ? parsed : null
}

/** Сравнение строк по активному столбцу; пустые значения всегда в конце. */
function compareRows(a, b) {
  const meta = SORT_COLUMNS[sortKey.value]
  if (!meta) return 0
  const dir = sortDir.value === 'desc' ? -1 : 1
  const aRaw = meta.value(a)
  const bRaw = meta.value(b)

  if (meta.type === 'floor') {
    const aFloor = floorOrder(aRaw)
    const bFloor = floorOrder(bRaw)
    if (aFloor === null || bFloor === null) {
      if (aFloor === null && bFloor === null) return 0
      return aFloor === null ? 1 : -1
    }
    return (aFloor - bFloor) * dir
  }

  const aEmpty = aRaw === null || aRaw === undefined || String(aRaw).trim() === ''
  const bEmpty = bRaw === null || bRaw === undefined || String(bRaw).trim() === ''
  if (aEmpty || bEmpty) {
    if (aEmpty && bEmpty) return 0
    return aEmpty ? 1 : -1
  }

  if (meta.type === 'number') {
    const aNum = Number(String(aRaw).replace(',', '.'))
    const bNum = Number(String(bRaw).replace(',', '.'))
    if (Number.isFinite(aNum) && Number.isFinite(bNum)) return (aNum - bNum) * dir
  }
  return String(aRaw).localeCompare(String(bRaw), 'ru', { numeric: true }) * dir
}

function sortRows(rows) {
  const key = sortKey.value
  if (!key || !SORT_COLUMNS[key]) return rows
  const order = new Map((props.rows || []).map((row, index) => [row, index]))
  return [...rows].sort(
    (a, b) => compareRows(a, b) || (order.get(a) ?? 0) - (order.get(b) ?? 0),
  )
}

const visibleRows = computed(() =>
  sortRows((props.rows || []).filter((row) => matches(row) && matchesFilters(row))),
)

/** Три состояния: по возрастанию → по убыванию → исходный порядок. */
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

function toggleFilter(key) {
  openFilter.value = openFilter.value === key ? '' : key
}

/** Есть ли активное условие у столбца (корпус/этаж — текущий выбор плана). */
function hasColumnFilter(key) {
  if (key === 'building') return Boolean(String(props.building ?? '').trim())
  if (key === 'floor') return Boolean(String(props.floor ?? '').trim())
  if (key === 'number') return Boolean(filterNumber.value)
  if (key === 'name') return Boolean(filterName.value)
  if (key === 'department') return Boolean(filters.department)
  if (key === 'area') return areaFromValue.value !== null || areaToValue.value !== null
  return false
}

function filterButtonLabel(key) {
  const meta = SORT_COLUMNS[key]
  if (!meta) return ''
  if (key === 'building') return `Корпус: ${props.building || '—'} — изменить фильтр`
  if (key === 'floor') return `Этаж: ${props.floor || '—'} — изменить фильтр`
  return hasColumnFilter(key) ? `Фильтр по «${meta.title}» (активен)` : `Фильтр по «${meta.title}»`
}

/** Сброс фильтра одного столбца (из popover). */
function resetColumnFilter(key) {
  if (key === 'number') filters.number = ''
  else if (key === 'name') filters.name = ''
  else if (key === 'department') filters.department = ''
  else if (key === 'area') {
    filters.areaFrom = ''
    filters.areaTo = ''
  }
}

function onBuildingFilterChange(event) {
  const value = String(event.target.value || '')
  if (!value) return
  openFilter.value = ''
  emit('update:building', value)
}

function onFloorFilterChange(event) {
  const value = String(event.target.value || '')
  if (!value) return
  openFilter.value = ''
  emit('update:floor', value)
}

function onSearchInput(event) {
  search.value = event.target.value
}

function resetSearch() {
  search.value = ''
}

function resetFilters() {
  filters.number = ''
  filters.name = ''
  filters.department = ''
  filters.areaFrom = ''
  filters.areaTo = ''
}

function closeFilter() {
  openFilter.value = ''
}

/** Сброс поиска и всех фильтров (например, при выборе комнаты на плане). */
function resetAll() {
  resetSearch()
  resetFilters()
  closeFilter()
}

function onDocumentPointerDown(event) {
  if (!openFilter.value) return
  const target = event.target
  if (target instanceof Element && (target.closest('.premises-table__filter-popover') || target.closest('.premises-table__filter-btn'))) return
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

const totalArea = computed(() => {
  let sum = 0
  for (const row of visibleRows.value) {
    const area = Number(row.area)
    if (Number.isFinite(area)) sum += area
  }
  return Math.round(sum * 100) / 100
})

const summaryText = computed(() => {
  if (!visibleRows.value.length) return ''
  return `${fmtCount(visibleRows.value.length, 'помещение', 'помещения', 'помещений')} · ${fmtNumber(totalArea.value, 2)} м²`
})

const showEmpty = computed(() => !props.loading && !props.error && !visibleRows.value.length)

const emptyTitle = computed(() => (tableFiltered.value ? 'Ничего не найдено' : props.emptyTitle))
const emptyText = computed(() => {
  if (tableFiltered.value) {
    const query = search.value.trim()
    return query
      ? `По запросу «${query}» и выбранным фильтрам помещений нет. Измените условия или сбросьте их.`
      : 'По выбранным фильтрам помещений нет. Измените условия или сбросьте фильтры.'
  }
  return props.emptyText
})

function onEmptyAction() {
  if (tableFiltered.value) resetAll()
}

function isSelected(row) {
  return Boolean(props.selectedKey) && row.key === props.selectedKey
}

function onRowClick(row) {
  emit('select', row)
}

function cssEscape(value) {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(value)
  return String(value).replace(/["\\]/g, '\\$&')
}

/* Выбранная строка (в т.ч. после клика по комнате на плане) — в видимую область. */
watch(
  () => props.selectedKey,
  async (key) => {
    if (!key) return
    await nextTick()
    const element = scrollEl.value?.querySelector(`tr[data-room-key="${cssEscape(key)}"]`)
    // center: строка не прячется под липкими шапкой/итогами таблицы
    element?.scrollIntoView({ block: 'center' })
  },
)

watch(
  () => props.rows,
  (rows) => {
    if (!rows?.length && (search.value || filtersActive.value)) resetAll()
  },
)

// Если после смены данных выбранного назначения больше нет — снимаем фильтр.
watch(departmentOptions, (options) => {
  if (filters.department && !options.includes(filters.department)) filters.department = ''
})

function floorText(floor) {
  const label = floorLabel(floor)
  return label === '—' ? '—' : label.replace(/^Этаж\s+/, '')
}

defineExpose({ resetSearch, resetFilters, resetAll })
</script>

<template>
  <section class="pbi-card premises-table">
    <header class="pbi-card__header premises-table__header">
      <span class="pbi-card__title">{{ title }}</span>
      <span v-if="badge" class="pbi-badge pbi-badge--muted">{{ badge }}</span>
      <span class="pbi-card__spacer" />
      <input
        class="pbi-input pbi-input--search premises-table__search"
        placeholder="Поиск по номеру, названию"
        :value="search"
        aria-label="Поиск помещений"
        @input="onSearchInput"
      />
      <button
        v-if="searching || filtersActive"
        type="button"
        class="pbi-btn pbi-btn--sm premises-table__reset"
        title="Сбросить поиск и фильтры"
        @click="resetAll"
      >
        <Icon name="close" :size="11" />
        Сбросить
      </button>
    </header>

    <div v-if="error" class="premises-table__error" role="alert">
      <Icon name="warning" :size="16" />
      <span class="grow">Не удалось загрузить помещения: {{ error }}</span>
      <button type="button" class="pbi-btn pbi-btn--sm" @click="emit('retry')">Повторить</button>
    </div>

    <div v-else-if="showEmpty" class="premises-table__empty">
      <EmptyState
        icon="building"
        :title="emptyTitle"
        :text="emptyText"
        :action-label="tableFiltered ? 'Сбросить поиск и фильтры' : ''"
        @action="onEmptyAction"
      />
    </div>

    <div v-else ref="scrollEl" class="premises-table__scroll">
      <table class="premises-table__table">
        <colgroup>
          <col style="width: 100px" />
          <col style="width: 74px" />
          <col style="width: 86px" />
          <col />
          <col style="width: 150px" />
          <col style="width: 124px" />
        </colgroup>
        <thead>
          <tr>
            <th
              v-for="column in COLUMN_LIST"
              :key="column.key"
              scope="col"
              :aria-sort="ariaSort(column.key)"
              :title="column.label"
            >
              <div class="premises-table__th">
                <button
                  type="button"
                  class="premises-table__sort"
                  :class="{ 'is-active': sortKey === column.key }"
                  :title="sortTitle(column.key)"
                  @click="toggleSort(column.key)"
                >
                  {{ column.label }}
                  <span class="premises-table__sort-ind" aria-hidden="true">{{ sortIndicator(column.key) }}</span>
                </button>
                <button
                  type="button"
                  class="premises-table__filter-btn"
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
                  class="premises-table__filter-popover"
                  :class="{ 'premises-table__filter-popover--right': column.key === 'department' || column.key === 'area' }"
                  role="dialog"
                  :aria-label="`Фильтр по «${column.label}»`"
                  @click.stop
                >
                  <template v-if="column.key === 'building'">
                    <label class="premises-table__filter-field">
                      <span class="premises-table__filter-label">Корпус</span>
                      <select
                        class="pbi-select"
                        :value="building"
                        aria-label="Фильтр по корпусу"
                        @change="onBuildingFilterChange"
                      >
                        <option v-for="option in buildingOptions" :key="option" :value="option">{{ option }}</option>
                      </select>
                    </label>
                  </template>
                  <template v-else-if="column.key === 'floor'">
                    <label class="premises-table__filter-field">
                      <span class="premises-table__filter-label">Этаж</span>
                      <select
                        class="pbi-select"
                        :value="floor"
                        aria-label="Фильтр по этажу"
                        @change="onFloorFilterChange"
                      >
                        <option v-for="option in floorOptions" :key="option.value" :value="option.value">
                          {{ option.label }}
                        </option>
                      </select>
                    </label>
                  </template>
                  <template v-else-if="column.key === 'number'">
                    <label class="premises-table__filter-field">
                      <span class="premises-table__filter-label">Номер содержит</span>
                      <input
                        v-model="filters.number"
                        type="search"
                        class="pbi-input"
                        placeholder="Например, 101"
                        aria-label="Фильтр по номеру"
                      />
                    </label>
                  </template>
                  <template v-else-if="column.key === 'name'">
                    <label class="premises-table__filter-field">
                      <span class="premises-table__filter-label">Наименование содержит</span>
                      <input
                        v-model="filters.name"
                        type="search"
                        class="pbi-input"
                        placeholder="Например, Коридор"
                        aria-label="Фильтр по наименованию"
                      />
                    </label>
                  </template>
                  <template v-else-if="column.key === 'department'">
                    <label class="premises-table__filter-field">
                      <span class="premises-table__filter-label">Назначение</span>
                      <select v-model="filters.department" class="pbi-select" aria-label="Фильтр по назначению">
                        <option value="">Все назначения</option>
                        <option v-for="option in departmentOptions" :key="option" :value="option">{{ option }}</option>
                      </select>
                    </label>
                  </template>
                  <template v-else-if="column.key === 'area'">
                    <div class="premises-table__filter-field">
                      <span class="premises-table__filter-label">Площадь, м²</span>
                      <div class="premises-table__filter-range">
                        <input
                          v-model="filters.areaFrom"
                          type="number"
                          min="0"
                          step="0.01"
                          class="pbi-input"
                          placeholder="от"
                          aria-label="Площадь от"
                        />
                        <span class="muted">—</span>
                        <input
                          v-model="filters.areaTo"
                          type="number"
                          min="0"
                          step="0.01"
                          class="pbi-input"
                          placeholder="до"
                          aria-label="Площадь до"
                        />
                      </div>
                    </div>
                  </template>
                  <div class="premises-table__filter-actions">
                    <button
                      v-if="column.key !== 'building' && column.key !== 'floor'"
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
            <td colspan="6" class="premises-table__loading">
              <span class="pbi-spinner pbi-spinner--sm" /> Загрузка помещений…
            </td>
          </tr>
          <tr
            v-for="row in visibleRows"
            :key="row.key"
            :data-room-key="row.key"
            :data-tangl-guid="row.tanglGuid || undefined"
            class="premises-row"
            :class="{ 'is-selected': isSelected(row) }"
            :aria-selected="isSelected(row)"
            @click="onRowClick(row)"
          >
            <td class="premises-row__building" :title="row.building">{{ row.building || '—' }}</td>
            <td class="premises-row__floor num">{{ floorText(row.floor) }}</td>
            <td class="premises-row__number">
              <span
                class="premises-row__color"
                :style="{ background: row.color || '#D9D9D9' }"
                :title="row.department || ''"
              />
              <span class="ellipsis">{{ row.number || '—' }}</span>
            </td>
            <td class="premises-row__name" :title="row.name">{{ row.name || '—' }}</td>
            <td class="premises-row__department" :title="row.department">
              <span class="ellipsis">{{ row.department || '—' }}</span>
            </td>
            <td class="premises-row__area num">{{ fmtNumber(row.area, 2) }}</td>
          </tr>
        </tbody>
        <tfoot v-if="visibleRows.length">
          <tr class="premises-table__total">
            <td colspan="4" class="premises-table__total-label">
              Итого: {{ fmtCount(visibleRows.length, 'помещение', 'помещения', 'помещений') }}
              <span v-if="tableFiltered" class="premises-table__total-note">(из {{ fmtInt(rows.length) }})</span>
            </td>
            <td class="premises-table__total-note">Площадь</td>
            <td class="num">{{ fmtNumber(totalArea, 2) }}</td>
          </tr>
        </tfoot>
      </table>
    </div>

    <div v-if="loading && visibleRows.length" class="premises-table__overlay">
      <span class="pbi-spinner pbi-spinner--sm" /> Обновление…
    </div>
  </section>
</template>

<style scoped>
.premises-table {
  position: relative;
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

.premises-table__header {
  flex-wrap: wrap;
  row-gap: 4px;
  min-height: 32px;
  height: auto;
}

.premises-table__search {
  width: 230px;
  height: 24px;
  font-size: var(--pbi-fs-small);
}

.premises-table__th {
  position: relative;
  display: flex;
  align-items: center;
  gap: 1px;
  height: 100%;
  min-width: 0;
}

.premises-table__filter-btn {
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

.premises-table__filter-btn:hover,
.premises-table__filter-btn:focus-visible {
  background: var(--pbi-bg);
  color: var(--pbi-accent-dark);
}

.premises-table__filter-btn:focus-visible {
  outline: 2px solid var(--pbi-accent);
  outline-offset: -2px;
}

.premises-table__filter-btn.is-active {
  background: var(--pbi-accent-soft);
  color: var(--pbi-accent-dark);
}

/* --- popover фильтра столбца --- */
.premises-table__filter-popover {
  position: absolute;
  top: calc(100% + 3px);
  left: 0;
  z-index: 8;
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 220px;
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

.premises-table__filter-popover--right {
  left: auto;
  right: 0;
}

.premises-table__filter-field {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.premises-table__filter-label {
  color: var(--pbi-fg-2);
  font-size: var(--pbi-fs-label);
}

.premises-table__filter-popover .pbi-input,
.premises-table__filter-popover .pbi-select {
  width: 100%;
  height: 24px;
  font-size: var(--pbi-fs-small);
}

.premises-table__filter-range {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}

.premises-table__filter-range .pbi-input {
  min-width: 0;
}

.premises-table__filter-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
}

.premises-table__reset {
  flex: none;
}

.premises-table__scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
  scrollbar-gutter: stable;
}

.premises-table__table {
  width: 100%;
  border-collapse: separate;
  border-spacing: 0;
  table-layout: fixed;
  font-size: var(--pbi-fs-body);
}

.premises-table__table th {
  position: sticky;
  top: 0;
  z-index: 3;
  height: 28px;
  padding: 0;
  background: var(--pbi-surface);
  border-bottom: 1px solid var(--pbi-border);
  font-family: var(--pbi-font-semibold);
  font-size: var(--pbi-fs-header);
  font-weight: 600;
  text-align: left;
  color: var(--pbi-fg);
  white-space: nowrap;
  overflow: visible;
}

.premises-table__sort {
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

.premises-table__sort:hover,
.premises-table__sort:focus-visible,
.premises-table__sort.is-active {
  color: var(--pbi-accent-dark);
}

.premises-table__sort:focus-visible {
  outline: 2px solid var(--pbi-accent);
  outline-offset: -2px;
}

.premises-table__sort-ind {
  flex: none;
  font-size: 9px;
  line-height: 1;
  opacity: 0.55;
}

.premises-table__sort.is-active .premises-table__sort-ind {
  opacity: 1;
}

.premises-row td {
  height: 24px;
  padding: 0 8px;
  border-bottom: 1px solid var(--pbi-grid);
  vertical-align: middle;
  cursor: pointer;
}

.premises-row:hover td {
  background: var(--pbi-bg);
}

.premises-row.is-selected td {
  background: var(--pbi-accent-soft);
}

.premises-row.is-selected td:first-child {
  box-shadow: inset 3px 0 0 var(--pbi-accent);
}

.premises-row__building,
.premises-row__name,
.premises-row__department {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.premises-row__department {
  color: var(--pbi-fg-2);
}

.premises-row__number {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  overflow: hidden;
}

.premises-row__color {
  width: 8px;
  height: 8px;
  border: 1px solid rgba(0, 0, 0, 0.18);
  border-radius: 2px;
  flex: none;
}

.premises-row__floor,
.premises-row__area {
  white-space: nowrap;
}

.premises-table__loading {
  padding: 18px 10px !important;
  color: var(--pbi-fg-2);
  cursor: default;
}

.premises-table__total td {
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
  white-space: nowrap;
}

.premises-table__total-note {
  font-family: var(--pbi-font);
  font-size: var(--pbi-fs-label);
  font-weight: 400;
  color: var(--pbi-fg-2);
}

.premises-table__error {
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

.premises-table__empty {
  flex: 1;
  min-height: 0;
  display: flex;
}

.premises-table__overlay {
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
  font-size: var(--pbi-fs-label);
  color: var(--pbi-fg-2);
  pointer-events: none;
}
</style>
