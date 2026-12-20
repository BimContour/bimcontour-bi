<script setup>
/**
 * Две панели с перетаскиваемым вертикальным разделителем.
 *
 * Пропорция хранится в localStorage (`storageKey`), поэтому ширина переживает перезагрузку
 * и переключение листов отчёта. В узком окне (`stackQuery`) панели встают друг под друга,
 * а разделитель скрывается — та же точка перелома, что у страницы отчёта.
 *
 * Вложенный SplitPane с `keepFirstWidth` держит ширину первой панели в px: когда соседний
 * (внешний) разделитель меняет ширину контейнера, вторая панель забирает разницу, а первая
 * не масштабируется вместе с ней.
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'

const props = defineProps({
  /** Ключ localStorage; пустой — ширина не сохраняется. */
  storageKey: { type: String, default: '' },
  /** Доля ширины первой панели (0..1), когда сохранённой ширины ещё нет. */
  defaultRatio: { type: Number, default: 0.56 },
  /** Минимальная ширина первой панели, px. */
  minFirst: { type: Number, default: 280 },
  /** Минимальная ширина второй панели, px. */
  minSecond: { type: Number, default: 320 },
  /**
   * Первая панель держит ширину в px, когда меняется ширина контейнера (ресайз окна,
   * соседний разделитель): разницу забирает вторая панель. По умолчанию обе масштабируются.
   */
  keepFirstWidth: { type: Boolean, default: false },
  /** Уже этой ширины контейнера панели встают друг под друга (0 — не проверять). */
  minContainer: { type: Number, default: 0 },
  /** Медиазапрос, при котором страница и так складывает панели (пустой — не проверять). */
  stackQuery: { type: String, default: '' },
  /** Подпись разделителя для скринридеров и подсказки. */
  label: { type: String, default: 'Разделитель панелей' },
})

const HANDLE_WIDTH = 11
const RATIO_FLOOR = 0.15
const RATIO_CEIL = 0.85
const KEY_STEP = 24
const KEY_STEP_BIG = 80
const PERSIST_DELAY = 200

const rootEl = ref(null)
const handleEl = ref(null)
const containerWidth = ref(0)
const mediaStacked = ref(false)
const dragging = ref(false)
const ratio = ref(readRatio())

let resizeObserver = null
let mediaQuery = null
let mediaListener = null
let persistTimer = null
let settleFrame = 0
let preserveReady = false
let dragStartX = 0
let dragStartSize = 0
let activePointerId = null
let previousBodyCursor = ''
let previousBodyUserSelect = ''

const stacked = computed(() => {
  if (mediaStacked.value) return true
  const width = containerWidth.value
  if (!width) return false
  if (props.minContainer > 0 && width < props.minContainer) return true
  return width < props.minFirst + props.minSecond + HANDLE_WIDTH
})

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

/** Сохранение доли после серии изменений (например, протяжки соседнего разделителя). */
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

/** Ширина первой панели в px с учётом минимальных ширин обеих панелей. */
function clampSize(size, total = containerWidth.value) {
  if (!total) return Math.round(size)
  const min = props.minFirst
  const max = Math.max(min, total - HANDLE_WIDTH - props.minSecond)
  return Math.min(Math.max(Math.round(size), min), max)
}

const firstSize = computed(() =>
  containerWidth.value ? clampSize(containerWidth.value * ratio.value) : 0,
)

const percent = computed(() => {
  const total = containerWidth.value
  if (!total || !firstSize.value) return Math.round(ratio.value * 100)
  return Math.round((firstSize.value / total) * 100)
})

const firstStyle = computed(() =>
  stacked.value || !containerWidth.value
    ? null
    : { width: `${firstSize.value}px`, flexBasis: `${firstSize.value}px` },
)

const handleTitle = computed(
  () => `${props.label}: ${percent.value}% / ${100 - percent.value}%. Перетащите мышью, стрелки ←/→ — точная настройка, двойной клик — сбросить`,
)

function measure() {
  const width = rootEl.value?.getBoundingClientRect().width
  if (width) setContainerWidth(Math.round(width))
}

/** Контейнер изменил ширину: окно или соседний (внешний) разделитель. */
function setContainerWidth(width) {
  const previous = containerWidth.value
  if (!width || width === previous) return
  if (!props.keepFirstWidth || !previous || !preserveReady) {
    containerWidth.value = width
    return
  }
  // Первая панель уже была отрисована в px — держим её ширину, а не масштабируем вместе
  // с контейнером: разницу забирает вторая (гибкая) панель.
  const keep = clampSize(firstSize.value, previous)
  containerWidth.value = width
  ratio.value = clampRatio(clampSize(keep, width) / width)
  schedulePersist()
}

/**
 * Первые кадры после монтирования — это раскладка страницы, а не действие пользователя:
 * дочерний SplitPane монтируется раньше родителя и видит ещё не заданную ширину слота.
 * Только после двух кадров ширина считается «настоящей» и её можно удерживать.
 */
function schedulePreserveReady() {
  settleFrame = requestAnimationFrame(() => {
    settleFrame = requestAnimationFrame(() => {
      settleFrame = 0
      preserveReady = true
    })
  })
}

function onMediaChange(event) {
  mediaStacked.value = event.matches
}

function startDrag(event) {
  if (event.button !== 0 || stacked.value || dragging.value) return
  dragging.value = true
  activePointerId = event.pointerId
  dragStartX = event.clientX
  dragStartSize = firstSize.value || Math.round(containerWidth.value * ratio.value)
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
}

function onPointerMove(event) {
  if (!dragging.value) return
  if (activePointerId !== null && event.pointerId !== activePointerId) return
  const total = containerWidth.value
  if (!total) return
  const size = clampSize(dragStartSize + (event.clientX - dragStartX))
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

/* Указатель отпустили за пределами окна — браузер снимает захват; прекращаем протяжку. */
function onLostPointerCapture() {
  if (!dragging.value) return
  stopDrag()
  persistRatio()
}

function onKeydown(event) {
  if (stacked.value) return
  const total = containerWidth.value
  if (!total) return
  const step = event.shiftKey ? KEY_STEP_BIG : KEY_STEP
  let next = firstSize.value
  if (event.key === 'ArrowLeft') next -= step
  else if (event.key === 'ArrowRight') next += step
  else if (event.key === 'Home') next = total * props.defaultRatio
  else if (event.key === 'End') next = total - HANDLE_WIDTH - props.minSecond
  else return
  event.preventDefault()
  ratio.value = clampRatio(clampSize(next) / total)
  persistRatio()
}

function resetRatio() {
  if (stacked.value) return
  ratio.value = clampRatio(props.defaultRatio)
  persistRatio()
}

onMounted(() => {
  measure()
  if (props.keepFirstWidth) schedulePreserveReady()
  if (props.stackQuery) {
    mediaQuery = window.matchMedia(props.stackQuery)
    mediaStacked.value = mediaQuery.matches
    mediaListener = onMediaChange
    if (typeof mediaQuery.addEventListener === 'function') {
      mediaQuery.addEventListener('change', mediaListener)
    } else {
      mediaQuery.addListener(mediaListener)
    }
  }
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver((entries) => {
      const entry = entries[0]
      if (!entry) return
      setContainerWidth(Math.round(entry.contentRect.width))
    })
    if (rootEl.value) resizeObserver.observe(rootEl.value)
  } else {
    window.addEventListener('resize', measure)
  }
})

onBeforeUnmount(() => {
  stopDrag()
  flushPersist()
  if (settleFrame) cancelAnimationFrame(settleFrame)
  settleFrame = 0
  if (mediaQuery && mediaListener) {
    if (typeof mediaQuery.removeEventListener === 'function') {
      mediaQuery.removeEventListener('change', mediaListener)
    } else {
      mediaQuery.removeListener(mediaListener)
    }
  }
  mediaQuery = null
  mediaListener = null
  resizeObserver?.disconnect()
  resizeObserver = null
  window.removeEventListener('resize', measure)
})
</script>

<template>
  <div
    ref="rootEl"
    class="split-pane"
    :class="{ 'is-stacked': stacked, 'is-dragging': dragging }"
  >
    <div class="split-pane__pane split-pane__first" :style="firstStyle">
      <slot name="first" />
    </div>

    <div
      v-if="!stacked"
      ref="handleEl"
      class="split-pane__handle"
      role="separator"
      aria-orientation="vertical"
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
    />

    <div class="split-pane__pane split-pane__second">
      <slot name="second" />
    </div>
  </div>
</template>

<style scoped>
.split-pane {
  display: flex;
  flex-direction: row;
  align-items: stretch;
  flex: 1;
  min-width: 0;
  min-height: 0;
}

.split-pane.is-stacked {
  flex-direction: column;
  gap: var(--pbi-gap);
}

.split-pane__pane {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}

.split-pane__first {
  flex: 0 0 auto;
}

.split-pane__second {
  flex: 1 1 0;
}

.split-pane.is-stacked .split-pane__first,
.split-pane.is-stacked .split-pane__second {
  flex: 0 0 auto;
}

/* --- вертикальная палочка между панелями --- */
.split-pane__handle {
  position: relative;
  flex: 0 0 11px;
  align-self: stretch;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: col-resize;
  touch-action: none;
  outline: none;
  user-select: none;
}

/* Линия на всю высоту: в спокойном состоянии 2px, при наведении/перетаскивании — 3px и акцент. */
.split-pane__handle::before {
  content: '';
  position: absolute;
  top: 0;
  bottom: 0;
  left: 50%;
  width: 2px;
  transform: translateX(-50%);
  background: var(--pbi-border-strong);
  transition:
    width 0.12s ease,
    background-color 0.12s ease;
}

.split-pane__handle:hover::before,
.split-pane__handle:focus-visible::before,
.split-pane.is-dragging .split-pane__handle::before {
  width: 3px;
  background: var(--pbi-accent);
}
</style>
