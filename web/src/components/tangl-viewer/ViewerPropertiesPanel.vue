<script setup>
/**
 * Правая панель свойств выбранного элемента (данные приходят из Tangl через MetaManager).
 *
 * Компонент не ходит в сеть: родительский TanglViewer.vue грузит
 * `getElementMetaByNumbers()` и передаёт готовое дерево параметров.
 * Формат строк повторяет облачный вьюер Tangl: «Ключ = значение», вложенные объекты —
 * группы со стрелкой, которую можно раскрыть/свернуть (плюс «Развернуть всё» / «Свернуть всё»).
 *
 * Ширина панели меняется перетаскиванием левой кромки (или стрелками ←/→ при фокусе)
 * и запоминается в localStorage; двойной клик по кромке возвращает авто-ширину.
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import ViewerIcon from './ViewerIcon.vue'
import ViewerPropertyNode from './ViewerPropertyNode.vue'
import {
  EMPTY_PROPERTY_TREE,
  collectGroupPaths,
  filterPropertyTree,
  formatElNum,
} from './viewer-properties.js'

const props = defineProps({
  /** { elNum, localElNum, modelName, guid, name, category, type, id, breadcrumb } */
  element: { type: Object, default: null },
  /** { roots, groups, leaves } — дерево параметров из viewer-properties.js */
  tree: { type: Object, default: () => EMPTY_PROPERTY_TREE },
  loading: { type: Boolean, default: false },
  error: { type: String, default: '' },
  index: { type: Number, default: 0 },
  total: { type: Number, default: 0 },
  /** Panel inside a separate block: fills it, without its own width or resize edge. */
  embedded: { type: Boolean, default: false },
})

const emit = defineEmits(['close', 'prev', 'next', 'retry'])

const query = ref('')
/** Вручную раскрытые пути (по умолчанию раскрыто всё дерево). */
const expanded = ref(new Set())
/** Вручную свёрнутые пути — перекрывают авто-раскрытие при поиске. */
const collapsed = ref(new Set())

const tree = computed(() => (
  Array.isArray(props.tree?.roots) && props.tree.roots.length ? props.tree : EMPTY_PROPERTY_TREE
))
const filtered = computed(() => filterPropertyTree(tree.value, query.value))
const searching = computed(() => filtered.value.active)
const leaves = computed(() => Number(tree.value.leaves) || 0)
const matches = computed(() => (searching.value ? filtered.value.matches : leaves.value))
const hasGroups = computed(() => tree.value.groups.length > 0)

/** Что реально раскрыто сейчас: ручное ∪ найденное поиском, минус ручное сворачивание. */
const openPaths = computed(() => {
  const paths = new Set(expanded.value)
  for (const path of filtered.value.openPaths) paths.add(path)
  for (const path of collapsed.value) paths.delete(path)
  return paths
})

watch(
  () => props.tree,
  (value) => {
    /* Новый элемент — дерево раскрыто целиком, как в облачном вьюере Tangl. */
    expanded.value = new Set(Array.isArray(value?.groups) ? value.groups : [])
    collapsed.value = new Set()
  },
  { immediate: true },
)

watch(() => props.element?.elNum, () => { query.value = '' })
watch(query, () => { collapsed.value = new Set() })

function toggleNode(node) {
  if (!node?.isGroup) return
  const isOpen = openPaths.value.has(node.path)
  const nextExpanded = new Set(expanded.value)
  const nextCollapsed = new Set(collapsed.value)
  if (isOpen) {
    nextExpanded.delete(node.path)
    nextCollapsed.add(node.path)
  } else {
    nextExpanded.add(node.path)
    nextCollapsed.delete(node.path)
  }
  expanded.value = nextExpanded
  collapsed.value = nextCollapsed
}

function expandAll() {
  expanded.value = new Set(tree.value.groups)
  collapsed.value = new Set()
}

function collapseAll() {
  expanded.value = new Set()
  collapsed.value = new Set(collectGroupPaths(filtered.value.roots))
}

const breadcrumbText = computed(() => (props.element?.breadcrumb || []).filter(Boolean).join(' → '))
const total = computed(() => Number(props.total) || 0)
const index = computed(() => Number(props.index) || 0)

/* ------------------------------------------------------------------ */
/* ширина панели: перетаскивание левой кромки                          */
/* ------------------------------------------------------------------ */
const STORAGE_KEY = 'bimcontour:viewer:properties-width'
/** Минимальная ширина панели, px (совпадает с min-width в стилях). */
const MIN_WIDTH = 220
/** Жёсткий максимум ширины, px. */
const MAX_WIDTH = 900
/** Сколько минимум оставить 3D-области при растягивании панели, px. */
const MIN_VIEWER_WIDTH = 160
const KEY_STEP = 24
const KEY_STEP_BIG = 80

const panelEl = ref(null)
const handleEl = ref(null)
/** Ширина в px; `null` — авто-ширина из CSS (clamp). */
const width = ref(readStoredWidth())
const stageWidth = ref(0)
const renderedWidth = ref(0)
const dragging = ref(false)

let resizeObserver = null
let dragStartX = 0
let dragStartWidth = 0
let activePointerId = null
let previousBodyCursor = ''
let previousBodyUserSelect = ''

function readStoredWidth() {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    const parsed = raw === null ? NaN : Number(raw)
    return Number.isFinite(parsed) && parsed >= MIN_WIDTH ? Math.round(parsed) : null
  } catch {
    return null
  }
}

function persistWidth() {
  try {
    if (width.value === null) window.localStorage.removeItem(STORAGE_KEY)
    else window.localStorage.setItem(STORAGE_KEY, String(width.value))
  } catch {
    /* localStorage может быть недоступен */
  }
}

/** Максимальная ширина: панель не должна задавить 3D-область. */
function maxWidthFor(stage = stageWidth.value) {
  if (!stage) return MAX_WIDTH
  return Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, stage - MIN_VIEWER_WIDTH))
}

function clampWidth(value, stage = stageWidth.value) {
  return Math.min(Math.max(Math.round(value), MIN_WIDTH), maxWidthFor(stage))
}

/** Текущая ширина панели в px (авто-ширина берётся из фактической раскладки). */
function currentWidth() {
  if (width.value !== null) return clampWidth(width.value)
  return Math.round(renderedWidth.value) || MIN_WIDTH
}

const effectiveWidth = computed(() => (width.value === null ? null : clampWidth(width.value)))
const panelStyle = computed(() => (
  props.embedded || effectiveWidth.value === null
    ? null
    : {
        width: `${effectiveWidth.value}px`,
        flexBasis: `${effectiveWidth.value}px`,
        maxWidth: 'none',
      }
))
const widthPercent = computed(() => {
  const px = effectiveWidth.value ?? renderedWidth.value
  if (!px || !stageWidth.value) return 0
  return Math.max(0, Math.min(100, Math.round((px / stageWidth.value) * 100)))
})
const widthText = computed(() => {
  const px = effectiveWidth.value ?? (Math.round(renderedWidth.value) || 0)
  return px ? `${px} px (${widthPercent.value}%)` : 'авто'
})
const resizerTitle = computed(() => (
  `Ширина панели свойств: ${widthText.value}. Потяните мышью, стрелки ←/→ — точная настройка `
  + '(Shift — крупнее), двойной клик — сброс'
))

function measure() {
  const panel = panelEl.value
  if (!panel) return
  const stage = panel.parentElement?.getBoundingClientRect().width
  if (stage) stageWidth.value = Math.round(stage)
  const own = panel.getBoundingClientRect().width
  if (own) renderedWidth.value = Math.round(own)
}

function startResize(event) {
  if (event.button !== 0 || dragging.value) return
  dragging.value = true
  activePointerId = event.pointerId
  dragStartX = event.clientX
  dragStartWidth = currentWidth()
  /* Авто-ширину фиксируем в px от текущей раскладки, чтобы тянуть от неё. */
  if (width.value === null) width.value = dragStartWidth
  previousBodyCursor = document.body.style.cursor
  previousBodyUserSelect = document.body.style.userSelect
  document.body.style.cursor = 'col-resize'
  document.body.style.userSelect = 'none'
  try {
    handleEl.value?.setPointerCapture(event.pointerId)
  } catch {
    /* указатель мог уже уйти с элемента */
  }
  window.addEventListener('pointermove', onPointerMove)
  window.addEventListener('pointerup', onPointerUp)
  window.addEventListener('pointercancel', onPointerUp)
  event.preventDefault()
}

function onPointerMove(event) {
  if (!dragging.value) return
  if (activePointerId !== null && event.pointerId !== activePointerId) return
  /* Кромка панели слева: тянем влево — панель шире. */
  width.value = clampWidth(dragStartWidth + (dragStartX - event.clientX))
}

function onPointerUp(event) {
  if (!dragging.value) return
  if (event && activePointerId !== null && event.pointerId !== activePointerId) return
  stopDrag()
  persistWidth()
}

function stopDrag() {
  dragging.value = false
  activePointerId = null
  window.removeEventListener('pointermove', onPointerMove)
  window.removeEventListener('pointerup', onPointerUp)
  window.removeEventListener('pointercancel', onPointerUp)
  document.body.style.cursor = previousBodyCursor
  document.body.style.userSelect = previousBodyUserSelect
  previousBodyCursor = ''
  previousBodyUserSelect = ''
}

/* Указатель отпустили за пределами окна — браузер снимает захват; прекращаем протяжку. */
function onLostPointerCapture() {
  if (!dragging.value) return
  stopDrag()
  persistWidth()
}

function onKeydown(event) {
  const step = event.shiftKey ? KEY_STEP_BIG : KEY_STEP
  const base = currentWidth()
  let next = base
  if (event.key === 'ArrowLeft') next = base + step
  else if (event.key === 'ArrowRight') next = base - step
  else if (event.key === 'Home') {
    event.preventDefault()
    resetWidth()
    return
  } else if (event.key === 'End') next = maxWidthFor()
  else return
  event.preventDefault()
  width.value = clampWidth(next)
  persistWidth()
}

/** Двойной клик / Home — вернуть авто-ширину и забыть сохранённую. */
function resetWidth() {
  width.value = null
  persistWidth()
  measure()
}

onMounted(() => {
  measure()
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => measure())
    if (panelEl.value) resizeObserver.observe(panelEl.value)
    if (panelEl.value?.parentElement) resizeObserver.observe(panelEl.value.parentElement)
  } else {
    window.addEventListener('resize', measure)
  }
})

onBeforeUnmount(() => {
  stopDrag()
  resizeObserver?.disconnect()
  resizeObserver = null
  window.removeEventListener('resize', measure)
})
</script>

<template>
  <aside
    ref="panelEl"
    class="props-panel"
    :class="{ 'is-resizing': dragging, 'is-embedded': embedded }"
    :style="panelStyle"
    aria-label="Свойства элемента"
  >
    <div
      v-if="!embedded"
      ref="handleEl"
      class="props-panel__resizer"
      role="separator"
      aria-orientation="vertical"
      aria-label="Ширина панели свойств"
      aria-valuemin="0"
      aria-valuemax="100"
      :aria-valuenow="widthPercent"
      :aria-valuetext="resizerTitle"
      tabindex="0"
      :title="resizerTitle"
      @pointerdown="startResize"
      @lostpointercapture="onLostPointerCapture"
      @keydown="onKeydown"
      @dblclick="resetWidth"
    />

    <header class="props-panel__head">
      <ViewerIcon name="properties" :size="14" />
      <strong class="props-panel__title">Свойства элемента</strong>

      <div v-if="total > 1" class="props-panel__stepper" aria-label="Переключение выбранных элементов">
        <button
          type="button"
          class="props-panel__step"
          title="Предыдущий выбранный элемент"
          aria-label="Предыдущий выбранный элемент"
          :disabled="index <= 0"
          @click="emit('prev')"
        >
          <ViewerIcon name="chevron-left" :size="12" />
        </button>
        <span class="props-panel__counter">{{ index + 1 }} / {{ total }}</span>
        <button
          type="button"
          class="props-panel__step"
          title="Следующий выбранный элемент"
          aria-label="Следующий выбранный элемент"
          :disabled="index >= total - 1"
          @click="emit('next')"
        >
          <ViewerIcon name="chevron-right" :size="12" />
        </button>
      </div>

      <button
        type="button"
        class="props-panel__close"
        :title="embedded ? 'Свернуть блок свойств к ближайшей границе экрана' : 'Закрыть свойства элемента'"
        :aria-label="embedded ? 'Свернуть свойства элемента' : 'Закрыть свойства элемента'"
        data-collapsible-trigger
        @click="emit('close')"
      >
        <ViewerIcon :name="embedded ? 'chevron-right' : 'close'" :size="14" />
      </button>
    </header>

    <div class="props-panel__body">
      <div v-if="loading" class="props-panel__state">
        <span class="props-panel__spinner" />
        <span>Загрузка параметров из Tangl…</span>
      </div>

      <div v-else-if="error" class="props-panel__state props-panel__state--error">
        <span class="props-panel__error-text">{{ error }}</span>
        <button type="button" class="props-panel__retry" @click="emit('retry')">Повторить</button>
      </div>

      <div v-else-if="!element" class="props-panel__state props-panel__state--empty">
        <ViewerIcon name="properties" :size="28" />
        <p>Выберите элемент в 3D или строку матрицы — параметры из Tangl появятся здесь.</p>
      </div>

      <template v-else>
        <section class="props-summary">
          <div class="props-summary__name" :title="breadcrumbText || element.name">{{ element.name || element.type || 'Элемент' }}</div>
          <div class="props-summary__tags">
            <span v-if="element.category" class="props-tag">{{ element.category }}</span>
            <span
              v-if="element.type && element.type !== element.category && element.type !== element.name"
              class="props-tag"
            >{{ element.type }}</span>
            <span v-if="element.id" class="props-tag props-tag--id">id {{ element.id }}</span>
            <span class="props-tag props-tag--elnum" :title="`ElNum в нумерации getTable: ${formatElNum(element.localElNum)}`">
              ElNum {{ formatElNum(element.localElNum) }}
            </span>
          </div>
        </section>

        <div class="props-search">
          <input
            v-model="query"
            type="search"
            class="props-search__input"
            placeholder="Найти параметр"
            aria-label="Найти параметр"
            spellcheck="false"
          />
          <span class="props-search__count" :title="`Найдено ${matches} из ${leaves}`">
            {{ matches }}<template v-if="searching"> / {{ leaves }}</template>
          </span>
        </div>

        <div v-if="!tree.roots.length" class="props-empty">
          Tangl не вернул параметры для этого элемента.
        </div>
        <div v-else-if="!filtered.roots.length" class="props-empty">
          Параметры не найдены.
        </div>
        <template v-else>
          <div class="props-actions">
            <button
              type="button"
              class="props-action"
              title="Раскрыть все группы параметров"
              :disabled="!hasGroups"
              @click="expandAll"
            >
              Развернуть всё
            </button>
            <button
              type="button"
              class="props-action"
              title="Свернуть все группы параметров"
              :disabled="!hasGroups"
              @click="collapseAll"
            >
              Свернуть всё
            </button>
          </div>

          <div class="props-tree" role="tree" aria-label="Параметры элемента">
            <ViewerPropertyNode
              v-for="node in filtered.roots"
              :key="node.path"
              :node="node"
              :depth="0"
              :open-paths="openPaths"
              @toggle="toggleNode"
            />
          </div>
        </template>
      </template>
    </div>
  </aside>
</template>

<style scoped>
.props-panel {
  position: relative;
  flex: 0 0 clamp(230px, 32%, 310px);
  display: flex;
  flex-direction: column;
  min-width: 220px;
  max-width: none;
  min-height: 0;
  height: 100%;
  overflow: hidden;
  border-left: 1px solid var(--pbi-border, #e1dfdd);
  background: var(--pbi-surface, #ffffff);
  color: var(--pbi-fg, #201f1e);
  font-family: var(--pbi-font, 'Segoe UI', system-ui, sans-serif);
  /* v2.2: шрифт панели на 1px крупнее прежнего (11 → 12) */
  font-size: 12px;
  box-sizing: border-box;
}

.props-panel.is-embedded {
  flex: 1 1 auto;
  width: 100%;
  min-width: 0;
  height: auto;
  border-left: 0;
}

/* Кромка для изменения ширины: узкая полоса поверх левой границы панели. */
.props-panel__resizer {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 0;
  z-index: 6;
  width: 7px;
  cursor: col-resize;
  touch-action: none;
  outline: none;
}

.props-panel__resizer::before {
  content: '';
  position: absolute;
  top: 0;
  bottom: 0;
  left: 0;
  width: 2px;
  background: var(--pbi-border, #e1dfdd);
  transition:
    width 0.12s ease,
    background-color 0.12s ease;
}

.props-panel__resizer:hover {
  background: rgba(17, 141, 255, 0.06);
}

.props-panel__resizer:hover::before,
.props-panel__resizer:focus-visible::before,
.props-panel.is-resizing .props-panel__resizer::before {
  width: 3px;
  background: var(--pbi-accent, #118dff);
}

.props-panel__head {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 0 0 auto;
  min-height: 30px;
  padding: 4px 6px 4px 9px;
  border-bottom: 1px solid var(--pbi-border, #e1dfdd);
  background: var(--pbi-surface-alt, #faf9f8);
  color: var(--pbi-fg-2, #605e5c);
}

.props-panel__title {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--pbi-fg, #201f1e);
  font-weight: 600;
}

.props-panel__stepper {
  display: flex;
  align-items: center;
  gap: 2px;
  flex: 0 0 auto;
}

.props-panel__counter {
  min-width: 34px;
  text-align: center;
  color: var(--pbi-fg-2, #605e5c);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.props-panel__step,
.props-panel__close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 2px;
  background: transparent;
  color: var(--pbi-fg-2, #605e5c);
  cursor: pointer;
}

.props-panel__step:hover:not(:disabled),
.props-panel__close:hover {
  border-color: var(--pbi-border-strong, #c8c6c4);
  color: var(--pbi-fg, #201f1e);
}

.props-panel__step:disabled {
  opacity: 0.35;
  cursor: default;
}

.props-panel__body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
}

.props-panel__state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  min-height: 180px;
  padding: 20px 16px;
  text-align: center;
  color: var(--pbi-fg-2, #605e5c);
  line-height: 1.45;
}

.props-panel__state--empty p {
  margin: 0;
  max-width: 220px;
  color: var(--pbi-fg-3, #8a8886);
}

.props-panel__state--error {
  color: #8a2c38;
}

.props-panel__error-text {
  max-width: 240px;
  overflow-wrap: anywhere;
}

.props-panel__retry {
  height: 22px;
  padding: 0 8px;
  border: 1px solid var(--pbi-border-strong, #c8c6c4);
  border-radius: 2px;
  background: var(--pbi-surface, #ffffff);
  color: var(--pbi-fg, #201f1e);
  font: inherit;
  cursor: pointer;
}

.props-panel__spinner {
  width: 18px;
  height: 18px;
  border: 2px solid #d7d5d3;
  border-top-color: var(--pbi-accent, #118dff);
  border-radius: 50%;
  animation: props-spin 0.9s linear infinite;
}

@keyframes props-spin {
  to { transform: rotate(360deg); }
}

.props-summary {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 6px 8px;
  border-bottom: 1px solid var(--pbi-border, #e1dfdd);
  background: var(--pbi-accent-tint, rgba(17, 141, 255, 0.08));
}

.props-summary__name {
  color: var(--pbi-fg, #201f1e);
  font-size: 14px;
  font-weight: 600;
  line-height: 1.25;
  overflow-wrap: anywhere;
}

.props-summary__tags {
  display: flex;
  flex-wrap: wrap;
  gap: 3px;
}

.props-tag {
  display: inline-flex;
  align-items: center;
  max-width: 100%;
  padding: 1px 5px;
  border: 1px solid var(--pbi-border, #e1dfdd);
  border-radius: 999px;
  background: var(--pbi-surface, #ffffff);
  color: var(--pbi-fg-2, #605e5c);
  font-size: 11px;
  line-height: 1.4;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.props-tag--id {
  color: var(--pbi-accent-dark, #12239e);
  border-color: rgba(17, 141, 255, 0.35);
}

.props-tag--elnum {
  color: var(--pbi-fg-3, #8a8886);
  font-variant-numeric: tabular-nums;
}

.props-search {
  position: sticky;
  top: 0;
  z-index: 2;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 8px;
  border-bottom: 1px solid var(--pbi-border, #e1dfdd);
  background: var(--pbi-surface, #ffffff);
}

.props-search__input {
  flex: 1 1 auto;
  min-width: 0;
  height: 22px;
  padding: 0 6px;
  border: 1px solid var(--pbi-border-strong, #c8c6c4);
  border-radius: 2px;
  background: var(--pbi-surface, #ffffff);
  color: var(--pbi-fg, #201f1e);
  font: inherit;
  font-size: 12px;
}

.props-search__input:focus {
  outline: 1px solid var(--pbi-accent, #118dff);
  outline-offset: 0;
}

.props-search__count {
  flex: 0 0 auto;
  color: var(--pbi-fg-3, #8a8886);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.props-empty {
  padding: 16px 10px;
  text-align: center;
  color: var(--pbi-fg-3, #8a8886);
  line-height: 1.45;
}

.props-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 4px 8px 5px;
  border-bottom: 1px solid var(--pbi-border, #e1dfdd);
  background: var(--pbi-surface-alt, #faf9f8);
}

.props-action {
  height: 21px;
  padding: 0 6px;
  border: 1px solid var(--pbi-border-strong, #c8c6c4);
  border-radius: 2px;
  background: var(--pbi-surface, #ffffff);
  color: var(--pbi-fg-2, #605e5c);
  font: inherit;
  font-size: 11px;
  line-height: 1;
  cursor: pointer;
}

.props-action:hover:not(:disabled) {
  border-color: var(--pbi-accent, #118dff);
  color: var(--pbi-fg, #201f1e);
}

.props-action:disabled {
  opacity: 0.45;
  cursor: default;
}

.props-tree {
  display: flex;
  flex-direction: column;
  padding-bottom: 8px;
}
</style>
