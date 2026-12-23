<script setup>
/**
 * SVG floor plan for the "Doors" and "Premises" sheets.
 * Data comes from GET /api/reports/:id/pages/:page/plan?building=&floor=.
 * Rooms are filled by purpose and semi-transparent, doors use their type color,
 * walls/windows/columns are muted. Includes building/floor selectors, legend,
 * warnings/empty/error states. Clicking a selectable element (room, door, wall)
 * emits `select` (or null on empty space). The mouse wheel / buttons change zoom
 * up to 1200%, and dragging with the left mouse button pans the zoomed plan.
 * The ruler snaps to contour corners within 12 screen pixels.
 */
import { computed, inject, nextTick, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, shallowRef, watch } from 'vue'

import { api } from '@/api'
import { apiState } from '@/api/state'
import { appState } from '@/stores/app'
import { getCachedReport, putCachedReport } from '@/utils/reportCache'
import { reportPlanCacheKey } from './report-plan-cache'
import { formatDistance } from '@/utils/format'
import {
  PLAN_ZOOM_LEVELS,
  floorLabel,
  normalizeFloor,
  planItemInfo,
  planItemKey,
  planLabelLines,
} from '@/components/semantic/planUtils'
import { collectPlanCorners, findNearestCorner } from '@/components/semantic/planSnap.js'
import EmptyState from '@/components/common/EmptyState.vue'
import Icon from '@/components/common/Icon.vue'

const props = defineProps({
  reportId: { type: [Number, String], default: null },
  page: { type: String, required: true },
  setIds: { type: String, default: '' },
  buildings: { type: Array, default: () => [] },
  /** [{ building, floor, label? }] — этажи для селектора (из ответа страницы). */
  floors: { type: Array, default: () => [] },
  building: { type: String, default: '' },
  floor: { type: String, default: '' },
  /** Запасная легенда назначений (page.legend), если в плане legend пуст. */
  legend: { type: Array, default: () => [] },
  /** Ключ выбранного элемента плана (planItemKey) для подсветки. */
  selectedKey: { type: String, default: '' },
  selectedKeys: { type: Array, default: () => [] },
  title: { type: String, default: 'План этажа' },
  /** Категории, по которым можно кликать. */
  selectableCategories: { type: Array, default: () => ['Помещение', 'Дверь', 'Стена'] },
})

const emit = defineEmits(['update:building', 'update:floor', 'select'])

const ROOM_DEFAULT_FILL = '#D9D9D9'
const DOOR_DEFAULT_FILL = '#b3b0ad'
const LABEL_CATEGORIES = [
  { category: 'Помещение', label: 'Помещения' },
  { category: 'Дверь', label: 'Двери' },
  { category: 'Стена', label: 'Стены' },
]
const shownLabels = ref(LABEL_CATEGORIES.map(({ category }) => category))

const plan = ref(null)
const loading = ref(false)
const error = ref('')
const hoveredKey = ref('')
const loadSeq = ref(0)
const rulerActive = ref(false)
const rulerPoints = ref([])
const snapCandidate = ref(null)
const SNAP_RADIUS_PX = 12
const rulerDistance = computed(() => {
  const [a, b] = rulerPoints.value
  return b ? formatDistance(Math.hypot(b.x - a.x, b.y - a.y) / 100) : ''
})
const rulerMidpoint = computed(() => {
  const [a, b] = rulerPoints.value
  return b ? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } : null
})
const rulerHint = computed(() => rulerDistance.value || (
  rulerPoints.value.length ? 'Укажите вторую точку' : 'Укажите первую точку'
))
watch(plan, () => {
  rulerPoints.value = []
  snapCandidate.value = null
})

function toggleRuler() {
  rulerActive.value = !rulerActive.value
  rulerPoints.value = []
  snapCandidate.value = null
}

function measurePlanClick(event) {
  if (!rulerActive.value) return
  event.stopPropagation()
  const transform = event.currentTarget.getScreenCTM()
  if (!transform) return
  const snapped = findNearestCorner(snapCorners.value, event.clientX, event.clientY, transform, SNAP_RADIUS_PX)
  let point
  if (snapped) {
    point = snapped
  } else {
    const { x, y } = new DOMPoint(event.clientX, event.clientY).matrixTransform(transform.inverse())
    if (!Number.isFinite(x) || !Number.isFinite(y)) return
    point = { x, y }
  }
  snapCandidate.value = snapped
  rulerPoints.value = rulerPoints.value.length === 1 ? [rulerPoints.value[0], point] : [point]
}

function onSvgPointerMove(event) {
  if (!rulerActive.value) return
  const transform = event.currentTarget.getScreenCTM()
  snapCandidate.value = transform
    ? findNearestCorner(snapCorners.value, event.clientX, event.clientY, transform, SNAP_RADIUS_PX)
    : null
}

function onSvgPointerLeave() {
  snapCandidate.value = null
}
const planPanel = ref(null)
const fullscreenButton = ref(null)
const nativeFullscreen = ref(false)
const overlayFullscreen = ref(false)
const isFullscreen = computed(() => nativeFullscreen.value || overlayFullscreen.value)
const fullscreenLabel = computed(() => isFullscreen.value ? 'Выйти из полноэкранного режима' : 'Развернуть план на весь экран')

function syncFullscreen() {
  nativeFullscreen.value = Boolean(planPanel.value && document.fullscreenElement === planPanel.value)
}

async function closeFullscreen() {
  overlayFullscreen.value = false
  if (planPanel.value && document.fullscreenElement === planPanel.value) {
    await document.exitFullscreen().catch(syncFullscreen)
  }
}

async function toggleFullscreen() {
  if (isFullscreen.value) {
    await closeFullscreen()
  } else {
    try {
      await planPanel.value.requestFullscreen()
      syncFullscreen()
    } catch {
      // Use the entire viewport when the host does not allow browser fullscreen.
      overlayFullscreen.value = true
    }
  }
  await nextTick()
  fullscreenButton.value?.focus({ preventScroll: true })
}

function onFullscreenEscape(event) {
  if (event.key !== 'Escape') return
  if (rulerActive.value && planPanel.value?.contains(document.activeElement)) {
    toggleRuler()
    return
  }
  if (!overlayFullscreen.value) return
  event.preventDefault()
  toggleFullscreen()
}

onMounted(() => {
  document.addEventListener('fullscreenchange', syncFullscreen)
  document.addEventListener('keydown', onFullscreenEscape)
})
onDeactivated(closeFullscreen)
onBeforeUnmount(() => {
  document.removeEventListener('fullscreenchange', syncFullscreen)
  document.removeEventListener('keydown', onFullscreenEscape)
  closeFullscreen()
})

/* ---------------------------------------------------------------- */
/* масштаб плана                                                     */
/* ---------------------------------------------------------------- */
const viewportEl = ref(null)
const viewportSize = ref([0, 0])
watch(viewportEl, (element, _, onCleanup) => {
  if (!element) return
  const measure = () => { viewportSize.value = [element.clientWidth, element.clientHeight] }
  const observer = new ResizeObserver(measure)
  observer.observe(element)
  measure()
  onCleanup(() => observer.disconnect())
})
/** Уровни масштаба: 100% — план вписан в блок; дальше — увеличение с прокруткой. */
const ZOOM_LEVELS = PLAN_ZOOM_LEVELS
const zoomIndex = ref(0)
const zoom = computed(() => ZOOM_LEVELS[zoomIndex.value] || 1)
const zoomPercent = computed(() => Math.round(zoom.value * 100))
const canZoomIn = computed(() => zoomIndex.value < ZOOM_LEVELS.length - 1)
const canZoomOut = computed(() => zoomIndex.value > 0)
const canvasStyle = computed(() => ({
  width: `${zoom.value * 100}%`,
  height: `${zoom.value * 100}%`,
}))

/* ---------------------------------------------------------------- */
/* перемещение по увеличенному плану левой кнопкой мыши              */
/* ---------------------------------------------------------------- */
const panning = ref(false)
let panPointerId = null
let panStartX = 0
let panStartY = 0
let panStartScrollLeft = 0
let panStartScrollTop = 0
let panMoved = false
let suppressClickUntil = 0
let previousBodyCursor = ''
let previousBodyUserSelect = ''

const planSource = computed(() => appState.status?.activeSource === 'bimcontour' ? 'bimcontour' : 'tangl')
const active = ref(true)
const modelScene = shallowRef(null)
const modelLoading = ref(false)
const modelError = ref('')
const modelRetry = ref(0)
const reportPlanCache = inject(reportPlanCacheKey, null)
let lastPlanRefresh = appState.reportRefreshRevision
const modelKey = computed(() => (
  active.value && apiState.mode === 'live' && appState.status?.activeSource === 'tangl'
    && props.reportId && props.setIds
    ? JSON.stringify([
        props.reportId, props.setIds, appState.reportDataVersion || '', appState.reportRefreshRevision, modelRetry.value,
      ])
    : ''
))
const modelContours = computed(() => planSource.value === 'bimcontour' || plan.value?.geometrySource === 'tangl')
const availableFloors = computed(() => {
  const floors = new Map()
  for (const entry of [...(modelScene.value?.floors || []), ...props.floors]) {
    const key = JSON.stringify([entry.building, normalizeFloor(entry.floor)])
    if (!floors.has(key)) floors.set(key, entry)
  }
  return [...floors.values()]
})

watch(modelKey, async (key, _, onCleanup) => {
  let cancelled = false
  let release
  onCleanup(() => {
    cancelled = true
    release?.()
  })
  modelScene.value = null
  modelError.value = ''
  modelLoading.value = Boolean(key)
  if (!key) return
  const [reportId, setIds, dataVersion, refreshRevision] = JSON.parse(key)
  try {
    const { acquireTanglPlan } = await import('./tangl-plan.js')
    if (cancelled) return
    const snapshotKey = JSON.stringify([reportId, setIds, dataVersion, refreshRevision])
    let lease = reportPlanCache?.get(snapshotKey)
    if (!lease) {
      lease = acquireTanglPlan(reportId, setIds, dataVersion, refreshRevision)
      if (reportPlanCache) {
        reportPlanCache.set(snapshotKey, lease)
        const acquired = lease
        acquired.result.catch(() => {
          if (reportPlanCache.get(snapshotKey) !== acquired) return
          reportPlanCache.delete(snapshotKey)
          acquired.release()
        })
      } else {
        release = lease.release
      }
    }
    const scene = await lease.result
    if (cancelled) return
    modelScene.value = scene
    const first = scene?.floors[0]
    if (first && !availableFloors.value.some((entry) => (
      entry.building === props.building && normalizeFloor(entry.floor) === normalizeFloor(props.floor)
    ))) {
      emit('update:building', first.building)
      emit('update:floor', first.floor)
    }
  } catch (error) {
    if (!cancelled) modelError.value = error?.message || 'Не удалось загрузить модель Tangl.'
  } finally {
    if (!cancelled) modelLoading.value = false
  }
}, { immediate: true })

onActivated(() => { active.value = true })
onDeactivated(() => { active.value = false })

const requestKey = computed(() =>
  [
    active.value,
    props.reportId ?? '',
    props.page || '',
    planSource.value,
    props.setIds || '',
    modelKey.value,
    modelLoading.value,
    String(props.building || ''),
    normalizeFloor(props.floor),
    // dataVersion меняется при обновлении отчёта — план перечитывается,
    // при неизменной версии F5 берёт план из IndexedDB (см. loadPlan).
    appState.reportDataVersion || '',
    appState.reportRefreshRevision,
  ].join('\u0001'),
)

const buildingOptions = computed(() => {
  const list = [...new Set([...props.buildings, ...availableFloors.value.map((item) => item.building)].filter(Boolean))]
  const current = String(props.building || '')
  if (current && !list.includes(current)) list.unshift(current)
  return list
})

const floorOptions = computed(() => {
  const currentBuilding = String(props.building || '')
  const current = normalizeFloor(props.floor)
  const options = availableFloors.value
    .filter((item) => item && String(item.building || '') === currentBuilding)
    .map((item) => ({
      value: normalizeFloor(item.floor),
      label: item.label ? String(item.label) : floorLabel(item.floor),
    }))
  if (current && !options.some((item) => item.value === current)) {
    options.unshift({ value: current, label: floorLabel(current) })
  }
  return options
})

function onBuildingChange(event) {
  const next = String(event.target.value || '')
  const firstFloor = availableFloors.value.find((item) => String(item.building || '') === next)
  emit('update:building', next)
  emit('update:floor', firstFloor ? normalizeFloor(firstFloor.floor) : '')
}

function onFloorChange(event) {
  emit('update:floor', normalizeFloor(event.target.value))
}

async function loadPlan() {
  const seq = ++loadSeq.value
  const reportId = props.reportId
  const page = props.page
  const source = planSource.value
  const building = String(props.building || '')
  const floor = normalizeFloor(props.floor)
  if (!active.value || modelLoading.value) {
    plan.value = null
    loading.value = modelLoading.value
    return
  }
  // Новый корпус/этаж — показываем план целиком (масштаб и прокрутка сбрасываются).
  stopPan()
  zoomIndex.value = 0
  nextTick(() => {
    if (viewportEl.value) {
      viewportEl.value.scrollLeft = 0
      viewportEl.value.scrollTop = 0
    }
  })
  if (!reportId || !page || !building || !floor) {
    plan.value = null
    loading.value = false
    error.value = ''
    hoveredKey.value = ''
    return
  }
  const dataVersion = appState.reportDataVersion || ''
  const refreshRevision = appState.reportRefreshRevision
  const cacheKey = JSON.stringify(['plan', reportId, page, building, floor, source,
    source === 'bimcontour' ? props.setIds : ''])
  if (dataVersion && source === 'bimcontour' && refreshRevision === lastPlanRefresh) {
    const cached = await getCachedReport(cacheKey, dataVersion)
    if (seq !== loadSeq.value) return
    if (cached && (appState.reportDataVersion || '') === dataVersion) {
      plan.value = cached
      loading.value = false
      error.value = ''
      hoveredKey.value = ''
      return
    }
  }
  if (seq !== loadSeq.value) return
  loading.value = true
  error.value = ''
  plan.value = null
  hoveredKey.value = ''
  try {
    let modelPlan
    try {
      modelPlan = modelScene.value?.plan(building, floor)
    } catch (error) {
      modelError.value = error?.message || 'Не удалось построить срез Tangl.'
    }
    const result = source === 'bimcontour'
      ? await api.reportPlan({ reportId, page, setIds: props.setIds || undefined, building, floor })
      : modelPlan
    if (seq !== loadSeq.value) return
    lastPlanRefresh = refreshRevision
    plan.value = result && typeof result === 'object' ? result : null
    /* В кэш пишем исходный ответ, а не reactive-прокси plan.value: IndexedDB
       не умеет structured clone прокси (DataCloneError). */
    if (source === 'bimcontour' && dataVersion && plan.value && (appState.reportDataVersion || '') === dataVersion) {
      putCachedReport(cacheKey, dataVersion, result)
    }
    nextTick(() => {
      if (viewportEl.value) {
        viewportEl.value.scrollLeft = 0
        viewportEl.value.scrollTop = 0
      }
    })
  } catch (err) {
    if (seq !== loadSeq.value) return
    plan.value = null
    error.value = err?.message || 'Не удалось загрузить план'
  } finally {
    if (seq === loadSeq.value) loading.value = false
  }
}

watch(requestKey, loadPlan, { immediate: true })

/* ---------------------------------------------------------------- */
/* геометрия и слои                                                  */
/* ---------------------------------------------------------------- */
const rawItems = computed(() =>
  (Array.isArray(plan.value?.items) ? plan.value.items : []).filter(
    (item) => item && typeof item.path === 'string' && item.path.trim(),
  ),
)
const snapCorners = computed(() => collectPlanCorners(rawItems.value))

const decorated = computed(() => {
  const selectable = new Set((props.selectableCategories || []).map((item) => String(item)))
  return rawItems.value.map((item, index) => {
    const matchKey = planItemKey(item)
    const category = String(item.category || '')
    return {
      key: `${category || 'item'}:${index}:${matchKey}`,
      matchKey,
      raw: item,
      interactive: Boolean(matchKey) && selectable.has(category),
      title: planItemInfo(item) || String(item.label || category || ''),
    }
  })
})

const rooms = computed(() => decorated.value.filter((item) => item.raw.category === 'Помещение'))
const doors = computed(() => decorated.value.filter((item) => item.raw.category === 'Дверь'))
const walls = computed(() => decorated.value.filter((item) => item.raw.category === 'Стена'))
const axes = computed(() => plan.value?.axes || [])
const windows = computed(() => decorated.value.filter((item) => item.raw.category === 'Окно'))
const columns = computed(() => decorated.value.filter((item) => item.raw.category === 'Колонна'))
const others = computed(() =>
  decorated.value.filter(
    (item) => !['Помещение', 'Дверь', 'Стена', 'Окно', 'Колонна'].includes(String(item.raw.category || '')),
  ),
)
const hasItems = computed(() => decorated.value.length > 0)

const numericWidth = computed(() => {
  const value = Number(plan.value?.width)
  return Number.isFinite(value) && value > 0 ? value : 0
})
const numericHeight = computed(() => {
  const value = Number(plan.value?.height)
  return Number.isFinite(value) && value > 0 ? value : 0
})

/** Запасной расчёт габаритов по координатам путей, если width/height не пришли. */
const bounds = computed(() => {
  if (numericWidth.value > 0 && numericHeight.value > 0) {
    return { width: numericWidth.value, height: numericHeight.value }
  }
  let maxX = 0
  let maxY = 0
  const numberRe = /-?\d+(?:\.\d+)?/g
  for (const item of rawItems.value) {
    const numbers = String(item.path).match(numberRe) || []
    for (let i = 0; i + 1 < numbers.length; i += 2) {
      const x = Number(numbers[i])
      const y = Number(numbers[i + 1])
      if (Number.isFinite(x) && x > maxX) maxX = x
      if (Number.isFinite(y) && y > maxY) maxY = y
    }
  }
  return { width: maxX || 1, height: maxY || 1 }
})

const viewBoxPadding = computed(() => {
  const { width, height } = bounds.value
  return Math.max(10, Math.max(width, height) * (axes.value.length ? 0.035 : 0.012))
})
const viewBox = computed(() => {
  const { width, height } = bounds.value
  const pad = viewBoxPadding.value
  return `${-pad} ${-pad} ${width + pad * 2} ${height + pad * 2}`
})
const pixelsPerUnit = computed(() => {
  const { width, height } = bounds.value
  const pad = viewBoxPadding.value * 2
  return zoom.value * Math.min(viewportSize.value[0] / (width + pad), viewportSize.value[1] / (height + pad))
})
const axisRadius = computed(() => Math.min(viewBoxPadding.value * 0.88, 10 / pixelsPerUnit.value))

const svgLabel = computed(() => {
  const parts = ['План этажа']
  if (props.building) parts.push(String(props.building))
  const floor = normalizeFloor(props.floor)
  if (floor) parts.push(floorLabel(floor))
  return parts.join(', ')
})

/* ---------------------------------------------------------------- */
/* выбор / наведение                                                 */
/* ---------------------------------------------------------------- */
const selectedKeySet = computed(() => new Set(
  [props.selectedKey, ...props.selectedKeys].map((key) => String(key || '').trim()).filter(Boolean),
))
const selectedItems = computed(() => decorated.value.filter((item) => (
  Boolean(item.matchKey) && selectedKeySet.value.has(item.matchKey)
)))
const selectedKeyNorm = computed(() => selectedItems.value[0]?.matchKey || '')

function findItem(key) {
  if (!key) return null
  return decorated.value.find((item) => item.matchKey === key) || null
}

const selectedItem = computed(() => selectedItems.value[0] || null)
const hoveredItem = computed(() => findItem(hoveredKey.value))

const labelCandidates = computed(() => [...rooms.value, ...doors.value, ...walls.value].flatMap((item) => {
  if (!item.raw.labelPoint || !shownLabels.value.includes(item.raw.category)) return []
  const lines = planLabelLines(item.raw)
  if (!lines.length) return []
  const [x, y] = item.raw.labelPoint
  return [{ key: item.key, x, y, lines }]
}))
const labelSize = computed(() => pixelsPerUnit.value > 0 ? 10 / pixelsPerUnit.value : 0)
const planLabels = computed(() => {
  const size = labelSize.value
  if (!size) return []
  const focused = new Set([hoveredItem.value?.key, selectedItem.value?.key])
  const candidates = labelCandidates.value
  const ordered = [...candidates.filter(({ key }) => focused.has(key)), ...candidates.filter(({ key }) => !focused.has(key))]
  const occupied = []
  const visible = []
  for (const label of ordered) {
    const halfWidth = Math.max(...label.lines.map((line) => String(line).length)) * size * 0.34 + size * 0.22
    const halfHeight = label.lines.length * size * 0.62 + size * 0.22
    const box = [label.x - halfWidth, label.y - halfHeight, label.x + halfWidth, label.y + halfHeight]
    if (!focused.has(label.key) && occupied.some(([l, t, r, b]) =>
      box[0] < r && box[1] < b && box[2] > l && box[3] > t)) continue
    occupied.push(box)
    visible.push(label)
  }
  return visible.reverse()
})

const infoEntry = computed(() => hoveredItem.value || selectedItem.value)
const infoText = computed(() => (infoEntry.value ? planItemInfo(infoEntry.value.raw) : ''))
const infoColor = computed(() => {
  const item = infoEntry.value?.raw
  if (!item) return 'transparent'
  if (item.category === 'Помещение') return item.fill || ROOM_DEFAULT_FILL
  if (item.category === 'Дверь') return item.fill || DOOR_DEFAULT_FILL
  return item.fill || '#c8c6c4'
})

function isSelected(item) {
  return selectedKeySet.value.has(item.matchKey)
}

function onItemEnter(item) {
  hoveredKey.value = item.matchKey
}

function onItemLeave(item) {
  if (hoveredKey.value === item.matchKey) hoveredKey.value = ''
}

function onItemClick(item) {
  if (!item?.interactive) return
  emit('select', item.raw)
}

function onSvgClick(event) {
  if (event.target === event.currentTarget) emit('select', null)
}

/**
 * Если выделение пришло извне (например, клик по строке таблицы), а план увеличен
 * и/или сдвинут, прокручиваем вьюпорт к выбранной комнате/двери. Когда элемент уже
 * виден (в т.ч. после клика по самому плану), прокрутка не меняется.
 */
async function revealSelected() {
  await nextTick()
  const vp = viewportEl.value
  if (!vp || !selectedKeyNorm.value) return
  const element = vp.querySelector('.floor-plan__item.is-selected')
  if (!element || typeof element.getBoundingClientRect !== 'function') return
  const rect = element.getBoundingClientRect()
  const view = vp.getBoundingClientRect()
  if (!rect.width && !rect.height) return
  const intersects = rect.right > view.left && rect.left < view.right
    && rect.bottom > view.top && rect.top < view.bottom
  if (intersects) return
  const centerX = rect.left + rect.width / 2
  const centerY = rect.top + rect.height / 2
  vp.scrollLeft = Math.max(0, Math.round(vp.scrollLeft + centerX - (view.left + vp.clientWidth / 2)))
  vp.scrollTop = Math.max(0, Math.round(vp.scrollTop + centerY - (view.top + vp.clientHeight / 2)))
}

// Выделение может прийти из таблицы (строка → комната) или из самого плана;
// в обоих случаях новый выбранный элемент должен быть виден.
watch([selectedKeyNorm, () => plan.value], () => {
  if (selectedKeyNorm.value) revealSelected()
})

/* ---------------------------------------------------------------- */
/* управление масштабом                                              */
/* ---------------------------------------------------------------- */
/**
 * Меняет масштаб, сохраняя точку под курсором/центром видимой области на месте:
 * после изменения размеров canvas прокрутка выставляется так, чтобы эта точка
 * осталась там же. Так увеличение не «улетает» в левый верхний угол.
 */
function setZoomIndex(next, anchor = null) {
  const index = Math.max(0, Math.min(ZOOM_LEVELS.length - 1, next))
  if (index === zoomIndex.value) return
  const vp = viewportEl.value
  if (!vp) {
    zoomIndex.value = index
    return
  }
  const rect = vp.getBoundingClientRect()
  const viewportWidth = vp.clientWidth || 1
  const viewportHeight = vp.clientHeight || 1
  const anchorX = anchor ? anchor.x - rect.left : viewportWidth / 2
  const anchorY = anchor ? anchor.y - rect.top : viewportHeight / 2
  const relX = Math.max(0, Math.min(viewportWidth, anchorX))
  const relY = Math.max(0, Math.min(viewportHeight, anchorY))
  const beforeWidth = vp.scrollWidth || 1
  const beforeHeight = vp.scrollHeight || 1
  const ratioX = (vp.scrollLeft + relX) / beforeWidth
  const ratioY = (vp.scrollTop + relY) / beforeHeight
  zoomIndex.value = index
  snapCandidate.value = null
  nextTick(() => {
    const el = viewportEl.value
    if (!el) return
    const afterWidth = el.scrollWidth || 1
    const afterHeight = el.scrollHeight || 1
    el.scrollLeft = Math.max(0, Math.round(ratioX * afterWidth - relX))
    el.scrollTop = Math.max(0, Math.round(ratioY * afterHeight - relY))
  })
}

function zoomIn() {
  setZoomIndex(zoomIndex.value + 1)
}

function zoomOut() {
  setZoomIndex(zoomIndex.value - 1)
}

function resetZoom() {
  setZoomIndex(0)
}

function onWheel(event) {
  if (!hasItems.value) return
  // Колесо мыши над планом меняет масштаб (точка под курсором остаётся на месте).
  event.preventDefault()
  if (panning.value || event.deltaY === 0) return
  if (event.deltaY < 0) setZoomIndex(zoomIndex.value + 1, { x: event.clientX, y: event.clientY })
  else setZoomIndex(zoomIndex.value - 1, { x: event.clientX, y: event.clientY })
}

/**
 * Перемещение по увеличенному плану левой кнопкой мыши: тянем содержимое,
 * меняя scrollLeft/scrollTop вьюпорта. До превышения порога 4 px это обычный
 * клик (выбор помещения/двери), поэтому захват указателя и подавление click
 * включаются только после начала реального перемещения.
 */
function onViewportPointerDown(event) {
  if (!hasItems.value || event.button !== 0 || event.pointerType === 'touch') return
  if (zoom.value <= 1 || panning.value) return
  const vp = viewportEl.value
  if (!vp) return
  const rect = vp.getBoundingClientRect()
  // Клик по полосам прокрутки не должен начинать панорамирование.
  if (event.clientX - rect.left >= vp.clientWidth || event.clientY - rect.top >= vp.clientHeight) return
  panning.value = true
  panPointerId = event.pointerId
  panStartX = event.clientX
  panStartY = event.clientY
  panStartScrollLeft = vp.scrollLeft
  panStartScrollTop = vp.scrollTop
  panMoved = false
  window.addEventListener('pointermove', onPanMove)
  window.addEventListener('pointerup', onPanEnd)
  window.addEventListener('pointercancel', onPanEnd)
}

function onPanMove(event) {
  if (!panning.value) return
  if (panPointerId !== null && event.pointerId !== panPointerId) return
  const vp = viewportEl.value
  if (!vp) return
  const dx = event.clientX - panStartX
  const dy = event.clientY - panStartY
  if (!panMoved) {
    if (Math.abs(dx) + Math.abs(dy) < 4) return
    panMoved = true
    previousBodyCursor = document.body.style.cursor
    previousBodyUserSelect = document.body.style.userSelect
    document.body.style.cursor = 'grabbing'
    document.body.style.userSelect = 'none'
    try {
      vp.setPointerCapture(event.pointerId)
    } catch {
      /* указатель мог уже уйти с элемента */
    }
  }
  event.preventDefault()
  vp.scrollLeft = panStartScrollLeft - dx
  vp.scrollTop = panStartScrollTop - dy
}

function onPanEnd(event) {
  if (!panning.value) return
  if (event && panPointerId !== null && event.pointerId !== panPointerId) return
  const moved = panMoved
  stopPan()
  // Сразу после протяжки браузер может прислать click по элементу под курсором —
  // гасим его, чтобы панорамирование не меняло выделение.
  if (moved) suppressClickUntil = performance.now() + 200
}

function stopPan() {
  panning.value = false
  panPointerId = null
  panMoved = false
  window.removeEventListener('pointermove', onPanMove)
  window.removeEventListener('pointerup', onPanEnd)
  window.removeEventListener('pointercancel', onPanEnd)
  if (previousBodyCursor || previousBodyUserSelect) {
    document.body.style.cursor = previousBodyCursor
    document.body.style.userSelect = previousBodyUserSelect
  }
  previousBodyCursor = ''
  previousBodyUserSelect = ''
}

function onViewportClickCapture(event) {
  if (performance.now() < suppressClickUntil) {
    suppressClickUntil = 0
    event.stopPropagation()
    event.preventDefault()
  }
}

onBeforeUnmount(stopPan)

/* ---------------------------------------------------------------- */
/* легенда и предупреждения                                          */
/* ---------------------------------------------------------------- */
const planWarnings = computed(() => {
  return [...new Set([modelError.value, ...(plan.value?.warnings || [])].map((text) => String(text ?? '').trim()).filter(Boolean))]
})

function legendLabel(entry) {
  return String(entry?.purpose ?? entry?.label ?? entry?.room ?? entry?.type ?? '').trim()
}

function normalizeLegend(list) {
  const result = []
  const seen = new Set()
  for (const entry of Array.isArray(list) ? list : []) {
    const color = String(entry?.color ?? '').trim()
    const label = legendLabel(entry)
    if (!color || !label) continue
    const key = `${color.toLowerCase()}|${label.toLowerCase()}`
    if (seen.has(key)) continue
    seen.add(key)
    result.push({ color, label })
  }
  return result
}

const roomLegend = computed(() => {
  const fromPlan = normalizeLegend(plan.value?.legend)
  if (fromPlan.length) return fromPlan
  const painted = normalizeLegend(rooms.value.map((item) => ({
    purpose: item.raw.department || '—',
    color: item.raw.fill || ROOM_DEFAULT_FILL,
  })))
  return painted.length
    ? painted.sort((a, b) => a.label.localeCompare(b.label, 'ru'))
    : normalizeLegend(props.legend)
})

const doorLegend = computed(() => {
  const result = []
  const seen = new Set()
  for (const item of doors.value) {
    const color = String(item.raw.fill || '').trim()
    const label = String(item.raw.doorType || item.raw.label || '').trim()
    if (!color || !label) continue
    const key = `${color.toLowerCase()}|${label}`
    if (seen.has(key)) continue
    seen.add(key)
    result.push({ color, label })
  }
  return result.sort((a, b) => a.label.localeCompare(b.label, 'ru'))
})

const emptyTitle = computed(() => {
  if (!props.building || !normalizeFloor(props.floor)) {
    if (!buildingOptions.value.length || !floorOptions.value.length) return 'План недоступен'
    return 'План не выбран'
  }
  if (planWarnings.value.length) return 'План недоступен'
  return 'Нет геометрии этажа'
})

const emptyText = computed(() => {
  if (!props.building || !normalizeFloor(props.floor)) {
    if (!buildingOptions.value.length || !floorOptions.value.length) {
      return 'Нет данных о корпусах и этажах для построения плана — подробности в предупреждениях выше.'
    }
    return 'Выберите корпус и этаж.'
  }
  if (planWarnings.value.length) return planWarnings.value.join(' ')
  return `Для корпуса «${props.building}» и этажа ${normalizeFloor(props.floor)} в выгрузке нет элементов плана.`
})

function retry() {
  if (modelError.value) modelRetry.value++
  else loadPlan()
}
</script>

<template>
  <Teleport to="body" :disabled="!overlayFullscreen">
  <section ref="planPanel" class="pbi-card floor-plan" :class="{ 'floor-plan--overlay': overlayFullscreen }">
    <header class="pbi-card__header floor-plan__header">
      <Icon name="layers" :size="14" class="floor-plan__icon" />
      <span class="pbi-card__title">{{ title }}</span>
      <span class="pbi-card__spacer" />
      <label class="floor-plan__selector">
        <span class="floor-plan__selector-label">Корпус</span>
        <select
          class="pbi-select floor-plan__select"
          :value="building"
          :disabled="!buildingOptions.length"
          aria-label="Корпус плана"
          @change="onBuildingChange"
        >
          <option v-if="!buildingOptions.length" value="">—</option>
          <option v-for="name in buildingOptions" :key="name" :value="name">{{ name }}</option>
        </select>
      </label>
      <label class="floor-plan__selector">
        <span class="floor-plan__selector-label">Этаж</span>
        <select
          class="pbi-select floor-plan__select"
          :value="floor"
          :disabled="!floorOptions.length"
          aria-label="Этаж плана"
          @change="onFloorChange"
        >
          <option v-if="!floorOptions.length" value="">—</option>
          <option v-for="option in floorOptions" :key="option.value" :value="option.value">
            {{ option.label }}
          </option>
        </select>
      </label>
      <button ref="fullscreenButton" type="button" class="pbi-btn pbi-btn--sm floor-plan__fullscreen"
        :aria-label="fullscreenLabel" :title="fullscreenLabel" @click="toggleFullscreen">
        <Icon :name="isFullscreen ? 'fullscreenExit' : 'fullscreen'" :size="16" />
      </button>
      <button type="button" class="pbi-btn pbi-btn--sm floor-plan__fullscreen"
        :class="{ 'is-active': rulerActive }" :aria-pressed="rulerActive"
        :disabled="!hasItems" title="Измерить расстояние на плане" aria-label="Линейка" @click="toggleRuler">
        <Icon name="ruler" :size="16" />
      </button>
      <div class="floor-plan__label-controls" role="group" aria-label="Марки на плане">
        <span class="floor-plan__selector-label">Марки</span>
        <label v-for="{ category, label } in LABEL_CATEGORIES" :key="category" class="pbi-check">
          <input v-model="shownLabels" type="checkbox" :value="category">
          {{ label }}
        </label>
      </div>
    </header>

    <div v-if="planWarnings.length" class="floor-plan__warnings" role="status">
      <Icon name="warning" :size="13" class="floor-plan__warnings-icon" />
      <div class="floor-plan__warnings-list">
        <div v-for="(warning, index) in planWarnings" :key="index" class="floor-plan__warning">
          {{ warning }}
        </div>
      </div>
    </div>

    <div class="floor-plan__body">
      <div v-if="loading" class="floor-plan__state">
        <span class="pbi-spinner pbi-spinner--sm" /> Загрузка плана…
      </div>

      <div v-else-if="error" class="floor-plan__state floor-plan__state--error" role="alert">
        <Icon name="warning" :size="16" />
        <span class="grow">Не удалось загрузить план: {{ error }}</span>
        <button type="button" class="pbi-btn pbi-btn--sm" @click="retry">Повторить</button>
      </div>

      <div v-else-if="!hasItems" class="floor-plan__state floor-plan__state--empty">
        <EmptyState icon="layers" compact :title="emptyTitle" :text="emptyText" />
      </div>

      <template v-else>
        <div
          ref="viewportEl"
          class="floor-plan__viewport"
          :class="{ 'is-zoomed': zoom > 1, 'is-panning': panning }"
          @wheel="onWheel"
          @pointerdown="onViewportPointerDown"
          @click.capture="onViewportClickCapture"
        >
          <div class="floor-plan__canvas" :style="canvasStyle">
            <svg
              class="floor-plan__svg"
              :class="{ 'is-measuring': rulerActive }"
              :data-geometry-source="plan?.geometrySource || planSource"
              :viewBox="viewBox"
              preserveAspectRatio="xMidYMid meet"
              role="img"
              :aria-label="svgLabel"
              @click.capture="measurePlanClick"
              @mousemove="onSvgPointerMove"
              @mouseleave="onSvgPointerLeave"
              @click="onSvgClick"
            >
          <!-- помещения: цвет назначения, полупрозрачно -->
          <path
            v-for="item in rooms"
            :key="item.key"
            v-memo="[item.key, selectedKeySet, item.raw.fill, item.raw.stroke, item.raw.path, modelContours]"
            :d="item.raw.path"
            class="floor-plan__item floor-plan__item--room"
            :class="{ 'is-selected': isSelected(item), 'floor-plan__item--clickable': item.interactive }"
            :fill="item.raw.fill || ROOM_DEFAULT_FILL"
            :fill-rule="modelContours ? 'evenodd' : undefined"
            :fill-opacity="isSelected(item) ? 0.72 : 0.48"
            :stroke="item.raw.stroke || '#8a8f98'"
            stroke-width="0.7"
            :data-plan-key="item.matchKey"
            :data-category="item.raw.category"
            :title="item.title"
            @mouseenter="onItemEnter(item)"
            @mouseleave="onItemLeave(item)"
            @click.stop="onItemClick(item)"
          />

          <!-- прочие категории (если появятся) -->
          <path
            v-for="item in others"
            :key="item.key"
            v-memo="[item.key, item.raw.fill, item.raw.stroke, item.raw.path]"
            :d="item.raw.path"
            class="floor-plan__item floor-plan__item--other"
            :fill="item.raw.fill || '#c8c6c4'"
            fill-opacity="0.5"
            :stroke="item.raw.stroke || 'none'"
            stroke-width="0.4"
          />

          <!-- стены / окна / колонны: приглушённый фон -->
          <path
            v-for="item in walls"
            :key="item.key"
            v-memo="[item.key, selectedKeySet, item.raw.path, item.raw.stroke, item.raw.open, modelContours]"
            :d="item.raw.path"
            class="floor-plan__item floor-plan__item--wall"
            :class="{ 'is-selected': isSelected(item), 'floor-plan__item--clickable': item.interactive }"
            :fill="item.raw.open ? 'none' : '#c9c7c4'"
            :fill-rule="modelContours ? 'evenodd' : undefined"
            :fill-opacity="isSelected(item) ? 0.9 : 0.62"
            :stroke="item.raw.open ? item.raw.stroke : 'none'"
            stroke-width="1"
            :data-plan-key="item.matchKey"
            :data-category="item.raw.category"
            :title="item.title"
            @mouseenter="onItemEnter(item)"
            @mouseleave="onItemLeave(item)"
            @click.stop="onItemClick(item)"
          />
          <path
            v-for="item in windows"
            :key="item.key"
            v-memo="[item.key, item.raw.path]"
            :d="item.raw.path"
            class="floor-plan__item floor-plan__item--window"
            :fill="item.raw.open ? 'none' : '#9fcdea'"
            fill-opacity="0.8"
            :stroke="item.raw.open ? item.raw.stroke : 'none'"
          />
          <path
            v-for="item in columns"
            :key="item.key"
            v-memo="[item.key, item.raw.path]"
            :d="item.raw.path"
            class="floor-plan__item floor-plan__item--column"
            :fill="item.raw.open ? 'none' : '#9c9a97'"
            fill-opacity="0.78"
            :stroke="item.raw.open ? item.raw.stroke : 'none'"
          />

          <!-- двери: цвет типа двери -->
          <path
            v-for="item in doors"
            :key="item.key"
            v-memo="[item.key, selectedKeySet, item.raw.fill, item.raw.stroke, item.raw.path, item.raw.open, modelContours]"
            :d="item.raw.path"
            class="floor-plan__item floor-plan__item--door"
            :class="{ 'is-selected': isSelected(item), 'floor-plan__item--clickable': item.interactive }"
            :fill="item.raw.open ? 'none' : (item.raw.fill || DOOR_DEFAULT_FILL)"
            :fill-rule="modelContours ? 'evenodd' : undefined"
            :fill-opacity="isSelected(item) ? 1 : 0.92"
            :stroke="item.raw.stroke || '#5a5a5a'"
            stroke-width="0.5"
            :data-plan-key="item.matchKey"
            :data-category="item.raw.category"
            :title="item.title"
            @mouseenter="onItemEnter(item)"
            @mouseleave="onItemLeave(item)"
            @click.stop="onItemClick(item)"
          />

          <g class="floor-plan__axes" aria-hidden="true">
            <path v-for="(axis, index) in axes" :key="index" :d="axis.path" class="floor-plan__axis" />
            <g v-for="(axis, index) in axes" :key="'ends-' + index">
              <g v-for="([x, y], end) in axis.ends" :key="end">
                <circle :cx="x" :cy="y" :r="axisRadius" />
                <text :x="x" :y="y" :font-size="axisRadius * Math.min(1.05, 2.8 / Math.max(1, axis.name?.length))">{{ axis.name }}</text>
              </g>
            </g>
          </g>

          <!-- контур выбранного/наведённого элемента поверх всех слоёв -->
          <path
            v-if="hoveredItem && !isSelected(hoveredItem)"
            :d="hoveredItem.raw.path"
            class="floor-plan__outline floor-plan__outline--hover"
          />
          <path
            v-for="item in selectedItems"
            :key="'selected|' + item.key"
            :d="item.raw.path"
            class="floor-plan__outline floor-plan__outline--selected"
            :data-outline-category="item.raw.category"
          />
          <circle
            v-if="rulerActive && snapCandidate"
            class="floor-plan__snap-corner"
            :cx="snapCandidate.x"
            :cy="snapCandidate.y"
            :r="labelSize * 0.55"
          />
          <g class="floor-plan__labels" :font-size="labelSize" :stroke-width="labelSize * 0.28" aria-hidden="true">
            <text v-for="label in planLabels" :key="label.key" :x="label.x" :y="label.y">
              <tspan v-for="(line, index) in label.lines" :key="index" :x="label.x"
                :y="label.y + (index - (label.lines.length - 1) / 2) * labelSize * 1.24">{{ line }}</tspan>
            </text>
          </g>
          <g v-if="rulerPoints.length" class="floor-plan__measurement" aria-hidden="true">
            <line v-if="rulerDistance" :x1="rulerPoints[0].x" :y1="rulerPoints[0].y"
              :x2="rulerPoints[1].x" :y2="rulerPoints[1].y" />
            <circle v-for="({ x, y }, index) in rulerPoints" :key="index" :cx="x" :cy="y"
              :r="labelSize * 0.35" />
            <text v-if="rulerMidpoint" :x="rulerMidpoint.x" :y="rulerMidpoint.y - labelSize * 0.75"
              :font-size="labelSize * 1.4" :stroke-width="labelSize * 0.45">{{ rulerDistance }}</text>
          </g>
            </svg>
          </div>
        </div>

        <div
          class="floor-plan__zoom"
          role="group"
          aria-label="Масштаб плана"
        >
          <button
            type="button"
            class="pbi-btn pbi-btn--sm floor-plan__zoom-btn floor-plan__zoom-out"
            aria-label="Уменьшить план"
            title="Уменьшить план"
            :disabled="!canZoomOut"
            @click="zoomOut"
          >
            <Icon name="minus" :size="12" />
          </button>
          <button
            type="button"
            class="pbi-btn pbi-btn--sm floor-plan__zoom-reset"
            :aria-label="`Сбросить масштаб плана (сейчас ${zoomPercent}%)`"
            :title="`Сбросить масштаб плана (${zoomPercent}%)`"
            @click="resetZoom"
          >
            {{ zoomPercent }}%
          </button>
          <button
            type="button"
            class="pbi-btn pbi-btn--sm floor-plan__zoom-btn floor-plan__zoom-in"
            aria-label="Увеличить план"
            title="Увеличить план"
            :disabled="!canZoomIn"
            @click="zoomIn"
          >
            <Icon name="plus" :size="12" />
          </button>
        </div>

        <div v-if="rulerActive" class="floor-plan__info" role="status">
          <Icon name="ruler" :size="14" />
          <span>{{ rulerHint }}</span>
        </div>
        <div v-else-if="infoText" class="floor-plan__info" :class="{ 'is-selected': Boolean(selectedItem) && !hoveredItem }">
          <span class="floor-plan__swatch" :style="{ background: infoColor }" />
          <span class="ellipsis">{{ infoText }}</span>
        </div>
      </template>
    </div>

    <footer v-if="roomLegend.length || doorLegend.length" class="floor-plan__footer">
      <div v-if="roomLegend.length" class="floor-plan__legend-group">
        <span class="floor-plan__legend-title">Помещения:</span>
        <span v-for="entry in roomLegend" :key="'r|' + entry.color + '|' + entry.label" class="floor-plan__legend-item">
          <span class="floor-plan__swatch" :style="{ background: entry.color }" />
          {{ entry.label }}
        </span>
      </div>
      <div v-if="doorLegend.length" class="floor-plan__legend-group">
        <span class="floor-plan__legend-title">Двери:</span>
        <span v-for="entry in doorLegend" :key="'d|' + entry.color + '|' + entry.label" class="floor-plan__legend-item">
          <span class="floor-plan__swatch" :style="{ background: entry.color }" />
          {{ entry.label }}
        </span>
      </div>
    </footer>
  </section>
  </Teleport>
</template>

<style scoped>
.floor-plan {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  overflow: hidden;
}

.floor-plan:fullscreen,
.floor-plan--overlay {
  width: 100%;
  height: 100%;
  border: 0;
  border-radius: 0;
}

.floor-plan--overlay {
  position: fixed;
  inset: 0;
  z-index: 1000;
}

.floor-plan__fullscreen {
  width: 26px;
  height: 24px;
  padding: 0;
  justify-content: center;
}

.floor-plan__fullscreen.is-active {
  color: var(--pbi-accent-dark);
  border-color: var(--pbi-accent);
}

.floor-plan__svg.is-measuring,
.floor-plan__svg.is-measuring .floor-plan__item {
  cursor: crosshair;
}

.floor-plan__measurement {
  pointer-events: none;
}

.floor-plan__measurement line,
.floor-plan__measurement circle {
  vector-effect: non-scaling-stroke;
  stroke: #006fbc;
  stroke-width: 2;
  fill: #fff;
}

.floor-plan__measurement text {
  fill: #172433;
  stroke: #fff;
  stroke-linejoin: round;
  paint-order: stroke;
  text-anchor: middle;
  font-weight: 700;
}

.floor-plan__snap-corner {
  fill: rgba(232, 89, 12, 0.16);
  stroke: #e8590c;
  stroke-width: 2;
  vector-effect: non-scaling-stroke;
  pointer-events: none;
}

.floor-plan__header {
  flex-wrap: wrap;
  row-gap: 4px;
  min-height: 32px;
  height: auto;
}

.floor-plan__icon {
  color: var(--pbi-accent-dark);
}

.floor-plan__selector {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}

.floor-plan__label-controls {
  display: flex;
  flex-basis: 100%;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 12px;
}

.floor-plan__selector-label {
  font-size: var(--pbi-fs-label);
  color: var(--pbi-fg-2);
  white-space: nowrap;
}

.floor-plan__select {
  height: 24px;
  max-width: 148px;
  padding: 0 22px 0 6px;
  font-size: var(--pbi-fs-small);
  background-position:
    calc(100% - 11px) 10px,
    calc(100% - 7px) 10px;
}

.floor-plan__warnings {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  flex: none;
  padding: 5px 10px;
  border-bottom: 1px solid rgba(217, 179, 0, 0.45);
  background: rgba(217, 179, 0, 0.1);
  color: #7a6500;
  font-size: var(--pbi-fs-small);
  line-height: 1.4;
}

.floor-plan__warnings-icon {
  flex: none;
  margin-top: 1px;
}

.floor-plan__warnings-list {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}

.floor-plan__warning {
  overflow-wrap: anywhere;
}

.floor-plan__body {
  position: relative;
  flex: 1;
  min-height: 0;
  overflow: hidden;
  background: #fbfbfa;
}

/* Вьюпорт плана: при увеличении canvas становится больше блока, появляется прокрутка. */
.floor-plan__viewport {
  position: absolute;
  inset: 0;
  overflow: auto;
  overscroll-behavior: contain;
  background: #fbfbfa;
}

.floor-plan__viewport.is-zoomed {
  cursor: grab;
}

.floor-plan__viewport.is-panning {
  cursor: grabbing;
}

.floor-plan__canvas {
  min-width: 100%;
  min-height: 100%;
}

.floor-plan__svg {
  display: block;
  width: 100%;
  height: 100%;
}

.floor-plan__axes,
.floor-plan__labels {
  pointer-events: none;
  text-anchor: middle;
  dominant-baseline: central;
  font-weight: 600;
}

.floor-plan__axis,
.floor-plan__axes circle {
  vector-effect: non-scaling-stroke;
  stroke: #536e82;
}

.floor-plan__axis {
  fill: none;
  stroke-width: 1;
  stroke-dasharray: 9 3 2 3;
  opacity: 0.74;
}

.floor-plan__axes circle {
  fill: #fff;
}

.floor-plan__axes text {
  fill: #30485c;
}

.floor-plan__labels {
  fill: #182734;
  paint-order: stroke;
  stroke: #fff;
  stroke-linejoin: round;
}

/* Кнопки масштаба поверх плана: − / текущий масштаб (сброс) / +. */
.floor-plan__zoom {
  position: absolute;
  top: 8px;
  right: 8px;
  z-index: 2;
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border: 1px solid var(--pbi-border);
  border-radius: var(--pbi-radius-sm);
  background: rgba(255, 255, 255, 0.96);
  box-shadow: var(--pbi-shadow-card);
}

.floor-plan__zoom-btn {
  width: 24px;
  height: 24px;
  padding: 0;
  justify-content: center;
}

.floor-plan__zoom-reset {
  height: 24px;
  min-width: 48px;
  padding: 0 6px;
  font-size: var(--pbi-fs-label);
  font-variant-numeric: tabular-nums;
}

.floor-plan__zoom-btn:disabled {
  opacity: 0.45;
  cursor: default;
}

.floor-plan__item {
  vector-effect: non-scaling-stroke;
}

.floor-plan__item--clickable {
  cursor: pointer;
}

.floor-plan__item--clickable:hover {
  filter: brightness(1.06) saturate(1.1);
}

.floor-plan__outline {
  fill: none;
  vector-effect: non-scaling-stroke;
  pointer-events: none;
}

.floor-plan__outline--hover {
  stroke: var(--pbi-accent);
  stroke-width: 2;
  opacity: 0.85;
}

.floor-plan__outline--selected {
  stroke: var(--pbi-accent-dark);
  stroke-width: 2.6;
  stroke-linejoin: round;
}

.floor-plan__info {
  position: absolute;
  left: 8px;
  bottom: 8px;
  z-index: 2;
  max-width: calc(100% - 16px);
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 3px 8px;
  border: 1px solid var(--pbi-border);
  border-radius: var(--pbi-radius-sm);
  background: rgba(255, 255, 255, 0.96);
  box-shadow: var(--pbi-shadow-card);
  color: var(--pbi-fg);
  font-size: var(--pbi-fs-small);
  pointer-events: none;
}

.floor-plan__info.is-selected {
  border-color: var(--pbi-accent-dark);
}

.floor-plan__swatch {
  width: 10px;
  height: 10px;
  border: 1px solid rgba(0, 0, 0, 0.18);
  border-radius: 2px;
  flex: none;
}

.floor-plan__state {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 14px;
  color: var(--pbi-fg-2);
  font-size: var(--pbi-fs-small);
  text-align: center;
}

.floor-plan__state--error {
  flex-direction: row;
  padding: 10px 14px;
  color: #8a2c38;
  font-size: var(--pbi-fs-body);
}

.floor-plan__state--empty {
  align-items: stretch;
  padding: 0;
}

.floor-plan__state--empty :deep(.empty-state) {
  min-height: 0;
  padding: 12px;
}

.floor-plan__footer {
  flex: none;
  display: flex;
  flex-wrap: wrap;
  gap: 4px 14px;
  max-height: 88px;
  overflow: auto;
  padding: 5px 10px;
  border-top: 1px solid var(--pbi-border);
  background: var(--pbi-surface-alt);
  color: var(--pbi-fg-2);
  font-size: var(--pbi-fs-label);
}

.floor-plan__legend-group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 3px 8px;
}

.floor-plan__legend-title {
  font-family: var(--pbi-font-semibold);
  color: var(--pbi-fg-2);
}

.floor-plan__legend-item {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  white-space: nowrap;
}
</style>
