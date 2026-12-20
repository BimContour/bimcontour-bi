<script setup>
/**
 * Две панели друг под другом с перетаскиваемой горизонтальной границей.
 * Используется в отчёте, где 3D-вьюер и план этажа стоят в одной колонке:
 * границу можно тянуть вверх/вниз, чтобы увеличить план или вьюер.
 *
 * Пропорция (доля верхней панели) хранится в localStorage и переживает
 * перезагрузку/переключение листов. Клавиши ↑/↓ — точная настройка,
 * Home — сброс, End — максимум верхней панели, двойной клик — сброс.
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'

const props = defineProps({
  /** Ключ localStorage; пустой — высота не сохраняется. */
  storageKey: { type: String, default: '' },
  /** Доля высоты верхней панели (0..1), когда сохранённой высоты ещё нет. */
  defaultRatio: { type: Number, default: 0.4 },
  /** Минимальная высота верхней панели, px. */
  minFirst: { type: Number, default: 160 },
  /** Минимальная высота нижней панели, px. */
  minSecond: { type: Number, default: 200 },
  /** Подпись разделителя для скринридеров и подсказки. */
  label: { type: String, default: 'Горизонтальный разделитель панелей' },
})

const HANDLE_SIZE = 11
const RATIO_FLOOR = 0.15
const RATIO_CEIL = 0.85
const KEY_STEP = 24
const KEY_STEP_BIG = 80
const PERSIST_DELAY = 200

const rootEl = ref(null)
const handleEl = ref(null)
const containerHeight = ref(0)
const dragging = ref(false)
const ratio = ref(readRatio())

let resizeObserver = null
let persistTimer = null
let dragStartY = 0
let dragStartSize = 0
let activePointerId = null
let previousBodyCursor = ''
let previousBodyUserSelect = ''

function clampRatio(value) {
  if (!Number.isFinite(value)) return props.defaultRatio
  return Math.min(RATIO_CEIL, Math.max(RATIO_FLOOR, value))
}

function readRatio() {
  if (!props.storageKey) return clampRatio(props.defaultRatio)
  try {
    const raw = window.localStorage.getItem(props.storageKey)
    const parsed = raw === null ? NaN : Number(raw)
    return Number.isFinite(parsed) ? clampRatio(parsed) : clampRatio(props.defaultRatio)
  } catch {
    return clampRatio(props.defaultRatio)
  }
}

function persistRatio() {
  if (!props.storageKey) return
  try {
    window.localStorage.setItem(props.storageKey, String(ratio.value))
  } catch {
    /* localStorage может быть недоступен */
  }
}

function schedulePersist() {
  if (!props.storageKey) return
  clearTimeout(persistTimer)
  persistTimer = setTimeout(() => {
    persistTimer = null
    persistRatio()
  }, PERSIST_DELAY)
}

function flushPersist() {
  if (persistTimer === null) return
  clearTimeout(persistTimer)
  persistTimer = null
  persistRatio()
}

/** Высота верхней панели в px с учётом минимальных высот обеих панелей. */
function clampSize(size, total = containerHeight.value) {
  if (!total) return Math.round(size)
  const min = props.minFirst
  const max = Math.max(min, total - HANDLE_SIZE - props.minSecond)
  return Math.min(Math.max(Math.round(size), min), max)
}

const firstSize = computed(() =>
  containerHeight.value ? clampSize(containerHeight.value * ratio.value) : 0,
)

const percent = computed(() => {
  const total = containerHeight.value
  if (!total || !firstSize.value) return Math.round(ratio.value * 100)
  return Math.round((firstSize.value / total) * 100)
})

const rootStyle = computed(() => ({
  '--rows-split-top': firstSize.value
    ? `${firstSize.value}px`
    : `${clampRatio(ratio.value) * 100}%`,
}))

const handleTitle = computed(
  () =>
    `${props.label}: ${percent.value}% / ${100 - percent.value}%. Перетащите мышью, стрелки ↑/↓ — точная настройка, двойной клик — сбросить`,
)

function measure() {
  const height = rootEl.value?.getBoundingClientRect().height
  if (height) containerHeight.value = Math.round(height)
}

function setContainerHeight(height) {
  if (!height || height === containerHeight.value) return
  containerHeight.value = height
}

function startDrag(event) {
  if (event.button !== 0 || dragging.value) return
  dragging.value = true
  activePointerId = event.pointerId
  dragStartY = event.clientY
  dragStartSize = firstSize.value || Math.round(containerHeight.value * ratio.value)
  previousBodyCursor = document.body.style.cursor
  previousBodyUserSelect = document.body.style.userSelect
  document.body.style.cursor = 'row-resize'
  document.body.style.userSelect = 'none'
  try {
    handleEl.value?.setPointerCapture(event.pointerId)
  } catch {
    /* указатель мог уже уйти с элемента */
  }
  window.addEventListener('pointermove', onPointerMove)
  window.addEventListener('pointerup', onPointerUp)
  window.addEventListener('pointercancel', onPointerUp)
}

function onPointerMove(event) {
  if (!dragging.value) return
  if (activePointerId !== null && event.pointerId !== activePointerId) return
  const total = containerHeight.value
  if (!total) return
  const size = clampSize(dragStartSize + (event.clientY - dragStartY))
  ratio.value = clampRatio(size / total)
}

function onPointerUp(event) {
  if (!dragging.value) return
  if (event && activePointerId !== null && event.pointerId !== activePointerId) return
  stopDrag()
  persistRatio()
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

function onLostPointerCapture() {
  if (!dragging.value) return
  stopDrag()
  persistRatio()
}

function onKeydown(event) {
  const total = containerHeight.value
  if (!total) return
  const step = event.shiftKey ? KEY_STEP_BIG : KEY_STEP
  let next = firstSize.value
  if (event.key === 'ArrowUp') next -= step
  else if (event.key === 'ArrowDown') next += step
  else if (event.key === 'Home') next = total * props.defaultRatio
  else if (event.key === 'End') next = total - HANDLE_SIZE - props.minSecond
  else return
  event.preventDefault()
  ratio.value = clampRatio(clampSize(next, total) / total)
  persistRatio()
}

function resetRatio() {
  ratio.value = clampRatio(props.defaultRatio)
  persistRatio()
}

onMounted(() => {
  measure()
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver((entries) => {
      const entry = entries[0]
      if (!entry) return
      setContainerHeight(Math.round(entry.contentRect.height))
    })
    if (rootEl.value) resizeObserver.observe(rootEl.value)
  } else {
    window.addEventListener('resize', measure)
  }
})

onBeforeUnmount(() => {
  stopDrag()
  flushPersist()
  resizeObserver?.disconnect()
  resizeObserver = null
  window.removeEventListener('resize', measure)
})
</script>

<template>
  <div
    ref="rootEl"
    class="rows-split"
    :class="{ 'is-dragging': dragging }"
    :style="rootStyle"
  >
    <div class="rows-split__pane rows-split__first">
      <slot name="first" />
    </div>

    <div
      ref="handleEl"
      class="rows-split__handle"
      role="separator"
      aria-orientation="horizontal"
      :aria-label="label"
      aria-valuemin="0"
      aria-valuemax="100"
      :aria-valuenow="percent"
      :aria-valuetext="`${label}: ${percent}% / ${100 - percent}%`"
      tabindex="0"
      :title="handleTitle"
      @pointerdown="startDrag"
      @lostpointercapture="onLostPointerCapture"
      @keydown="onKeydown"
      @dblclick="resetRatio"
    >
      <span class="rows-split__grip" aria-hidden="true" />
    </div>

    <div class="rows-split__pane rows-split__second">
      <slot name="second" />
    </div>
  </div>
</template>

<style scoped>
.rows-split {
  display: grid;
  grid-template-rows: var(--rows-split-top, 40%) 11px minmax(0, 1fr);
  flex: 1;
  min-width: 0;
  min-height: 0;
}

.rows-split__pane {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}

/* --- горизонтальная палочка между панелями --- */
.rows-split__handle {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  height: 11px;
  cursor: row-resize;
  touch-action: none;
  outline: none;
  user-select: none;
}

/* Линия на всю ширину: в спокойном состоянии 2px, при наведении/перетаскивании — 3px и акцент. */
.rows-split__handle::before {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  top: 50%;
  height: 2px;
  transform: translateY(-50%);
  background: var(--pbi-border-strong);
  transition:
    height 0.12s ease,
    background-color 0.12s ease;
}

.rows-split__grip {
  position: relative;
  z-index: 1;
  width: 40px;
  height: 5px;
  border: 1px solid var(--pbi-border-strong);
  border-radius: 3px;
  background: var(--pbi-surface);
  transition:
    border-color 0.12s ease,
    background-color 0.12s ease;
}

.rows-split__handle:hover::before,
.rows-split__handle:focus-visible::before,
.rows-split.is-dragging .rows-split__handle::before {
  height: 3px;
  background: var(--pbi-accent);
}

.rows-split__handle:hover .rows-split__grip,
.rows-split__handle:focus-visible .rows-split__grip,
.rows-split.is-dragging .rows-split__grip {
  border-color: var(--pbi-accent);
  background: #ffffff;
}

.rows-split__handle:focus-visible {
  outline: 2px solid var(--pbi-accent);
  outline-offset: -2px;
  border-radius: 3px;
}
</style>
