<script setup>
/**
 * Таблица-дерево детальных листов (Монолит / Фасад / Двери).
 * Строки и колонки приходят с API: узлы { id, label, values, children, select? }.
 * Сворачивание/разворачивание, поиск по подписям, клик по строке → select(node, path),
 * итоги из `totals` (или сумма корней), состояния загрузки/ошибки/пусто.
 */
import { computed, nextTick, ref, watch } from 'vue'

import { countLeaves, countNodes, formatCell, nodeCellValue } from '@/components/semantic/detailUtils'
import { fmtCount } from '@/utils/format'
import EmptyState from '@/components/common/EmptyState.vue'
import Icon from '@/components/common/Icon.vue'

const props = defineProps({
  title: { type: String, default: '' },
  badge: { type: String, default: '' },
  rows: { type: Array, default: () => [] },
  columns: { type: Array, default: () => [] },
  totals: { type: Object, default: null },
  loading: { type: Boolean, default: false },
  error: { type: String, default: '' },
  selectedRowId: { type: [String, Number], default: null },
  emptyTitle: { type: String, default: 'Нет данных' },
  emptyText: { type: String, default: '' },
  searchPlaceholder: { type: String, default: 'Поиск по дереву' },
  showTotals: { type: Boolean, default: true },
})

const emit = defineEmits(['select', 'retry', 'clear'])

const scrollEl = ref(null)
const search = ref('')
const expanded = ref(new Set())

/* ---------------------------------------------------------------- */
/* раскрытие/сворачивание                                            */
/* ---------------------------------------------------------------- */
const DEFAULT_EXPAND_LIMIT = 1500

function isParent(node) {
  return Boolean(node?.children?.length)
}

function allParentIds(nodes) {
  const ids = new Set()
  const walk = (list) => {
    for (const node of list || []) {
      if (isParent(node)) ids.add(node.id)
      if (node?.children?.length) walk(node.children)
    }
  }
  walk(nodes)
  return ids
}

/** По умолчанию раскрываем всё, если строк немного; иначе — только верхние уровни. */
function defaultExpanded(rows) {
  const result = new Set()
  const total = countNodes(rows)
  const walk = (nodes, depth) => {
    for (const node of nodes || []) {
      if (!isParent(node)) continue
      if (total <= DEFAULT_EXPAND_LIMIT || depth <= 1) result.add(node.id)
      walk(node.children, depth + 1)
    }
  }
  walk(rows, 0)
  return result
}

watch(
  () => props.rows,
  (rows) => {
    const list = Array.isArray(rows) ? rows : []
    const parents = allParentIds(list)
    const kept = new Set([...expanded.value].filter((id) => parents.has(id)))
    expanded.value = kept.size ? kept : defaultExpanded(list)
    if (!list.length) search.value = ''
  },
  { immediate: true },
)

const needle = computed(() => search.value.trim().toLowerCase())
const searching = computed(() => needle.value.length > 0)

function isExpanded(node) {
  return searching.value || expanded.value.has(node.id)
}

function toggle(node) {
  const next = new Set(expanded.value)
  if (next.has(node.id)) next.delete(node.id)
  else next.add(node.id)
  expanded.value = next
}

function expandAll() {
  expanded.value = allParentIds(props.rows)
}

function collapseAll() {
  search.value = ''
  expanded.value = new Set()
}

function onSearchInput(event) {
  search.value = event.target.value
}

function resetSearch() {
  search.value = ''
}

/* ---------------------------------------------------------------- */
/* поиск (по подписи и подписям предков)                             */
/* ---------------------------------------------------------------- */
function matches(node) {
  if (!searching.value) return true
  return String(node?.label ?? '').toLowerCase().includes(needle.value)
}

function filterNode(node, force) {
  const selfMatch = matches(node)
  const includeAll = force || selfMatch
  const children = isParent(node)
    ? node.children.map((child) => filterNode(child, includeAll)).filter(Boolean)
    : node.children
  if (includeAll) return { ...node, children }
  return children && children.length ? { ...node, children } : null
}

const filteredRows = computed(() => {
  const rows = props.rows || []
  if (!searching.value) return rows
  return rows.map((node) => filterNode(node, false)).filter(Boolean)
})

const visibleRows = computed(() => {
  const result = []
  const walk = (node, depth, ancestors) => {
    const hasChildren = isParent(node)
    const path = [...ancestors, node.label]
    result.push({ node, depth, hasChildren, path })
    if (hasChildren && (searching.value || expanded.value.has(node.id))) {
      for (const child of node.children) walk(child, depth + 1, path)
    }
  }
  for (const node of filteredRows.value) walk(node, 0, [])
  return result
})

const leafCount = computed(() => countLeaves(props.rows))
const badgeText = computed(() =>
  props.badge || (leafCount.value ? fmtCount(leafCount.value, 'строка', 'строки', 'строк') : ''),
)

/* ---------------------------------------------------------------- */
/* итоги                                                             */
/* ---------------------------------------------------------------- */
const hasTotals = computed(() => {
  if (!props.showTotals || !props.totals || typeof props.totals !== 'object') return false
  return (props.columns || []).some((col) => Object.prototype.hasOwnProperty.call(props.totals, col.key))
})

function totalCell(col) {
  if (!props.totals || !Object.prototype.hasOwnProperty.call(props.totals, col.key)) return '—'
  const value = props.totals[col.key]
  if (value === null || value === undefined) return '—'
  return formatCell(value, col)
}

/* ---------------------------------------------------------------- */
/* ячейки и строки                                                   */
/* ---------------------------------------------------------------- */
function cellText(node, col) {
  return formatCell(nodeCellValue(node, col), col)
}

function cellTitle(node, col) {
  const text = cellText(node, col)
  return text === '—' ? '' : text
}

function isNumericColumn(col) {
  return (col?.kind || 'num') === 'num'
}

function isSelected(node) {
  return props.selectedRowId !== null && props.selectedRowId !== undefined && node.id === props.selectedRowId
}

function rowClass(item) {
  const depth = Math.min(item.depth, 4)
  return [
    `detail-row--depth-${depth}`,
    {
      'is-group': item.hasChildren,
      'is-leaf': !item.hasChildren,
      'is-selected': isSelected(item.node),
    },
  ]
}

function onRowClick(item, event) {
  // Клик по кнопке-стрелке обрабатывается отдельно и не выбирает строку.
  if (event?.target?.closest?.('.detail-row__toggle')) return
  emit('select', item.node, item.path)
}

function onToggle(node, event) {
  event.stopPropagation()
  toggle(node)
}

/* Выбранная строка (в т.ч. по клику из плана) должна попасть в видимую область. */
function cssEscape(value) {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(value)
  return String(value).replace(/["\\]/g, '\\$&')
}

watch(
  () => props.selectedRowId,
  async (rowId) => {
    if (rowId === null || rowId === undefined || rowId === '') return
    function findParents(nodes, parents = []) {
      for (const node of nodes) {
        if (node.id === rowId) return parents
        const result = node.children?.length ? findParents(node.children, [...parents, node.id]) : null
        if (result) return result
      }
      return null
    }
    const parents = findParents(props.rows)
    if (parents) expanded.value = new Set([...expanded.value, ...parents])
    await nextTick()
    const element = scrollEl.value?.querySelector(`tr[data-row-id="${cssEscape(String(rowId))}"]`)
    // center: выбранная строка не прячется под липкими шапкой/итогами таблицы
    element?.scrollIntoView({ block: 'center' })
  },
)

/* ---------------------------------------------------------------- */
/* пустые состояния                                                  */
/* ---------------------------------------------------------------- */
const showEmpty = computed(() => !props.loading && !props.error && !visibleRows.value.length)
const emptyTitle = computed(() => {
  if (searching.value) return 'Ничего не найдено'
  return props.emptyTitle
})
const emptyText = computed(() => {
  if (searching.value) return `По запросу «${search.value.trim()}» строк нет. Измените запрос или сбросьте поиск.`
  return props.emptyText
})
const emptyAction = computed(() => (searching.value ? 'Сбросить поиск' : ''))

function onEmptyAction() {
  if (searching.value) {
    search.value = ''
    return
  }
  emit('retry')
}

const colSpan = computed(() => (props.columns?.length || 0) + 1)

defineExpose({ expandAll, collapseAll, resetSearch })
</script>

<template>
  <section class="pbi-card detail-table">
    <header class="pbi-card__header detail-table__header">
      <span class="pbi-card__title">{{ title }}</span>
      <span v-if="badgeText" class="pbi-badge pbi-badge--muted">{{ badgeText }}</span>
      <span class="pbi-card__spacer" />
      <input
        class="pbi-input pbi-input--search detail-table__search"
        :placeholder="searchPlaceholder"
        :value="search"
        aria-label="Поиск по строкам"
        @input="onSearchInput"
      />
      <button
        type="button"
        class="pbi-btn pbi-btn--sm"
        title="Развернуть все уровни"
        @click="expandAll"
      >
        <Icon name="expandAll" :size="12" />
        Развернуть
      </button>
      <button
        type="button"
        class="pbi-btn pbi-btn--sm"
        title="Свернуть все уровни"
        @click="collapseAll"
      >
        <Icon name="collapseAll" :size="12" />
        Свернуть
      </button>
    </header>

    <div v-if="error" class="detail-table__error" role="alert">
      <Icon name="warning" :size="16" />
      <span class="grow">Не удалось загрузить данные: {{ error }}</span>
      <button type="button" class="pbi-btn pbi-btn--sm" @click="emit('retry')">Повторить</button>
    </div>

    <div v-else-if="showEmpty" class="detail-table__empty">
      <EmptyState
        icon="table"
        :title="emptyTitle"
        :text="emptyText"
        :action-label="emptyAction"
        @action="onEmptyAction"
      />
    </div>

    <div v-else ref="scrollEl" class="detail-table__scroll" @click.self="emit('clear')">
      <table class="detail-table__table">
        <colgroup>
          <col />
          <col
            v-for="col in columns"
            :key="col.key"
            :style="{ width: isNumericColumn(col) ? '124px' : '140px' }"
          />
        </colgroup>
        <thead>
          <tr>
            <th class="detail-table__th-label">Наименование</th>
            <th
              v-for="col in columns"
              :key="col.key"
              :title="col.label"
            >{{ col.label }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="loading && !visibleRows.length">
            <td :colspan="colSpan" class="detail-table__loading">
              <span class="pbi-spinner pbi-spinner--sm" /> Загрузка данных листа…
            </td>
          </tr>
          <tr
            v-for="item in visibleRows"
            :key="item.node.id"
            :data-row-id="item.node.id"
            class="detail-row"
            :class="rowClass(item)"
            :aria-selected="isSelected(item.node)"
            @click="onRowClick(item, $event)"
          >
            <td class="detail-row__label">
              <span class="detail-row__indent" :style="{ width: 4 + item.depth * 15 + 'px' }" />
              <button
                v-if="item.hasChildren"
                type="button"
                class="detail-row__toggle"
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
              <span v-else class="detail-row__leaf-mark" aria-hidden="true" />
              <span class="detail-row__text" :title="item.node.label">{{ item.node.label }}</span>
            </td>
            <td
              v-for="col in columns"
              :key="col.key"
              class="detail-row__value num"
              :title="cellTitle(item.node, col)"
            >{{ cellText(item.node, col) }}</td>
          </tr>
        </tbody>
        <tfoot v-if="hasTotals">
          <tr class="detail-total">
            <td class="detail-total__label">Итого</td>
            <td
              v-for="col in columns"
              :key="col.key"
              class="num"
            >{{ totalCell(col) }}</td>
          </tr>
        </tfoot>
      </table>
    </div>

    <div v-if="loading && visibleRows.length" class="detail-table__overlay">
      <span class="pbi-spinner pbi-spinner--sm" /> Обновление…
    </div>
  </section>
</template>

<style scoped>
.detail-table {
  position: relative;
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

.detail-table__header {
  flex-wrap: wrap;
  row-gap: 4px;
  min-height: 32px;
  height: auto;
}

.detail-table__search {
  width: 170px;
  height: 24px;
  font-size: var(--pbi-fs-small);
}

.detail-table__scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
  scrollbar-gutter: stable;
}

.detail-table__table {
  width: 100%;
  border-collapse: separate;
  border-spacing: 0;
  table-layout: fixed;
  font-size: var(--pbi-fs-body);
}

.detail-table__table th {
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
  overflow: hidden;
  text-overflow: ellipsis;
}

.detail-row td {
  height: 24px;
  padding: 0 10px;
  border-bottom: 1px solid var(--pbi-grid);
  vertical-align: middle;
  cursor: pointer;
}

.detail-row:hover td {
  background: var(--pbi-bg);
}

.detail-row.is-selected td {
  background: var(--pbi-accent-soft);
}

.detail-row.is-selected td:first-child {
  box-shadow: inset 3px 0 0 var(--pbi-accent);
}

.detail-row__label {
  display: flex;
  align-items: center;
  min-width: 0;
  overflow: hidden;
}

.detail-row__indent {
  flex: none;
  display: inline-block;
  height: 1px;
}

.detail-row__toggle {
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

.detail-row__toggle:hover {
  background: var(--pbi-border);
  color: var(--pbi-fg);
}

.detail-row__toggle .pbi-icon {
  transition: transform 0.13s ease;
}

.detail-row__toggle .pbi-icon.is-expanded {
  transform: rotate(90deg);
}

.detail-row__leaf-mark {
  width: 6px;
  height: 6px;
  margin: 0 6px 0 4px;
  border-radius: 50%;
  background: var(--pbi-fg-3);
  opacity: 0.55;
  flex: none;
}

.detail-row__text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}

.detail-row__value {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* Уровни иерархии: плотность и цвет как в матрице Power BI. */
.detail-row--depth-0 td {
  background: rgba(17, 141, 255, 0.09);
  font-family: var(--pbi-font-semibold);
  font-weight: 600;
  color: var(--pbi-accent-dark);
  height: 27px;
}

.detail-row--depth-0:hover td {
  background: rgba(17, 141, 255, 0.16);
}

.detail-row--depth-0.is-selected td {
  background: var(--pbi-accent-soft);
}

.detail-row--depth-0 .detail-row__leaf-mark {
  background: var(--pbi-accent-dark);
  opacity: 0.9;
}

.detail-row--depth-1 td {
  background: rgba(17, 141, 255, 0.035);
  font-family: var(--pbi-font-semibold);
  font-weight: 600;
  color: var(--pbi-fg);
  height: 25px;
}

.detail-row--depth-1.is-selected td {
  background: var(--pbi-accent-soft);
}

.detail-row--depth-2 td {
  font-weight: 600;
  color: var(--pbi-fg);
}

.detail-row--depth-2.is-selected td,
.detail-row--depth-3.is-selected td,
.detail-row--depth-4.is-selected td {
  background: var(--pbi-accent-soft);
}

.detail-total td {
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
  white-space: nowrap;
}

.detail-total__label {
  padding-left: 10px !important;
}

.detail-table__loading {
  padding: 18px 10px !important;
  color: var(--pbi-fg-2);
  cursor: default;
}

.detail-table__error {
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

.detail-table__empty {
  flex: 1;
  min-height: 0;
  display: flex;
}

.detail-table__overlay {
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
