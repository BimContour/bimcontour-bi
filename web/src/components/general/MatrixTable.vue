<script setup>
import { computed, nextTick, ref, watch } from 'vue'

import { fmtInt, fmtValue } from '@/utils/format'
import EmptyState from '@/components/common/EmptyState.vue'
import Icon from '@/components/common/Icon.vue'

const props = defineProps({
  rows: { type: Array, default: () => [] },
  loading: { type: Boolean, default: false },
  error: { type: String, default: '' },
  search: { type: String, default: '' },
  hideEmpty: { type: Boolean, default: false },
  selectedRowId: { type: [String, Number], default: null },
  totalElements: { type: Number, default: null },
  emptyTitle: { type: String, default: 'Нет данных' },
  emptyText: { type: String, default: '' },
  emptyAction: { type: String, default: '' },
  /** Можно ли редактировать довнос: false — агрегат «Все корпусы» (сумма по корпусам). */
  dovnosEditable: { type: Boolean, default: true },
  /** Довносы приходят из внешнего сервиса — только чтение. */
  dovnosExternal: { type: Boolean, default: false },
})

const emit = defineEmits(['select', 'retry', 'empty-action', 'open-elements', 'dovnos-change'])

const scrollEl = ref(null)

/* Выбранная снаружи строка (например, клик в 3D) должна попасть в видимую область. */
watch(
  () => props.selectedRowId,
  async (rowId) => {
    if (!rowId) return
    await nextTick()
    const element = scrollEl.value?.querySelector(
      `tr[data-row-id="${String(rowId).replace(/"/g, '\\"')}"]`,
    )
    element?.scrollIntoView({ block: 'nearest' })
  },
)

/* ---------------------------------------------------------------- */
/* раскрытие/сворачивание                                            */
/* ---------------------------------------------------------------- */
const expanded = ref(new Set())

function walkNodes(nodes, visitor) {
  for (const node of nodes || []) {
    visitor(node)
    if (node.children?.length) walkNodes(node.children, visitor)
  }
}

function parentIds(nodes) {
  const ids = new Set()
  walkNodes(nodes, (node) => {
    if (node.children?.length) ids.add(node.id)
  })
  return ids
}

watch(
  () => props.rows,
  (rows) => {
    const all = parentIds(rows)
    const kept = new Set([...expanded.value].filter((id) => all.has(id)))
    expanded.value = kept.size ? kept : all
  },
  { immediate: true },
)

function isExpanded(node) {
  return searching.value ? true : expanded.value.has(node.id)
}

function toggle(node) {
  const next = new Set(expanded.value)
  if (next.has(node.id)) next.delete(node.id)
  else next.add(node.id)
  expanded.value = next
}

function expandAll() {
  expanded.value = parentIds(props.rows)
}

function collapseAll() {
  expanded.value = new Set()
}

defineExpose({ expandAll, collapseAll })

/* ---------------------------------------------------------------- */
/* фильтрация (поиск + «скрыть пустые»)                              */
/* ---------------------------------------------------------------- */
const needle = computed(() => props.search.trim().toLowerCase())
const searching = computed(() => needle.value.length > 0)

function matchesSearch(node) {
  if (!searching.value) return true
  const haystack = [node.label, ...(node.path || [])].join(' ').toLowerCase()
  return haystack.includes(needle.value)
}

function isEmptyLeaf(node) {
  return !(node.elements > 0) && (node.bim === null || node.bim === undefined || node.bim === 0)
}

/**
 * @param {object} node
 * @param {boolean} forceInclude — показать узел целиком (родитель совпал по поиску)
 */
function filterNode(node, forceInclude) {
  if (forceInclude) {
    if (node.level >= 3 && props.hideEmpty && isEmptyLeaf(node)) return null
    const children = (node.children || []).map((child) => filterNode(child, true)).filter(Boolean)
    return { ...node, children }
  }

  const children = (node.children || []).map((child) => filterNode(child, false)).filter(Boolean)
  const selfMatch = matchesSearch(node)

  if (node.level >= 3) {
    if (!selfMatch) return null
    if (props.hideEmpty && isEmptyLeaf(node)) return null
    return node
  }

  if (searching.value && selfMatch) return { ...node, children: fullChildren(node) }
  if (searching.value) return children.length ? { ...node, children } : null
  if (props.hideEmpty && !children.length) return null
  return { ...node, children }
}

function fullChildren(node) {
  return (node.children || [])
    .map((child) => filterNode(child, true))
    .filter(Boolean)
}

/* ---------------------------------------------------------------- */
/* сортировка (клиентская, внутри каждого уровня иерархии)           */
/* ---------------------------------------------------------------- */
const SORT_COLUMNS = {
  label: { title: 'Статья', type: 'text' },
  unit: { title: 'Ед изм', type: 'text' },
  bim: { title: 'BIM', type: 'num' },
  dovnos: { title: 'Довнос', type: 'num' },
  elements: { title: 'Кол-во', type: 'num' },
}

const sortKey = ref('')
const sortDir = ref('')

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

function isNullish(value) {
  return value === null || value === undefined || value === ''
}

function compareNodes(a, b, key) {
  const meta = SORT_COLUMNS[key]
  if (!meta) return 0
  const rawA = key === 'label' ? a.label : key === 'unit' ? a.unit : a[key]
  const rawB = key === 'label' ? b.label : key === 'unit' ? b.unit : b[key]
  // null/пустые всегда в конце, независимо от направления
  if (isNullish(rawA) && isNullish(rawB)) return 0
  if (isNullish(rawA)) return 1
  if (isNullish(rawB)) return -1
  const sign = sortDir.value === 'desc' ? -1 : 1
  if (meta.type === 'num') {
    const numA = Number(rawA)
    const numB = Number(rawB)
    if (Number.isFinite(numA) && Number.isFinite(numB)) return (numA - numB) * sign
  }
  return String(rawA).localeCompare(String(rawB), 'ru') * sign
}

/** Сортируем siblings на каждом уровне, не меняя структуру/итоги дерева. */
function sortTree(nodes) {
  if (!sortKey.value) return nodes
  const sorted = [...nodes].sort((a, b) => compareNodes(a, b, sortKey.value))
  return sorted.map((node) =>
    node.children?.length ? { ...node, children: sortTree(node.children) } : node,
  )
}

const sortedRows = computed(() =>
  sortKey.value ? sortTree(props.rows || []) : props.rows || [],
)

const visibleRows = computed(() => {
  const result = []
  const filtered = sortedRows.value.map((node) => filterNode(node, false)).filter(Boolean)
  const walk = (node, depth, parentLabel) => {
    const hasChildren = !!node.children?.length
    // В данных path[1] и path[2] часто совпадают: схлопываем соседние уровни
    // с одинаковой подписью (только отображение, значение и дети — как были).
    const duplicate = node.level < 3 && parentLabel && node.label.trim() === parentLabel.trim()
    if (duplicate) {
      if (hasChildren) node.children.forEach((child) => walk(child, depth, node.label))
      return
    }
    result.push({ node, depth, hasChildren })
    if (hasChildren && isExpanded(node)) {
      node.children.forEach((child) => walk(child, depth + 1, node.label))
    }
  }
  filtered.forEach((node) => walk(node, 0, ''))
  return result
})

const positionsCount = computed(() => {
  const count = { value: 0 }
  walkNodes(props.rows, (node) => {
    // «Элементы без статьи» — не позиция справочника, в счётчик позиций не входит
    if (node.level >= 3 && !node.synthetic) count.value += 1
  })
  return count.value
})

const totals = computed(() => {
  const roots = props.rows || []
  const elements =
    props.totalElements !== null && props.totalElements !== undefined
      ? props.totalElements
      : roots.reduce((acc, node) => acc + (node.elements || 0), 0)
  // Сумма BIM по разным единицам измерения бессмысленна — считаем подытоги по единицам.
  // BIM в строке — уже итог «BIM модели + довнос» (сервер отдаёт скорректированное значение).
  const byUnit = new Map()
  const byUnitDovnos = new Map()
  walkNodes(props.rows, (node) => {
    if (node.level < 3) return
    const unit = node.unit || '—'
    if (node.bim !== null && node.bim !== undefined) {
      byUnit.set(unit, (byUnit.get(unit) || 0) + Number(node.bim))
    }
    const dovnos = Number(node.dovnos) || 0
    if (dovnos) byUnitDovnos.set(unit, (byUnitDovnos.get(unit) || 0) + dovnos)
  })
  const unitTotals = [...byUnit.entries()].map(([unit, value]) => ({
    unit,
    value: Math.round(value * 1000) / 1000,
  }))
  const dovnosUnitTotals = [...byUnitDovnos.entries()].map(([unit, value]) => ({
    unit,
    value: Math.round(value * 1000) / 1000,
  }))
  return { elements, unitTotals, dovnosUnitTotals }
})

const unitTotalsTitle = computed(() =>
  totals.value.unitTotals.length
    ? 'Итоги по единицам измерения (BIM модели + довнос): ' +
      totals.value.unitTotals.map((item) => `${item.unit} ${fmtValue(item.value, 2)}`).join(' · ')
    : '',
)

const dovnosUnitTotalsTitle = computed(() =>
  totals.value.dovnosUnitTotals.length
    ? 'Сумма довносов по единицам измерения: ' +
      totals.value.dovnosUnitTotals.map((item) => `${item.unit} ${fmtValue(item.value, 2)}`).join(' · ')
    : 'Довносы не заданы',
)

const unitTotalsText = computed(() =>
  totals.value.unitTotals
    .slice(0, 4)
    .map((item) => `${item.unit} ${fmtValue(item.value, 1)}`)
    .join(' · '),
)

const isEmpty = computed(
  () => !props.loading && !props.error && !visibleRows.value.length,
)

/* ---------------------------------------------------------------- */
/* обработчики                                                       */
/* ---------------------------------------------------------------- */
function onRowClick(node) {
  emit('select', node)
}

function onToggle(node, event) {
  event.stopPropagation()
  toggle(node)
}

/**
 * Заголовок статьи с позициями — это ещё и зона сворачивания/разворачивания:
 * клик по тексту сворачивает/разворачивает группу (без выделения строки).
 * Клик по пустому месту строки по-прежнему только выделяет её.
 * У листовой строки и во время поиска (все уровни раскрыты) клик по тексту
 * работает как обычный клик по строке — выделяет.
 */
function onTitleClick(node, event) {
  if (node.children?.length && !searching.value) {
    event.stopPropagation()
    toggle(node)
  }
}

function rowClass(node, depth) {
  return [
    `matrix-row--level-${node.level}`,
    {
      'is-group': node.level < 3,
      'is-leaf': node.level >= 3,
      'is-selected': node.id === props.selectedRowId,
      'is-empty': isEmptyLeaf(node),
      'is-synthetic': Boolean(node.synthetic),
      'is-partial': isPartial(node),
    },
  ]
}

/** Статья с частично заполненными элементами (объём не рассчитан или пуст корпус) — оранжевая строка. */
function isPartial(node) {
  if (!node || node.level < 3 || node.synthetic) return false
  return node.fillStatus === 'partial' || Number(node.partialElements) > 0
}

function partialTitle(node) {
  if (!isPartial(node)) return ''
  const count = Number(node.partialElements) || 0
  const base = 'В статье есть частично заполненные элементы (объём не рассчитан или не заполнен обязательный параметр «KS_Номер корпуса»); объём частично заполненных элементов не входит в BIM статьи'
  return count ? `${base}: ${fmtInt(count)}` : base
}

function rowTitle(node) {
  if (node.synthetic) {
    return node.hint || 'Элементы из выгруженных моделей, которые не попали ни в одну статью (позицию отчёта)'
  }
  const partial = partialTitle(node)
  return partial ? `${node.label} — ${partial}` : node.label
}

function displayBim(node) {
  if (node.bim === null || node.bim === undefined) return '—'
  return fmtValue(node.bim, 3)
}

function displayElements(node) {
  if (!node.elements) return '—'
  return fmtInt(node.elements)
}

/* ------------------------------------------------------------------ */
/* «Довнос» — ручная корректировка BIM прямо в строке статьи           */
/* ------------------------------------------------------------------ */
function dovnosValue(node) {
  const value = Number(node?.dovnos)
  return Number.isFinite(value) ? Math.round(value * 1000) / 1000 : 0
}

function displayDovnos(node) {
  const value = dovnosValue(node)
  if (!value) return ''
  return fmtValue(value, 3)
}

/** Значение в поле ввода: без группировки разрядов, с запятой как десятичным разделителем. */
function dovnosInputValue(node) {
  const value = dovnosValue(node)
  if (!value) return ''
  return String(value).replace('.', ',')
}

function dovnosInputTitle(node) {
  return (
    'Довнос для статьи «' +
    (node?.label || '') +
    '»: положительное число увеличивает BIM, отрицательное — уменьшает. ' +
    'Enter — сохранить, Esc — отменить.'
  )
}

function dovnosCellTitle(node) {
  const value = dovnosValue(node)
  const parts = []
  if (node?.bimBase !== null && node?.bimBase !== undefined) {
    parts.push(`BIM модели: ${fmtValue(node.bimBase, 3)}`)
  }
  if (value) parts.push(`Довнос: ${fmtValue(value, 3)}`)
  if (parts.length) parts.push(`Итого: ${fmtValue(node?.bim, 3)}`)
  return parts.join(' · ')
}

function dovnosReadTitle(node) {
  if (node?.level >= 3 && !node.synthetic && !props.dovnosEditable) {
    const value = dovnosValue(node)
    if (props.dovnosExternal) {
      return `Довнос из внешнего сервиса: ${value ? fmtValue(value, 3) : '—'}. ` +
        'Источник и расчёт выбираются на странице «Настройки».'
    }
    return `Довнос по всем корпусам (сумма): ${value ? fmtValue(value, 3) : '—'}. ` +
      'Выберите корпус в срезе, чтобы изменить довнос.'
  }
  return ''
}

function onDovnosKeydown(node, event) {
  if (event.key === 'Enter') {
    event.preventDefault()
    event.target.blur()
  } else if (event.key === 'Escape') {
    event.preventDefault()
    event.target.value = dovnosInputValue(node)
    event.target.blur()
  }
}

function onDovnosCommit(node, event) {
  const raw = String(event.target?.value ?? '').trim()
  let value = 0
  if (raw) {
    const parsed = Number(raw.replace(/\s/g, '').replace(',', '.'))
    if (!Number.isFinite(parsed)) {
      event.target.value = dovnosInputValue(node)
      return
    }
    value = Math.round(parsed * 1000) / 1000
  }
  if (value === dovnosValue(node)) {
    event.target.value = dovnosInputValue(node)
    return
  }
  emit('dovnos-change', { pathId: node.pathId, value })
}

function dovnosClass(node) {
  const value = dovnosValue(node)
  return {
    'is-set': value > 0,
    'is-negative': value < 0,
    'is-zero': value === 0,
  }
}
</script>

<template>
  <div class="matrix">
    <div v-if="error" class="matrix__error">
      <Icon name="warning" :size="16" />
      <span class="grow">Не удалось загрузить матрицу: {{ error }}</span>
      <button type="button" class="pbi-btn pbi-btn--sm" @click="emit('retry')">Повторить</button>
    </div>

    <div v-else-if="isEmpty" class="matrix__empty">
      <EmptyState
        icon="table"
        :title="emptyTitle"
        :text="emptyText"
        :action-label="emptyAction"
        @action="emit('empty-action')"
      />
    </div>

    <div v-else ref="scrollEl" class="matrix__scroll">
      <table class="matrix__table">
        <colgroup>
          <col />
          <col class="matrix__col-unit" />
          <col class="matrix__col-bim" />
          <col class="matrix__col-dovnos" />
          <col class="matrix__col-elements" />
        </colgroup>
        <thead>
          <tr>
            <th class="matrix__th-label">
              <button
                type="button"
                class="matrix__sort"
                :class="{ 'is-active': sortKey === 'label' }"
                :title="sortTitle('label')"
                @click="toggleSort('label')"
              >
                Статья
                <span class="matrix__sort-ind">{{ sortIndicator('label') }}</span>
              </button>
              <span class="matrix__th-meta">{{ fmtInt(positionsCount) }} поз.</span>
            </th>
            <th>
              <button
                type="button"
                class="matrix__sort"
                :class="{ 'is-active': sortKey === 'unit' }"
                :title="sortTitle('unit')"
                @click="toggleSort('unit')"
              >
                Ед изм <span class="matrix__sort-ind">{{ sortIndicator('unit') }}</span>
              </button>
            </th>
            <th>
              <button
                type="button"
                class="matrix__sort"
                :class="{ 'is-active': sortKey === 'bim' }"
                :title="sortTitle('bim')"
                @click="toggleSort('bim')"
              >
                BIM <span class="matrix__sort-ind">{{ sortIndicator('bim') }}</span>
              </button>
            </th>
            <th class="matrix__th-dovnos" title="Ручная корректировка: итог BIM = BIM модели + довнос (может быть отрицательным)">
              <button
                type="button"
                class="matrix__sort"
                :class="{ 'is-active': sortKey === 'dovnos' }"
                :title="sortTitle('dovnos')"
                @click="toggleSort('dovnos')"
              >
                Довнос <span class="matrix__sort-ind">{{ sortIndicator('dovnos') }}</span>
              </button>
            </th>
            <th>
              <button
                type="button"
                class="matrix__sort"
                :class="{ 'is-active': sortKey === 'elements' }"
                :title="sortTitle('elements')"
                @click="toggleSort('elements')"
              >
                Кол-во <span class="matrix__sort-ind">{{ sortIndicator('elements') }}</span>
              </button>
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="loading && !visibleRows.length">
            <td colspan="5" class="matrix__loading">
              <span class="pbi-spinner pbi-spinner--sm" /> Загрузка данных отчёта…
            </td>
          </tr>
          <tr
            v-for="item in visibleRows"
            :key="item.node.id"
            :data-row-id="item.node.id"
            class="matrix-row"
            :class="rowClass(item.node, item.depth)"
            :aria-selected="item.node.id === selectedRowId"
            @click="onRowClick(item.node)"
          >
            <td class="matrix-row__label">
              <span class="matrix-row__indent" :style="{ width: 4 + item.depth * 15 + 'px' }" />
              <button
                v-if="item.hasChildren"
                type="button"
                class="matrix-row__toggle"
                :aria-expanded="isExpanded(item.node)"
                :title="isExpanded(item.node) ? 'Свернуть' : 'Развернуть'"
                @click="onToggle(item.node, $event)"
              >
                <Icon
                  name="chevronRight"
                  :size="11"
                  :class="{ 'is-expanded': isExpanded(item.node) }"
                />
              </button>
              <span v-else class="matrix-row__leaf-mark" aria-hidden="true" />
              <span
                class="matrix-row__text"
                :class="{ 'matrix-row__text--toggle': item.hasChildren && !searching }"
                :title="rowTitle(item.node)"
                @click="onTitleClick(item.node, $event)"
              >{{ item.node.label }}</span>
              <span
                v-if="isPartial(item.node)"
                class="matrix-row__partial-dot"
                :title="partialTitle(item.node)"
                aria-label="В статье есть частично заполненные элементы (объём не рассчитан)"
              />
              <button
                v-if="item.node.level >= 3"
                type="button"
                class="matrix-row__elements-btn"
                title="Открыть таблицу «Элементы статьи» для этой строки"
                @click.stop="emit('open-elements', item.node)"
              >
                <Icon name="table" :size="11" />
                <span>Элементы статьи</span>
              </button>
            </td>
            <td class="matrix-row__unit">{{ item.node.unit || '' }}</td>
            <td
              class="matrix-row__bim num"
              :title="item.node.level >= 3 ? dovnosCellTitle(item.node) : ''"
            >{{ displayBim(item.node) }}</td>
            <td
              class="matrix-row__dovnos num"
              :class="dovnosClass(item.node)"
              :data-path-id="item.node.pathId || undefined"
              @click.stop
              @mousedown.stop
            >
              <input
                v-if="item.node.level >= 3 && !item.node.synthetic && dovnosEditable"
                class="matrix-row__dovnos-input num"
                :class="dovnosClass(item.node)"
                type="text"
                inputmode="decimal"
                autocomplete="off"
                spellcheck="false"
                :value="dovnosInputValue(item.node)"
                :placeholder="'—'"
                :title="dovnosInputTitle(item.node)"
                :aria-label="'Довнос для статьи «' + item.node.label + '»'"
                @focus="$event.target.select()"
                @keydown="onDovnosKeydown(item.node, $event)"
                @blur="onDovnosCommit(item.node, $event)"
              />
              <span
                v-else
                class="matrix-row__dovnos-read num"
                :title="dovnosReadTitle(item.node)"
              >{{ displayDovnos(item.node) }}</span>
            </td>
            <td class="matrix-row__elements num">
              {{ displayElements(item.node) }}
            </td>
          </tr>
        </tbody>
        <tfoot>
          <tr class="matrix-total">
            <td class="matrix-total__label">
              <span>Итого</span>
              <span v-if="unitTotalsText" class="matrix-total__units" :title="unitTotalsTitle">
                по единицам: {{ unitTotalsText }}
              </span>
            </td>
            <td />
            <td class="num matrix-total__mix" :title="unitTotalsTitle">—</td>
            <td class="num matrix-total__dovnos" :title="dovnosUnitTotalsTitle">—</td>
            <td class="num">{{ totals.elements ? fmtInt(totals.elements) : '—' }}</td>
          </tr>
        </tfoot>
      </table>
    </div>

    <div v-if="loading && visibleRows.length" class="matrix__loading-overlay">
      <span class="pbi-spinner pbi-spinner--sm" /> Обновление…
    </div>
  </div>
</template>

<style scoped>
.matrix {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.matrix__scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
  scrollbar-gutter: stable;
}

.matrix__table {
  width: 100%;
  border-collapse: separate;
  border-spacing: 0;
  table-layout: fixed;
  font-size: var(--pbi-fs-body);
}

.matrix__col-unit {
  width: 74px;
}

.matrix__col-bim {
  width: 138px;
}

.matrix__col-dovnos {
  width: 104px;
}

.matrix__col-elements {
  width: 96px;
}

.matrix__table th {
  position: sticky;
  top: 0;
  z-index: 3;
  height: 28px;
  padding: 0 10px;
  background: var(--pbi-surface);
  border-bottom: 1px solid var(--pbi-border);
  font-family: var(--pbi-font-semibold);
  font-size: var(--pbi-fs-header);
  font-weight: 600;
  text-align: left;
  color: var(--pbi-fg);
  white-space: nowrap;
}

.matrix__th-label {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.matrix__sort {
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

.matrix__sort:hover {
  color: var(--pbi-accent-dark);
  text-decoration: underline;
  text-underline-offset: 2px;
}

.matrix__sort.is-active {
  color: var(--pbi-accent-dark);
}

.matrix__sort-ind {
  width: 10px;
  font-size: 10px;
  color: var(--pbi-fg-3);
  text-align: center;
  flex: none;
}

.matrix__sort.is-active .matrix__sort-ind {
  color: var(--pbi-accent);
  font-weight: 700;
}

.matrix__th-meta {
  font-family: var(--pbi-font);
  font-size: var(--pbi-fs-label);
  font-weight: 400;
  color: var(--pbi-fg-2);
}

.matrix-row td {
  height: 24px;
  padding: 0 10px;
  border-bottom: 1px solid var(--pbi-grid);
  vertical-align: middle;
  cursor: pointer;
}

.matrix-row:hover td {
  background: var(--pbi-bg);
}

.matrix-row.is-selected td {
  background: var(--pbi-accent-soft);
}

.matrix-row.is-selected td:first-child {
  box-shadow: inset 3px 0 0 var(--pbi-accent);
}

.matrix-row__label {
  display: flex;
  align-items: center;
  min-width: 0;
  overflow: hidden;
}

.matrix-row__indent {
  flex: none;
  display: inline-block;
  height: 1px;
}

.matrix-row__toggle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  margin-right: 2px;
  padding: 0;
  border: none;
  border-radius: 2px;
  background: transparent;
  color: var(--pbi-fg-2);
  flex: none;
}

.matrix-row__toggle:hover {
  background: var(--pbi-border);
  color: var(--pbi-fg);
}

.matrix-row__toggle .pbi-icon {
  transition: transform 0.13s ease;
}

.matrix-row__toggle .pbi-icon.is-expanded {
  transform: rotate(90deg);
}

.matrix-row__leaf-mark {
  width: 6px;
  height: 6px;
  margin: 0 6px 0 4px;
  border-radius: 50%;
  background: var(--pbi-fg-3);
  opacity: 0.55;
  flex: none;
}

.matrix-row__text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}

/* Заголовок статьи с позициями — кликабельная зона сворачивания/разворачивания. */
.matrix-row__text--toggle {
  cursor: pointer;
}

.matrix-row__text--toggle:hover {
  color: var(--pbi-accent-dark);
  text-decoration: underline;
  text-decoration-style: dotted;
  text-underline-offset: 2px;
}

/* Кнопка «Элементы статьи» у листовой строки: открывает drawer по явному действию. */
.matrix-row__elements-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
  margin-left: auto;
  padding: 1px 6px;
  border: 1px solid transparent;
  border-radius: var(--pbi-radius-sm);
  background: transparent;
  color: var(--pbi-fg-2);
  font-size: 10px;
  line-height: 16px;
  white-space: nowrap;
  cursor: pointer;
  opacity: 0.6;
}

.matrix-row:hover .matrix-row__elements-btn,
.matrix-row.is-selected .matrix-row__elements-btn,
.matrix-row__elements-btn:focus-visible {
  opacity: 1;
}

.matrix-row__elements-btn:hover,
.matrix-row__elements-btn:focus-visible {
  border-color: var(--pbi-accent);
  background: var(--pbi-accent-soft);
  color: var(--pbi-accent-dark);
  outline: none;
}

.matrix-row__unit {
  font-size: var(--pbi-fs-small);
  color: var(--pbi-fg-2);
  white-space: nowrap;
}

.matrix-row__bim,
.matrix-row__elements {
  white-space: nowrap;
}

/* «Довнос»: поле прямо в строке статьи; значение — корректировка к BIM модели. */
.matrix-row__dovnos {
  padding: 0 6px !important;
  white-space: nowrap;
}

.matrix-row__dovnos-input {
  width: 100%;
  height: 20px;
  padding: 0 5px;
  border: 1px solid transparent;
  border-radius: 2px;
  background: transparent;
  color: var(--pbi-fg);
  font: inherit;
  font-variant-numeric: tabular-nums;
  text-align: left;
}

.matrix-row__dovnos-input::placeholder {
  color: var(--pbi-fg-3);
  opacity: 0.75;
}

.matrix-row__dovnos-input:hover {
  border-color: var(--pbi-border-strong);
  background: var(--pbi-surface);
}

.matrix-row__dovnos-input:focus {
  outline: none;
  border-color: var(--pbi-accent);
  background: var(--pbi-surface);
  box-shadow: inset 0 0 0 1px var(--pbi-accent-tint);
}

.matrix-row__dovnos-input.is-set {
  color: var(--pbi-accent-dark);
  font-family: var(--pbi-font-semibold);
  font-weight: 600;
}

.matrix-row__dovnos-input.is-negative {
  color: var(--pbi-bad);
}

.matrix-row__dovnos-read {
  color: var(--pbi-fg-2);
  font-size: var(--pbi-fs-small);
  white-space: nowrap;
}

/* уровни иерархии: цвета/насыщенность как в матрице Power BI */
.matrix-row--level-0 td {
  background: rgba(17, 141, 255, 0.09);
  font-family: var(--pbi-font-semibold);
  font-weight: 600;
  color: var(--pbi-accent-dark);
  height: 27px;
}

.matrix-row--level-0:hover td {
  background: rgba(17, 141, 255, 0.16);
}

.matrix-row--level-0.is-selected td {
  background: var(--pbi-accent-soft);
}

.matrix-row--level-0 .matrix-row__leaf-mark {
  background: var(--pbi-accent-dark);
  opacity: 0.9;
}

.matrix-row--level-1 td {
  background: rgba(17, 141, 255, 0.035);
  font-family: var(--pbi-font-semibold);
  font-weight: 600;
  color: var(--pbi-fg);
  height: 25px;
}

.matrix-row--level-2 td {
  font-weight: 600;
  color: var(--pbi-fg);
}

.matrix-row--level-3 td {
  color: var(--pbi-fg);
}

/* Статья, где есть хотя бы один «частично заполненный» элемент, — оранжевая строка.
   Выделение строки (синее) сохраняется поверх подсветки. */
.matrix-row.is-partial td {
  background: rgba(230, 108, 55, 0.16);
}

.matrix-row.is-partial:hover td {
  background: rgba(230, 108, 55, 0.24);
}

.matrix-row.is-partial.is-selected td {
  background: var(--pbi-accent-soft);
}

.matrix-row.is-partial .matrix-row__leaf-mark {
  background: var(--pbi-color-3);
  opacity: 1;
}

.matrix-row__partial-dot {
  width: 6px;
  height: 6px;
  margin-left: 6px;
  border-radius: 50%;
  background: var(--pbi-color-3);
  flex: none;
}

.matrix-row.is-empty .matrix-row__text,
.matrix-row.is-empty .matrix-row__bim {
  color: var(--pbi-fg-3);
}

/* «Элементы без статьи» — не позиция справочника: строка-остаток в конце матрицы. */
.matrix-row.is-synthetic .matrix-row__text {
  color: var(--pbi-fg-2);
  font-style: italic;
}

.matrix-row.is-synthetic .matrix-row__leaf-mark {
  opacity: 0.9;
  background: var(--pbi-fg-2);
}

.matrix-total td {
  position: sticky;
  bottom: 0;
  z-index: 3;
  height: 28px;
  padding: 0 10px;
  background: var(--pbi-bg);
  border-top: 1px solid var(--pbi-border-strong);
  border-bottom: none;
  font-family: var(--pbi-font-semibold);
  font-weight: 600;
  color: var(--pbi-fg);
}

.matrix-total__label {
  padding-left: 10px !important;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.matrix-total__units {
  margin-left: 10px;
  font-family: var(--pbi-font);
  font-size: var(--pbi-fs-label);
  font-weight: 400;
  color: var(--pbi-fg-2);
  font-variant-numeric: tabular-nums;
}

.matrix-total__mix {
  color: var(--pbi-fg-3);
  cursor: help;
}

.matrix-total__dovnos {
  color: var(--pbi-fg-3);
  cursor: help;
}

.matrix__error {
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

.matrix__empty {
  flex: 1;
  min-height: 0;
  display: flex;
}

.matrix__loading {
  padding: 18px 10px;
  color: var(--pbi-fg-2);
  font-size: var(--pbi-fs-body);
}

.matrix__loading-overlay {
  position: absolute;
  top: 32px;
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
