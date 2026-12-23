<script setup>
/**
 * TanglViewer — официальный Tangl Viewer (npm `tangl-viewer` 0.9.5 + three 0.182.0)
 * как Vue-компонент для страницы «Общее» BimContour BI.
 *
 * Контракт:
 *   props  : versionId (String), selectedElNums (Array<number>), session (Object|null), height (String|Number)
 *            + autoZoom (Boolean, по умолчанию false) — опциональный зум камеры при смене выделения.
 *            По умолчанию выделение НЕ двигает камеру: для приближения есть кнопка «Фокус».
 *   emits  : ready ({ versionId, elements }), select (Array<number>), error (String, по-русски).
 *
 * Выделение: клик — один элемент; протяжка ЛКМ — прямоугольная рамка и всё, что попало внутрь,
 * выделяется (клик без протяжки остаётся выбором одного элемента). Камера при протяжке не вращается
 * (орбита — правая кнопка мыши). Тулбар: вписать всё/к выделению, изоляция, скрытие, показать всё,
 * снять выделение, орбита/полёт, сечение, оси, куб границ, настройки графики (фон, AA, тени, туман,
 * обводка, GTAO, LOD, небо, эскиз, проекция и FOV). В отчёте настройки графики сохраняются
 * в настройках отчёта (проп `graphicsSettings`), вне отчёта — в localStorage.
 *
 * НУМЕРАЦИЯ ElNum (важно!):
 *   Снаружи (backend, матрица, /api/reports/:id/report/elements) ElNum — это нумерация Tangl `getTable` (0..N-1).
 *   Внутри вьюера номер элемента другой: `viewerElNum = (modelIndex + 1) * 10_000_000 + getTableElNum`
 *   (константа MODEL_OFFSET_NUMBER=1e7 в библиотеке; для одной модели modelIndex=0 → +10 000 000).
 *   Компонент сам переводит номера в обе стороны: `selectedElNums` → вьюер, событие `select` → getTable-нумерация.
 *
 * ОГРАНИЧЕНИЯ:
 *   - одновременно на странице поддерживается один экземпляр (внутренний реестр viewerStore по имени "default");
 *   - библиотека требует глобальный CSS `tangl-viewer/style.css` — импортируется здесь;
 *   - компонент держит SceneManager + MetaManager + RenderManager и освобождает ресурсы при размонтировании.
 */
import { computed, onActivated, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'
import {
  AreaSelectionExtension,
  CropExtension,
  FlyControllerExtension,
  GeneralModeExtension,
  GridExtension,
  InstancedLods,
  MeasureExtension,
  MetaManager,
  OrbitControllerExtension,
  RenderEvents,
  SceneEvents,
  SceneManager,
  Ui,
  viewerStore,
} from 'tangl-viewer'
// Глобальные стили самого вьюера (тулбар, прогресс-бар, навигационный куб).
import 'tangl-viewer/style.css'
import ViewerGraphicsPanel from './ViewerGraphicsPanel.vue'
import ViewerIcon from './ViewerIcon.vue'
import ViewerPropertiesPanel from './ViewerPropertiesPanel.vue'
import Icon from '@/components/common/Icon.vue'
import MeasurementLabel from '@/components/common/MeasurementLabel.vue'
import ViewerLevels from '@/components/common/ViewerLevels.vue'
import { measurementPosition } from '@/components/common/measurement-position'
import { createLevelGuides, disposeLevelGuides } from '@/components/common/viewer-level-guides'
import { formatDistance } from '@/utils/format'
import {
  DEFAULT_GRAPHICS_SETTINGS,
  applyGraphicsSettings,
  hexToNumber,
  normalizeGraphicsSettings,
  readGraphicsSettings,
  writeGraphicsSettings,
} from './viewer-settings.js'
import { EMPTY_PROPERTY_TREE, buildPropertyTree, normalizePropertyRows } from './viewer-properties.js'

/* Смещение нумерации elNum между вьюером и Tangl getTable. */
const MODEL_OFFSET = 10_000_000
/* Имя вьюера в viewerStore: внутренние Vue-компоненты библиотеки ищут его по имени "default". */
const VIEWER_NAME = 'default'
/* Коэффициент зума: 1.2 — как у zoomCameraToSelection() по умолчанию, >1 даёт контекст вокруг выделения. */
const ZOOM_SELECTION_FIT = 2.2
const ZOOM_SCENE_FIT = 1.2
/* Минимальная доля видимых пикселей элемента внутри рамки, чтобы он считался выделенным.
   Меньше — в подсветку попадут крупные элементы, лишь касающиеся рамки; больше — начнут
   теряться элементы, которые видны в рамке, но чуть выходят за её край. */
const AREA_SELECTION_VISIBLE_RATIO = 0.75

let viewerI18nReady = false
function ensureViewerI18n() {
  if (viewerI18nReady) return
  Ui.setI18next()
  viewerI18nReady = true
}

/**
 * «Windows-рамка» на базе AreaSelectionExtension.
 *
 * В этом вьюере левая кнопка мыши не вращает камеру (орбита — правая кнопка, панорама — средняя),
 * поэтому протяжка по холсту с ЛКМ всегда создаёт рамку: клик без протяжки выбирает один элемент,
 * протяжка — выделяет всё, что попало внутрь. Рамку всегда рисуем синей (enclosure), а не
 * зелёной пунктирной при протяжке справа налево.
 */
class MarqueeAreaSelectionExtension extends AreaSelectionExtension {
  static getName = () => 'areaSelection'

  lastPickedCount = 0

  onPointerMove(event) {
    super.onPointerMove(event)
    if (!this.isDragging || this.currentBehavior === 'enclosure') return
    this.currentBehavior = 'enclosure'
    this.overlay?.draw(this.tool.points, 'enclosure')
  }

  onKeyUp(event) {
    super.onKeyUp(event)
    /* Escape во время протяжки библиотека трактует как выключение инструмента.
       Рамка у нас включена постоянно — возвращаем её в строй для следующей протяжки. */
    if (!this.state.enabled) this.enable()
  }

  /**
   * Выделение по видимым пикселям рамки.
   *
   * Штатный computeSelectedElements считает элементы по их 3D-геометрии: он захватывает
   * то, что за камерой/стенами, и пропускает элементы, попавшие в рамку частично. Пользователь
   * ждёт «что вижу в прямоугольнике — то и выделяется». Поэтому на отпускании мы делаем один
   * picking-проход тем же материалом, что и hover библиотеки, и по буферу видимых ID считаем:
   *   - элемент вообще виден (скрытые/за камерой не попадают);
   *   - центр его видимых пикселей лежит внутри рамки.
   * Это отсекает большие элементы, которые лишь касаются рамки и подсвечивались бы далеко
   * за её пределами, но оставляет элементы, большая видимая часть которых внутри.
   */
  pickVisibleElements() {
    const rm = this.getRenderManager()
    const sm = rm?.sceneManager
    const renderer = rm?.renderer
    const camera = rm?.camera
    const target = rm?.pickingRenderTarget
    const material = rm?.pickingMaterial
    const points = this.tool?.points
    if (!sm || !renderer || !camera || !target || !material || !Array.isArray(points) || points.length < 6) return null
    if (!sm.scene || !renderer.domElement) return null

    const cssWidth = rm.viewerElement?.offsetWidth || renderer.domElement.clientWidth
    const cssHeight = rm.viewerElement?.offsetHeight || renderer.domElement.clientHeight
    if (!cssWidth || !cssHeight) return null

    let minX = Infinity
    let maxX = -Infinity
    let minY = Infinity
    let maxY = -Infinity
    for (let i = 0; i < points.length; i += 3) {
      const x = ((points[i] + 1) / 2) * cssWidth
      const y = ((1 - points[i + 1]) / 2) * cssHeight
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (y < minY) minY = y
      if (y > maxY) maxY = y
    }
    if (maxX - minX < 2 || maxY - minY < 2) return null

    const canvasWidth = renderer.domElement.width
    const canvasHeight = renderer.domElement.height
    /* Ограничиваем picking-цель, чтобы выделение всей сцены не читало десятки мегабайт. */
    const maxPixels = 2_000_000
    const scale = Math.min(1, Math.sqrt(maxPixels / (canvasWidth * canvasHeight)))
    const rw = Math.max(1, Math.round(canvasWidth * scale))
    const rh = Math.max(1, Math.round(canvasHeight * scale))

    const prevTarget = renderer.getRenderTarget()
    const prevOverride = sm.scene.overrideMaterial
    const prevLods = InstancedLods?.isEnabled
    const targetWidth = target.width
    const targetHeight = target.height
    let pixels = null
    try {
      if (InstancedLods) InstancedLods.isEnabled = false
      target.setSize(rw, rh)
      renderer.setClearColor(0xffffff, 1)
      renderer.setRenderTarget(target)
      renderer.clear(true, true, true)
      sm.scene.overrideMaterial = material
      renderer.render(sm.scene, camera)
      pixels = new Uint8Array(rw * rh * 4)
      renderer.readRenderTargetPixels(target, 0, 0, rw, rh, pixels)
    } catch (error) {
      console.warn('[TanglViewer] не удалось прочитать видимые элементы рамки:', error?.message || error)
      return null
    } finally {
      sm.scene.overrideMaterial = prevOverride
      if (InstancedLods) InstancedLods.isEnabled = prevLods
      renderer.setRenderTarget(prevTarget)
      target.setSize(targetWidth, targetHeight)
    }

    /* elNum -> { count, inside } по видимым пикселям. */
    const stats = new Map()
    for (let row = 0; row < rh; row += 1) {
      const cssY = (1 - (row + 0.5) / rh) * cssHeight
      for (let col = 0; col < rw; col += 1) {
        const i = (row * rw + col) * 4
        const r = pixels[i]
        const g = pixels[i + 1]
        const b = pixels[i + 2]
        const a = pixels[i + 3]
        if (r === 255 && g === 255 && b === 255 && a === 255) continue
        const model = r
        const elNum = g + b * 256 + a * 65536
        const viewerElNum = (model + 1) * 10_000_000 + elNum
        if (!sm.elementDatas.has(viewerElNum)) continue
        const cssX = ((col + 0.5) / rw) * cssWidth
        const stat = stats.get(viewerElNum) || { count: 0, inside: 0 }
        stat.count += 1
        if (cssX >= minX && cssX <= maxX && cssY >= minY && cssY <= maxY) stat.inside += 1
        stats.set(viewerElNum, stat)
      }
    }

    const picked = new Set()
    for (const [viewerElNum, stat] of stats) {
      if (!stat.inside || !stat.count) continue
      /* Элемент выделяем, только если подавляющая часть его видимых пикселей внутри рамки:
         иначе подсветка «вылезает» далеко за её пределы (элемент один, частично выделить нельзя). */
      if (stat.inside / stat.count < AREA_SELECTION_VISIBLE_RATIO) continue
      picked.add(viewerElNum)
    }
    this.lastPickedCount = picked.size
    return picked
  }

  applySelection(additive, substractive, invert) {
    if (!this.tool?.points || this.tool.points.length < 6) return
    let picked = null
    try {
      picked = this.pickVisibleElements()
    } catch (error) {
      console.warn('[TanglViewer] выделение по видимым пикселям не удалось:', error?.message || error)
    }
    if (!picked) {
      /* Фолбэк на штатный алгоритм, если picking-проход недоступен. */
      super.applySelection(additive, substractive, invert)
      return
    }
    const rm = this.getRenderManager()
    const sm = rm?.sceneManager
    if (!sm) return
    const next = new Set(sm.selElNums || [])
    if (substractive) {
      for (const el of picked) next.delete(el)
    } else if (additive) {
      for (const el of picked) next.add(el)
    } else {
      next.clear()
      for (const el of picked) next.add(el)
    }
    sm.updateSelection(Array.from(next), false, true, undefined, false)
    rm.requestUpdate(false)
  }
}

const props = defineProps({
  active: { type: Boolean, default: true },
  /** GUID версии модели Tangl. Пусто — пустое состояние. */
  versionId: { type: String, default: '' },
  /** ElNum в нумерации Tangl getTable (как в /api/reports/:id/report/elements и матрице). Одна модель. */
  selectedElNums: { type: Array, default: () => [] },
  /**
   * Мультимодельный режим: список версий для одной сцены.
   * [ "version-guid" | { versionId, modelName? } ]. Если пусто — используется versionId (одна модель).
   */
  versions: { type: Array, default: () => [] },
  /**
   * Мультимодельное выделение: [{ modelVersionId, elNum }]. Приоритетнее selectedElNums.
   * elNum — в нумерации Tangl getTable для соответствующей версии.
   */
  selection: { type: Array, default: () => [] },
  /**
   * Фильтр видимости по корпусу: [{ modelVersionId, elNums: number[] }].
   * null — фильтр не активен (показать все); массив (в т.ч. пустой) — скрыть все,
   * кроме перечисленных элементов. elNum — в нумерации Tangl getTable.
   */
  visibleElements: { type: Array, default: null },
  /** Ответ GET /api/viewer/session (token, companyId, server, cacheServer…). Если null — компонент запросит сам. */
  session: { type: Object, default: null },
  /** Высота компонента: CSS-строка или число (px). По умолчанию 100% родителей. */
  height: { type: [String, Number], default: '100%' },
  /** Автоматически приближать камеру к новому выделению. По умолчанию выключено. */
  autoZoom: { type: Boolean, default: false },
  /**
   * Настройки графики отчёта (объект viewer из report.settings).
   * null — глобальный режим: читаем/пишем localStorage, как раньше.
   */
  graphicsSettings: { type: Object, default: null },
  /**
   * Where to teleport the properties panel (a separate block outside the viewer).
   * null keeps the previous embedded mode inside the viewer stage.
   */
  propertiesHost: { type: [Object, String], default: null },
  /** Whether the external properties block is collapsed (keeps the toolbar button state accurate). */
  propertiesCollapsed: { type: Boolean, default: false },
})

const emit = defineEmits(['ready', 'select', 'error', 'graphics-change', 'toggle-properties', 'collapse-properties'])

const uid = useId()
const safeUid = String(uid).replace(/[^a-zA-Z0-9_-]/g, '')
const hostId = `tgv-host-${safeUid}`
const cubeId = `tgv-cube-${safeUid}`

/* ui state */
const status = ref('idle') // idle | waiting-session | loading | ready | error
const progress = ref(0)
const elementCount = ref(0)
const selectionCount = ref(0)
const loadedModels = ref(0)
const totalModels = ref(0)
const errorText = ref('')
const modelName = ref('')
/* видимость / границы (task-10) */
const visibilityMode = ref('none') // none | isolate | hide
const lastHiddenCount = ref(0)
const scopeFilterActive = ref(false)
const boundsVisible = ref(false)
/* инструменты отображения (v1.9): оси, контроллер камеры, сечение */
const axesActive = ref(false)
const rulerActive = ref(false)
const rulerSupported = ref(false)
const rulerHint = ref('')
const rulerResult = ref('')
const rulerPosition = ref(null)
const viewportRef = ref(null)
const levelsOpen = ref(false)
const levels = ref([])
const controllerMode = ref('orbit') // orbit | fly
const cropActive = ref(false)
/* Выделение рамкой (v2.2): включается автоматически, отдельных кнопок нет. */
const areaSelectionSupported = ref(false)
/* настройки графики (v1.9) */
const settingsOpen = ref(false)
const graphicsSettings = ref(
  normalizeGraphicsSettings(props.graphicsSettings || readGraphicsSettings()),
)
const stageRef = ref(null)
/* панель свойств элемента (v2.0) */
const propertiesOpen = ref(true)
const propertyTargets = ref([])
const propertyIndex = ref(0)
const propertyElement = ref(null)
/** Плоские строки [путь, значение] — для внешнего API/тестов (`getPropertiesState`). */
const propertyRows = ref([])
/** Дерево параметров для панели: { roots, groups, leaves } (см. viewer-properties.js). */
const propertyTree = ref(EMPTY_PROPERTY_TREE)
const propertyLoading = ref(false)
const propertyError = ref('')

/* non-reactive internals: managers живут вне Vue-реактивности (like docs examples) */
let sceneManager = null
let metaManager = null
let renderManager = null
let managersReady = false
let gridExt = null
let tapeTool = null
let levelGuides = null
let cropExt = null
let areaSelectionExt = null
let propertySeq = 0
let loadedVersionId = ''
let disposed = false
let loadSeq = 0
let applyingSelection = false
let appliedCacheNums = []
let appliedKeys = []
/** Внутренние (viewer) номера активного выделения — для sceneManager.tools.* */
let appliedViewerNums = []
/** Box3Helper для куба границ (ленивый динамический импорт three). */
let boundsHelper = null
/** versionId -> geomNumber (индекс модели в сцене). */
let modelIndexByVersion = new Map()
let metaLoadPromise = null
/** Множество внутренних (viewer) ElNum, видимых по фильтру корпуса; null — фильтр не активен. */
let scopeVisibleViewerNums = null

/** Нормализованный список версий для сцены. */
const sceneVersions = computed(() => {
  const list = Array.isArray(props.versions) ? props.versions : []
  const normalized = list
    .map((item) => (typeof item === 'string'
      ? { versionId: item, modelName: '' }
      : { versionId: String(item?.versionId || ''), modelName: String(item?.modelName || '') }))
    .filter((item) => item.versionId)
  if (normalized.length > 1) return normalized
  /* versions с одной моделью ИЛИ обычный versionId — одинаковый код пути. */
  if (!normalized.length && props.versionId) return [{ versionId: props.versionId, modelName: '' }]
  return normalized
})
const isMultiModel = computed(() => sceneVersions.value.length > 1)

const rootStyle = computed(() => {
  const h = props.height
  if (typeof h === 'number') return { height: `${h}px` }
  return { height: h || '100%' }
})

const statusLine = computed(() => {
  switch (status.value) {
    case 'waiting-session':
      return 'Получение сессии вьюера…'
    case 'loading':
      return totalModels.value > 1
        ? `Загрузка моделей ${loadedModels.value}/${totalModels.value}… ${progress.value}%`
        : `Загрузка модели… ${progress.value}%`
    case 'ready': {
      const parts = [`${formatInt(elementCount.value)} эл.`]
      if (selectionCount.value) parts.push(`выделено ${formatInt(selectionCount.value)}`)
      if (scopeFilterActive.value) parts.push('срез по корпусу')
      if (visibilityMode.value === 'isolate') parts.push('изолировано')
      if (visibilityMode.value === 'hide') parts.push(`скрыто ${formatInt(lastHiddenCount.value)}`)
      if (boundsVisible.value) parts.push('границы')
      if (axesActive.value) parts.push('оси')
      if (cropActive.value) parts.push('сечение')
      if (controllerMode.value === 'fly') parts.push('полёт')
      return parts.join(' · ')
    }
    case 'error':
      return 'Ошибка 3D-вьюера'
    default:
      return '3D-вьюер'
  }
})

const overlayText = computed(() => {
  switch (status.value) {
    case 'waiting-session':
      return 'Получение сессии вьюера…'
    case 'loading':
      return totalModels.value > 1
        ? `Загрузка моделей ${loadedModels.value}/${totalModels.value}… ${progress.value}%`
        : `Загрузка модели… ${progress.value}%`
    case 'idle':
      return 'Выберите модель и версию — 3D-модель откроется здесь.'
    default:
      return ''
  }
})

const showOverlay = computed(() => status.value !== 'ready')
const canActOnSelection = computed(() => status.value === 'ready' && selectionCount.value > 0)
const visibilityActive = computed(() => visibilityMode.value !== 'none')

function formatInt(value) {
  return Number(value || 0).toLocaleString('ru-RU')
}

/* ------------------------------------------------------------------ errors */

function describeError(error) {
  const raw = String(error?.message || error || 'неизвестная ошибка')
  if (/401|403|unauthorized|forbidden|invalid[_ -]?token|token.*(expired|invalid)/i.test(raw)) {
    return 'Токен доступа Tangl истёк или недействителен. Откройте Revit с плагином Tangl (токен обновится), нажмите «Обновить токен» в шапке приложения и повторите.'
  }
  if (/failed to fetch|network|load failed|timeout|ошибка геометрии/i.test(raw)) {
    return `Не удалось загрузить геометрию модели из Tangl Cloud. Проверьте интернет, статус токена и повторите. (${raw})`
  }
  return raw
}

function setError(text) {
  if (disposed) return
  const message = String(text || 'Не удалось открыть 3D-модель')
  errorText.value = message
  status.value = 'error'
  emit('error', message)
}

function decodeTokenExp(token) {
  try {
    const parts = String(token || '').split('.')
    if (parts.length !== 3) return null
    const payload = parts[1].replace(/-/g, '+').replace(/_/g, '/')
    const json = JSON.parse(atob(payload))
    return json?.exp ? json.exp * 1000 : null
  } catch {
    return null
  }
}

function validateSession(session) {
  if (!session || !session.token) {
    throw new Error('Сервер не вернул токен доступа к Tangl — 3D-модель не может загрузиться.')
  }
  if (session.demo || /^DEMO-/i.test(String(session.token))) {
    throw new Error('Демо-режим: бэкенд BimContour BI недоступен, поэтому 3D-модель не загружается. Запустите сервер (net start / node server/src/index.mjs) и повторите.')
  }
  const exp = decodeTokenExp(session.token)
  if (exp && exp < Date.now()) {
    throw new Error('Токен доступа Tangl истёк. Откройте Revit с плагином Tangl (токен обновится), нажмите «Обновить токен» в шапке приложения и повторите.')
  }
}

/* ---------------------------------------------------------------- managers */

async function addOptionalExtension(extension, options, label) {
  try {
    return await renderManager.extMan.addExtension(extension, options)
  } catch (error) {
    console.warn(`[TanglViewer] расширение «${label}» не подключилось:`, error?.message || error)
    return null
  }
}

async function ensureManagers() {
  if (managersReady) return true
  /* KeepAlive может активировать компонент, когда его DOM ещё не вставлен в документ;
     renderManager.init() в этом случае бросает «DOM element not found». */
  if (!document.getElementById(hostId)) return false
  ensureViewerI18n()
  sceneManager = new SceneManager()
  metaManager = new MetaManager()
  renderManager = viewerStore.createRenderManager(VIEWER_NAME, sceneManager, metaManager)
  /* Событие Selected должно отдавать ровно тот elNum, который мы запросили (без вложенных sub-элементов). */
  renderManager.includeSubElements = false
  renderManager.init(hostId, cubeId, false)
  renderManager.setBackgroundColor(hexToNumber(graphicsSettings.value.background))
  if (stageRef.value) stageRef.value.style.backgroundColor = graphicsSettings.value.background
  await renderManager.extMan.addExtension(GeneralModeExtension)
  renderManager.extMan.selectModeExtension('general')
  await renderManager.extMan.addExtension(OrbitControllerExtension)
  renderManager.extMan.selectControllerExtension('orbit')
  /* Инструменты отображения (аналоги тулбара BudgetCalculation). */
  gridExt = await addOptionalExtension(GridExtension, undefined, 'оси')
  const measure = await addOptionalExtension(MeasureExtension, undefined, 'линейка')
  tapeTool = measure && Array.from(measure.tools.keys()).find((tool) => tool.name === 'tape-tool')
  rulerSupported.value = Boolean(tapeTool)
  if (tapeTool) {
    renderManager.addEventListener(RenderEvents.Click, onTapeClick)
    renderManager.addEventListener(RenderEvents.NavChange, updateTapePosition)
    renderManager.addEventListener(RenderEvents.Resize, updateTapePosition)
  }
  await addOptionalExtension(FlyControllerExtension, undefined, 'полёт')
  cropExt = await addOptionalExtension(CropExtension, {}, 'сечение')
  /* Выделение рамкой: включаем сразу. Клик без протяжки выбирает один элемент, протяжка
     ЛКМ рисует синюю рамку и выделяет всё внутри; камера не вращается (орбита — ПКМ). */
  areaSelectionExt = await addOptionalExtension(MarqueeAreaSelectionExtension, {
    saveStateHandler: () => {},
    restoreStateHandler: async () => ({
      enabled: false,
      mode: 'box',
      liveUpdate: false,
      includeSubElements: false,
    }),
  }, 'выделение рамкой')
  if (areaSelectionExt) {
    try {
      areaSelectionExt.setMode('box')
      areaSelectionExt.state.includeSubElements = false
      areaSelectionExt.state.liveUpdate = false
      renderManager.includeSubElements = false
      areaSelectionExt.enable()
      areaSelectionSupported.value = true
    } catch (error) {
      console.warn('[TanglViewer] выделение рамкой не включилось:', error?.message || error)
      areaSelectionExt = null
      areaSelectionSupported.value = false
    }
  }
  axesActive.value = Boolean(gridExt?.state?.isActive)
  controllerMode.value = renderManager.extMan.selectedControllerExtName === 'fly' ? 'fly' : 'orbit'
  cropActive.value = Boolean(cropExt?.isCropOn)
  sceneManager.addEventListener(SceneEvents.Selected, onSceneSelected)
  managersReady = true
  return true
}

function destroyManagers() {
  disposeLevelGuides(levelGuides)
  levelGuides = null
  if (tapeTool) {
    if (tapeTool.isActive) tapeTool.switchMode()
    renderManager?.removeEventListener(RenderEvents.Click, onTapeClick)
    renderManager?.removeEventListener(RenderEvents.NavChange, updateTapePosition)
    renderManager?.removeEventListener(RenderEvents.Resize, updateTapePosition)
    tapeTool = null
  }
  rulerActive.value = false
  rulerSupported.value = false
  try { areaSelectionExt?.disable() } catch { /* noop */ }
  if (sceneManager) {
    try { sceneManager.removeEventListener(SceneEvents.Selected, onSceneSelected) } catch { /* noop */ }
  }
  try { viewerStore.deleteRenderManager(VIEWER_NAME) } catch { /* noop */ }
  try { sceneManager?.destroy() } catch { /* noop */ }
  try { metaManager?.destroy() } catch { /* noop */ }
  sceneManager = null
  metaManager = null
  renderManager = null
  gridExt = null
  cropExt = null
  areaSelectionExt = null
  areaSelectionSupported.value = false
  managersReady = false
  metaLoadPromise = null
}

function resetUiState() {
  if (rulerActive.value) toggleRuler()
  levelsOpen.value = false
  levels.value = []
  disposeLevelGuides(levelGuides)
  levelGuides = null
  progress.value = 0
  elementCount.value = 0
  selectionCount.value = 0
  errorText.value = ''
  appliedCacheNums = []
  appliedKeys = []
  modelIndexByVersion = new Map()
  scopeVisibleViewerNums = null
  scopeFilterActive.value = false
  loadedModels.value = 0
  totalModels.value = 0
  settingsOpen.value = false
  cropActive.value = false
  axesActive.value = Boolean(gridExt?.state?.isActive)
  controllerMode.value = renderManager?.extMan?.selectedControllerExtName === 'fly' ? 'fly' : 'orbit'
  /* Свойства прошлой сцены не должны мигать на новой модели. */
  propertySeq += 1
  propertyTargets.value = []
  propertyIndex.value = 0
  propertyElement.value = null
  propertyRows.value = []
  propertyError.value = ''
  propertyLoading.value = false
}

/* ------------------------------------------------------------------ model */

async function resolveSession(versionId) {
  if (props.session && props.session.token) return props.session
  const response = await fetch(`/api/viewer/session?versionId=${encodeURIComponent(versionId)}`, {
    cache: 'no-store',
    headers: { Accept: 'application/json' },
  })
  let payload = null
  try { payload = await response.json() } catch { payload = null }
  if (!response.ok) {
    throw new Error(
      `Не удалось получить сессию вьюера (HTTP ${response.status})${payload?.error ? ': ' + payload.error : ''}`,
    )
  }
  return payload
}

async function loadVersions(list) {
  const seq = ++loadSeq
  resetUiState()
  const versions = Array.isArray(list) ? list.filter((item) => item?.versionId) : []
  if (!versions.length) {
    status.value = 'idle'
    return
  }
  const versionIds = versions.map((item) => item.versionId)

  try {
    status.value = 'waiting-session'
    const session = await resolveSession(versionIds[0])
    if (disposed || seq !== loadSeq) return
    validateSession(session)
    modelName.value = session.modelName || ''
    if (!modelName.value && versions.length > 1) modelName.value = `Моделей: ${versions.length}`

    const ready = await ensureManagers()
    if (disposed || seq !== loadSeq) return
    if (!ready) {
      /* DOM ещё не в документе (KeepAlive/переключение раздела) — повторим при активации. */
      status.value = 'idle'
      return
    }

    sceneManager.setToken(session.token)
    metaManager.setToken(session.token)
    if (session.server) sceneManager.setServer(session.server)
    if (session.server || session.cacheServer) metaManager.setServer(session.server, session.cacheServer)

    /* Метаданные нужны для сопоставления Guid ↔ elNum (диагностика, будущая панель свойств).
       Порядок items обязан совпадать с порядком ids в sceneManager.load: MetaManager нумерует
       модели по ИНДЕКСУ массива (item.geomNum игнорирует), иначе elNum не совпадут со сценой. */
    metaLoadPromise = metaManager
      .load(versions.map((item, index) => ({
        version: Number(session.versionIndex) || 1,
        guid: item.versionId,
        name: item.modelName || session.modelName || item.versionId,
        geomNum: index,
        status: 0,
      })))
      .catch((error) => {
        console.warn('[TanglViewer] метаданные модели не загрузились:', error?.message || error)
        return null
      })

    sceneManager.onProgress((value) => {
      if (disposed || seq !== loadSeq) return
      progress.value = Math.max(0, Math.min(100, Math.round(Number(value) || 0)))
    })
    sceneManager.onNotFound((id) => {
      if (disposed || seq !== loadSeq) return
      setError(`Версия модели не найдена в Tangl (${id}). Проверьте, что модель экспортирована и синхронизирована.`)
    })
    sceneManager.onError((modelId, error) => {
      if (disposed || seq !== loadSeq) return
      setError('Ошибка загрузки модели: ' + describeError(error))
    })

    totalModels.value = versionIds.length
    loadedModels.value = 0
    sceneManager.onLoaded(() => {
      if (disposed || seq !== loadSeq) return
      loadedModels.value = Math.min(totalModels.value, loadedModels.value + 1)
    })
    status.value = 'loading'
    sceneManager.onAllLoaded(() => {
      if (disposed || seq !== loadSeq) return
      onModelLoaded(versionIds)
    })
    sceneManager.load(versionIds)
  } catch (error) {
    if (disposed || seq !== loadSeq) return
    setError(describeError(error))
  }
}

function onModelLoaded(versionIds) {
  loadedVersionId = versionIds[0] || ''
  const versions = Array.isArray(versionIds) ? versionIds : [versionIds]
  modelIndexByVersion = new Map()
  const models = []
  for (const [versionId, model] of sceneManager.models.entries()) {
    const index = Number.isFinite(model?.geomNumber) ? model.geomNumber : 0
    modelIndexByVersion.set(versionId, index)
    models.push({ modelVersionId: versionId, modelIndex: index, elements: model.elementDatas?.size || 0 })
  }
  models.sort((a, b) => a.modelIndex - b.modelIndex)
  elementCount.value = sceneManager.elementDatas?.size || 0
  progress.value = 100
  status.value = 'ready'
  renderManager.zoomCameraToSelection(ZOOM_SCENE_FIT)
  renderManager.requestUpdate(true)
  visibilityMode.value = 'none'
  lastHiddenCount.value = 0
  disposeBoundsHelper()
  /* Сечение не переносим на новую модель: рамка от прошлой сцены бессмысленна. */
  if (cropExt?.isCropOn) {
    try {
      cropExt.isCropOn = false
      cropExt.setCrop(false)
    } catch (error) {
      console.warn('[TanglViewer] не удалось сбросить сечение:', error?.message || error)
    }
  }
  cropActive.value = false
  axesActive.value = Boolean(gridExt?.state?.isActive)
  controllerMode.value = renderManager.extMan.selectedControllerExtName === 'fly' ? 'fly' : 'orbit'
  /* Сохранённые настройки графики применяем после загрузки сцены: тени/AA/fog требуют геометрии. */
  applyGraphicsSettings({ renderManager, sceneManager, stageEl: stageRef.value }, graphicsSettings.value)
  applySelection(props.selection?.length ? props.selection : props.selectedElNums, { zoom: false })
  syncScopeFilter()
  applyEffectiveVisibility()
  emit('ready', {
    /* single-режим: versionId (как раньше), мульти: versionIds + models */
    versionId: versions.length === 1 ? versions[0] : null,
    versionIds: versions,
    elements: elementCount.value,
    modelIndex: models[0]?.geomNumber ?? models[0]?.modelIndex ?? 0,
    models: models.map((model) => ({
      versionId: model.modelVersionId,
      geomNumber: model.modelIndex,
      elements: model.elements,
    })),
  })
  // После zoom на сцену — отрисовать кадр ещё раз (страховка от «пустого» первого кадра в headless).
  renderManager.requestUpdate(true)
}

/* -------------------------------------------------------------- selection */

/** Индекс модели (geomNumber) для версии; 0 для неизвестной/единственной модели. */
function modelIndexFor(versionId) {
  if (modelIndexByVersion.has(versionId)) return modelIndexByVersion.get(versionId)
  return 0
}

function viewerOffset(versionId) {
  return (modelIndexFor(versionId) + 1) * MODEL_OFFSET
}

/** elNum getTable для версии -> внутренний номер вьюера. */
function toViewerElNum(versionId, cacheElNum) {
  return viewerOffset(versionId) + Number(cacheElNum)
}

/** Внутренний номер вьюера -> модель (versionId) + elNum getTable. */
function fromViewerElNum(viewerElNum) {
  const modelIndex = Math.floor(Number(viewerElNum) / MODEL_OFFSET) - 1
  const elNum = Number(viewerElNum) - (modelIndex + 1) * MODEL_OFFSET
  let versionId = null
  for (const [id, index] of modelIndexByVersion.entries()) {
    if (index === modelIndex) { versionId = id; break }
  }
  return { modelVersionId: versionId, elNum }
}

/** Нормализация входа выделения: числа (single) ИЛИ [{modelVersionId, elNum}]. */
function normalizeSelectionInput(list) {
  const items = []
  for (const value of Array.from(list || [])) {
    if (value && typeof value === 'object') {
      const modelVersionId = String(value.modelVersionId || value.versionId || '')
      const elNum = Number(value.elNum)
      if (Number.isFinite(elNum)) items.push({ modelVersionId, elNum })
    } else {
      const elNum = Number(value)
      if (Number.isFinite(elNum)) items.push({ modelVersionId: sceneVersions.value[0]?.versionId || '', elNum })
    }
  }
  const seen = new Set()
  const unique = []
  for (const item of items) {
    const key = item.modelVersionId + ':' + item.elNum
    if (seen.has(key)) continue
    seen.add(key)
    unique.push(item)
  }
  unique.sort((a, b) => (a.modelVersionId === b.modelVersionId
    ? a.elNum - b.elNum
    : String(a.modelVersionId).localeCompare(String(b.modelVersionId))))
  return unique
}

function sameSelection(a, b) {
  return a.length === b.length && a.every((item, index) => item === b[index])
}

/** Тот же набор ключей, но, возможно, в другом порядке (порядок сцены ≠ порядок из props). */
function sameSelectionSet(a, b) {
  if (a.length !== b.length) return false
  const keys = new Set(b)
  return a.every((item) => keys.has(item))
}

function applySelection(list, { zoom = false } = {}) {
  if (!sceneManager || !renderManager || status.value !== 'ready') return
  const entries = normalizeSelectionInput(list)
  appliedKeys = entries.map((item) => item.modelVersionId + ':' + item.elNum)
  appliedCacheNums = entries.map((item) => item.elNum)
  selectionCount.value = entries.length
  /* Новое выделение из матрицы не должно оказаться скрытым прошлой изоляцией/скрытием. */
  if (visibilityMode.value !== 'none') resetVisibility()
  const viewerNums = entries.map((item) => toViewerElNum(item.modelVersionId, item.elNum))
  appliedViewerNums = viewerNums
  applyingSelection = true
  try {
    /* 5-й аргумент false — не gather sub-элементы: событие и подсветка строго по нашим ElNum. */
    sceneManager.updateSelection(viewerNums, false, true, undefined, false)
  } finally {
    applyingSelection = false
  }
  if (zoom && props.autoZoom && entries.length) {
    renderManager.zoomCameraToSelection(ZOOM_SELECTION_FIT)
  }
  if (boundsVisible.value) updateBoundsBox()
  refreshPropertyTargets()
  renderManager.requestUpdate(true)
}

function onSceneSelected(event) {
  if (disposed || (rulerActive.value && !applyingSelection)) return
  const viewerNums = Array.isArray(event?.elNums) ? event.elNums : Array.from(sceneManager?.selElNums || [])
  const entries = viewerNums
    .filter((value) => Number.isFinite(Number(value)))
    .map((value) => fromViewerElNum(value))
    .filter((item) => item.modelVersionId && item.elNum >= 0)
  selectionCount.value = entries.length
  /* Программное выделение (из матрицы) не должно эхом возвращаться в родителя. */
  if (applyingSelection) return
  appliedKeys = entries.map((item) => item.modelVersionId + ':' + item.elNum)
  appliedCacheNums = entries.map((item) => item.elNum)
  appliedViewerNums = viewerNums.filter((value) => Number.isFinite(Number(value)))
  if (boundsVisible.value) updateBoundsBox()
  refreshPropertyTargets()
  /* Обратная совместимость: одна модель — числа, несколько — объекты {modelVersionId, elNum}. */
  emit('select', isMultiModel.value ? entries : entries.map((item) => item.elNum))
}

/* ------------------------------------------------------- видимость (task-10) */

/** Пересчитать множество видимых элементов из props.visibleElements (после загрузки сцены). */
function syncScopeFilter() {
  const filter = props.visibleElements
  if (!Array.isArray(filter)) {
    scopeVisibleViewerNums = null
    scopeFilterActive.value = false
    return
  }
  const allowed = new Set()
  for (const group of filter) {
    if (!group || typeof group !== 'object') continue
    const versionId = String(group.modelVersionId || '')
    if (!versionId || !modelIndexByVersion.has(versionId)) continue
    const offset = viewerOffset(versionId)
    for (const raw of Array.isArray(group.elNums) ? group.elNums : []) {
      const elNum = Number(raw)
      if (Number.isFinite(elNum)) allowed.add(offset + elNum)
    }
  }
  scopeVisibleViewerNums = allowed
  scopeFilterActive.value = true
}

/**
 * Применить к elementDatas эффективную видимость: фильтр корпуса + ручные
 * изоляция/скрытие. Ручной режим не может «показать» элемент вне фильтра.
 */
function applyEffectiveVisibility() {
  if (!sceneManager?.elementDatas) return
  const isolate = visibilityMode.value === 'isolate' ? new Set(appliedViewerNums) : null
  const hide = visibilityMode.value === 'hide' ? new Set(appliedViewerNums) : null
  for (const [num, data] of sceneManager.elementDatas) {
    let visible = scopeVisibleViewerNums === null || scopeVisibleViewerNums.has(num)
    if (visible && isolate) visible = isolate.has(num)
    if (visible && hide) visible = !hide.has(num)
    if (data) data.isHidden = !visible
  }
  applyVisibilityShim()
  lastHiddenCount.value = countHiddenElements()
}

/**
 * Применяет видимость элементов к геометрии сцены.
 * Встроенный sceneManager.tools.applyAllElementsVisibility() в 0.9.5 не покрывает
 * MultiMesh2/InstancedMesh (instanceof-ветки после бандлинга), поэтому обходим сцену
 * по фактическим полям объектов и вызываем соответствующие apply-методы tools.
 */
function applyVisibilityShim() {
  if (!sceneManager?.tools) return
  const tools = sceneManager.tools
  let instancedLodsSynced = false
  sceneManager.scene.traverse((object) => {
    const geometry = object?.geometry
    if (!geometry) return
    if (object.isInstancedLods) {
      if (!instancedLodsSynced) {
        tools.syncInstancedLodsVisibility?.()
        instancedLodsSynced = true
      }
      return
    }
    if (object.sharedRanges instanceof Map) {
      tools.applyMultiMeshVisibility?.(object)
      return
    }
    if (object.isInstancedMesh) {
      tools.applyInstancesVisibility?.(object)
      return
    }
    if (geometry.getIndex && geometry.getIndex()) {
      tools.applySharedVisibility?.(geometry, Boolean(object.isLineSegments || object.isLine))
    }
  })
  sceneManager.clippingTools?.invalidateCutElementCache?.()
  renderManager?.requestUpdate(true)
}

function countHiddenElements() {
  if (!sceneManager?.elementDatas) return 0
  let hidden = 0
  for (const data of sceneManager.elementDatas.values()) if (data?.isHidden) hidden += 1
  return hidden
}

function resetVisibility({ keepMode = false } = {}) {
  if (!sceneManager?.elementDatas) return
  if (!keepMode) {
    visibilityMode.value = 'none'
  }
  applyEffectiveVisibility()
}

function isolateSelection() {
  if (!sceneManager?.elementDatas || status.value !== 'ready' || !appliedViewerNums.length) return
  visibilityMode.value = 'isolate'
  applyEffectiveVisibility()
  if (boundsVisible.value) updateBoundsBox()
}

function hideSelection() {
  if (!sceneManager?.elementDatas || status.value !== 'ready' || !appliedViewerNums.length) return
  visibilityMode.value = 'hide'
  applyEffectiveVisibility()
}

function showAllElements() {
  if (!sceneManager?.elementDatas || status.value !== 'ready') return
  visibilityMode.value = 'none'
  applyEffectiveVisibility()
  /* показать всё — вернуть камеру на сцену, если пользователь изолировал небольшую часть */
  if (!boundsVisible.value) renderManager?.requestUpdate(true)
}

/* ------------------------------------------------------- куб границ (task-10) */

async function ensureBoundsHelper() {
  if (boundsHelper || !renderManager) return boundsHelper
  const THREE = await import('three')
  const helper = new THREE.Box3Helper(new THREE.Box3(), 0x118dff)
  helper.material.depthTest = false
  helper.material.transparent = true
  helper.material.opacity = 0.95
  helper.renderOrder = 1000
  helper.name = 'tanglv-bounds'
  renderManager.helpersScene.add(helper)
  boundsHelper = helper
  return helper
}

function currentBoundsBox() {
  if (!sceneManager) return null
  const selectionNums = appliedViewerNums.filter((value) => Number.isFinite(Number(value)))
  if (selectionNums.length && sceneManager.selBox && !sceneManager.selBox.isEmpty?.()) return sceneManager.selBox
  return sceneManager.sceneBox || null
}

function updateBoundsBox() {
  if (!boundsVisible.value || !boundsHelper) return
  const box = currentBoundsBox()
  if (!box) return
  boundsHelper.box.copy(box)
  boundsHelper.visible = true
  renderManager?.requestUpdate(true)
}

async function toggleBoundsBox() {
  if (!renderManager) return
  if (boundsVisible.value) {
    boundsVisible.value = false
    if (boundsHelper) {
      boundsHelper.visible = false
      renderManager.helpersScene.remove(boundsHelper)
    }
    renderManager.requestUpdate(true)
    return
  }
  await ensureBoundsHelper()
  if (!boundsHelper) return
  boundsVisible.value = true
  const box = currentBoundsBox()
  if (box) boundsHelper.box.copy(box)
  renderManager.helpersScene.add(boundsHelper)
  boundsHelper.visible = true
  renderManager.requestUpdate(true)
}

function disposeBoundsHelper() {
  if (!boundsHelper) return
  try {
    boundsHelper.removeFromParent?.()
    boundsHelper.geometry?.dispose?.()
    boundsHelper.material?.dispose?.()
  } catch { /* noop */ }
  boundsHelper = null
  boundsVisible.value = false
}

/* ------------------------------------------------------------------ actions */

function focusSelection() {
  zoomToSelection()
}

function zoomToSelection() {
  if (!sceneManager || !renderManager) return
  if (!selectionCount.value) {
    renderManager.zoomCameraToSelection(ZOOM_SCENE_FIT)
  } else {
    renderManager.zoomCameraToSelection(ZOOM_SELECTION_FIT)
  }
  renderManager.requestUpdate(true)
}

function resetView() {
  if (!sceneManager || !renderManager) return
  /* Сброс вида = камера на всю модель; выделение не снимаем (для этого есть отдельная кнопка). */
  renderManager.zoomCameraToBox(sceneManager.sceneBox, 1.0)
  renderManager.requestUpdate(true)
}

function clearSelection() {
  if (visibilityMode.value !== 'none') resetVisibility()
  applySelection([], { zoom: false })
  if (boundsVisible.value) updateBoundsBox()
  emit('select', [])
}

/* ------------------------------------------- отображение (v1.9): оси/камера/сечение */

function toggleAxes() {
  if (!gridExt || status.value !== 'ready') return
  try {
    gridExt.switchMode()
    axesActive.value = Boolean(gridExt.state?.isActive)
    renderManager?.requestUpdate(true)
  } catch (error) {
    console.warn('[TanglViewer] оси:', error?.message || error)
  }
}

function updateTapeState() {
  if (!tapeTool) return
  if (rulerActive.value && !tapeTool.isActive && areaSelectionSupported.value) areaSelectionExt?.enable()
  rulerActive.value = tapeTool.isActive
  const { mode, labelGipText } = tapeTool.measure
  rulerResult.value = tapeTool.isActive && mode === 2 ? formatDistance(labelGipText / 1000) : ''
  rulerHint.value = rulerResult.value || (mode === 1 ? 'Укажите вторую точку на модели' : 'Укажите первую точку на модели')
  updateTapePosition()
}

function updateTapePosition() {
  const viewport = viewportRef.value
  if (!rulerResult.value || !viewport || !tapeTool?.isActive || !renderManager?.camera) {
    rulerPosition.value = null
    return
  }
  const { startGizmo, endGizmo } = tapeTool.measure
  const midpoint = startGizmo.position.clone().lerp(endGizmo.position, 0.5).project(renderManager.camera)
  rulerPosition.value = measurementPosition(midpoint, viewport.clientWidth, viewport.clientHeight)
}

function onTapeClick() {
  if (rulerActive.value) queueMicrotask(updateTapeState)
}

function toggleRuler() {
  if (!tapeTool) return
  if (!tapeTool.isActive) areaSelectionExt?.disable()
  tapeTool.switchMode()
  updateTapeState()
}

function toggleLevels() {
  levelsOpen.value = !levelsOpen.value
  disposeLevelGuides(levelGuides)
  levelGuides = null
  if (levelsOpen.value && sceneManager) {
    const modelLevels = [...sceneManager.models.values()].flatMap((model) => model.levels || [])
    levels.value = modelLevels
      .map((level) => ({ name: level.name, elevation: Number.isFinite(level.elevation) ? level.elevation : level.absoluteElevation }))
      .filter(({ name, elevation }) => name && Number.isFinite(elevation))
    const { min, max } = sceneManager.sceneBox
    const originY = sceneManager.getGlobalOrigin().y
    levelGuides = createLevelGuides({ min: min.toArray(), max: max.toArray() },
      modelLevels.map(({ absoluteElevation }) => absoluteElevation - originY), 1)
    if (levelGuides) renderManager.helpersScene.add(levelGuides)
  }
  renderManager?.requestUpdate(true)
}

function setControllerMode(mode) {
  if (!renderManager?.extMan || status.value !== 'ready') return
  const target = mode === 'fly' ? 'fly' : 'orbit'
  try {
    renderManager.extMan.selectControllerExtension(target)
  } catch (error) {
    console.warn('[TanglViewer] режим камеры:', error?.message || error)
    return
  }
  controllerMode.value = renderManager.extMan.selectedControllerExtName === 'fly' ? 'fly' : 'orbit'
  renderManager.requestUpdate(true)
}

function toggleCrop() {
  if (rulerActive.value) toggleRuler()
  if (!cropExt || status.value !== 'ready') return
  const next = !cropExt.isCropOn
  try {
    cropExt.isCropOn = next
    cropExt.setCrop(next)
    cropActive.value = Boolean(cropExt.isCropOn)
    renderManager?.requestUpdate(true)
  } catch (error) {
    cropActive.value = Boolean(cropExt.isCropOn)
    console.warn('[TanglViewer] сечение:', error?.message || error)
  }
}

/* ------------------------------------------------------- настройки графики */

function applyCurrentGraphicsSettings() {
  if (!renderManager) return
  applyGraphicsSettings({ renderManager, sceneManager, stageEl: stageRef.value }, graphicsSettings.value)
}

function persistGraphicsSettings(value) {
  if (props.graphicsSettings !== null) emit('graphics-change', { ...value })
  else writeGraphicsSettings(value)
}

function patchGraphicsSettings(patch) {
  if (!patch || typeof patch !== 'object') return
  graphicsSettings.value = normalizeGraphicsSettings({ ...graphicsSettings.value, ...patch })
  persistGraphicsSettings(graphicsSettings.value)
  applyCurrentGraphicsSettings()
}

function resetAllGraphicsSettings() {
  graphicsSettings.value = { ...DEFAULT_GRAPHICS_SETTINGS }
  persistGraphicsSettings(graphicsSettings.value)
  applyCurrentGraphicsSettings()
}

function toggleSettings() {
  if (status.value !== 'ready') return
  settingsOpen.value = !settingsOpen.value
}

function closeSettings() {
  settingsOpen.value = false
}

/* ------------------------------------------- свойства элемента (v2.0) */

function withTimeout(promise, milliseconds, message) {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error(message)), milliseconds)
    Promise.resolve(promise).then(
      (value) => { window.clearTimeout(timer); resolve(value) },
      (error) => { window.clearTimeout(timer); reject(error) },
    )
  })
}

function clearPropertyState() {
  propertyElement.value = null
  propertyRows.value = []
  propertyTree.value = EMPTY_PROPERTY_TREE
  propertyError.value = ''
  propertyLoading.value = false
}

/** Новое выделение: запомнить цели панели и (если она открыта) загрузить первый элемент. */
function refreshPropertyTargets() {
  const next = Array.from(new Set((appliedViewerNums || [])
    .map((value) => Number(value))
    .filter((value) => Number.isFinite(value))))
  propertyTargets.value = next
  /* Новое выделение всегда начинаем с первого элемента. */
  propertyIndex.value = 0
  if (!next.length) {
    propertySeq += 1
    clearPropertyState()
    return
  }
  if (propertiesOpen.value) loadElementProperties()
}

async function loadElementProperties() {
  const seq = ++propertySeq
  if (!propertiesOpen.value || status.value !== 'ready' || !propertyTargets.value.length) {
    if (!propertyTargets.value.length) clearPropertyState()
    return
  }
  const index = Math.min(Math.max(0, propertyIndex.value), propertyTargets.value.length - 1)
  if (index !== propertyIndex.value) propertyIndex.value = index
  const target = propertyTargets.value[index]
  propertyLoading.value = true
  propertyError.value = ''
  propertyRows.value = []
  propertyTree.value = EMPTY_PROPERTY_TREE
  try {
    /* Метадерево грузится параллельно со сценой; ждём его, чтобы получить GUID и категорию. */
    if (metaLoadPromise) {
      await withTimeout(metaLoadPromise, 25_000, 'Метаданные Tangl не загрузились за 25 секунд.')
    }
    if (seq !== propertySeq || disposed) return
    if (!metaManager) throw new Error('Метаданные Tangl ещё недоступны.')

    const node = metaManager.getNodeByElNum?.(target)
    let breadcrumb = []
    try {
      metaManager.traverse((treeNode, parents) => {
        if (treeNode?.elNum === target) {
          breadcrumb = [...(parents || []), treeNode]
            .map((item) => item?.name || item?.guid)
            .filter(Boolean)
        }
      }, [target])
    } catch { /* дерево может быть ещё не готово — заголовок не критичен */ }

    const guid = metaManager.getElementGuid?.(target) || node?.guid || ''
    const data = await withTimeout(
      metaManager.getElementMetaByNumbers(target),
      25_000,
      'Tangl не вернул параметры элемента за 25 секунд.',
    )
    if (seq !== propertySeq || disposed) return

    const resolved = fromViewerElNum(target)
    const model = metaManager.models?.get(resolved.modelVersionId)
    propertyElement.value = {
      elNum: target,
      localElNum: resolved.elNum,
      modelVersionId: resolved.modelVersionId,
      modelName: model?.name || sceneManager?.models?.get(resolved.modelVersionId)?.name || '',
      guid: guid || data?.Guid || data?.ElementGuid || '',
      name: node?.name || data?.Name || data?.Type || data?.Category || '',
      category: node?.category || data?.Category || data?.Meta?.Element?.Category || '',
      type: node?.type || data?.Type || data?.Meta?.Element?.Type || '',
      id: node?.id || data?.Id || data?.ElementId || '',
      breadcrumb,
    }
    propertyRows.value = normalizePropertyRows(data)
    propertyTree.value = buildPropertyTree(data)
    propertyLoading.value = false
  } catch (error) {
    if (seq !== propertySeq || disposed) return
    clearPropertyState()
    propertyError.value = error?.message || String(error)
  }
}

function stepProperty(delta) {
  const total = propertyTargets.value.length
  if (total < 2) return
  const next = Math.min(total - 1, Math.max(0, propertyIndex.value + delta))
  if (next === propertyIndex.value) return
  propertyIndex.value = next
  loadElementProperties()
}

function toggleProperties() {
  if (status.value !== 'ready') return
  if (props.propertiesHost) {
    emit('toggle-properties')
    return
  }
  propertiesOpen.value = !propertiesOpen.value
  if (propertiesOpen.value) {
    loadElementProperties()
  } else {
    propertySeq += 1
    propertyLoading.value = false
  }
}

function closeProperties() {
  if (props.propertiesHost) {
    emit('collapse-properties')
    return
  }
  propertiesOpen.value = false
  propertySeq += 1
  propertyLoading.value = false
}

function retry() {
  if (disposed) return
  destroyManagers()
  loadVersions(sceneVersions.value)
}

/* --------------------------------------------------------------- hotkeys */

const rootRef = ref(null)

function isEditableTarget(target) {
  if (!target) return false
  const tag = String(target.tagName || '').toLowerCase()
  return tag === 'input' || tag === 'textarea' || tag === 'select' || target.isContentEditable
}

function onHotkey(event) {
  if (!props.active || disposed || status.value !== 'ready') return
  if (event.repeat) return
  if (event.ctrlKey || event.metaKey || event.altKey) return
  const root = rootRef.value
  const active = document.activeElement
  /* Работаем, только если фокус внутри компонента/на body (не перехватываем ввод на странице). */
  if (active && active !== document.body && root && !root.contains(active)) return
  if (isEditableTarget(active)) return
  switch (event.key) {
    case 'i': case 'I': case 'и': case 'И':
      isolateSelection(); event.preventDefault(); break
    case 'h': case 'H': case 'р': case 'Р':
      hideSelection(); event.preventDefault(); break
    case 'f': case 'F': case 'а': case 'А':
      focusSelection(); event.preventDefault(); break
    case 'b': case 'B': case 'и': case 'И':
      toggleBoundsBox(); event.preventDefault(); break
    case 'Escape':
      if (rulerActive.value) {
        if (tapeTool?.isActive) toggleRuler()
        else updateTapeState()
      } else if (settingsOpen.value) {
        settingsOpen.value = false
      } else if (!areaSelectionExt?.isDragging) {
        /* Во время протяжки рамки Esc отменяет именно её (обрабатывает расширение на keyup),
           не сбрасывая предыдущее выделение. */
        clearSelection()
      }
      event.preventDefault(); break
    default:
      break
  }
}

/* --------------------------------------------------------------- lifecycle */

let viewportObserver

function resizeViewer() {
  if (!props.active || disposed || !managersReady || status.value !== 'ready') return
  renderManager?.onResize?.()
  renderManager?.requestUpdate?.(true)
}

onMounted(() => {
  loadVersions(sceneVersions.value)
  viewportObserver = new ResizeObserver(resizeViewer)
  if (viewportRef.value) viewportObserver.observe(viewportRef.value)
  window.addEventListener('keydown', onHotkey)
})

/* Возврат на «Общее» из другого раздела отчёта: DOM снова в документе. */
onActivated(() => {
  if (disposed) return
  if (managersReady && status.value === 'ready') {
    try {
      renderManager?.onResize?.()
      renderManager?.requestUpdate?.(true)
    } catch {
      /* размеры обновятся при следующем рендере */
    }
    return
  }
  if (sceneVersions.value.length && status.value !== 'loading' && status.value !== 'waiting-session') {
    loadVersions(sceneVersions.value)
  }
})

onBeforeUnmount(() => {
  disposed = true
  loadSeq += 1
  propertySeq += 1
  viewportObserver?.disconnect()
  window.removeEventListener('keydown', onHotkey)
  disposeBoundsHelper()
  destroyManagers()
})

watch(() => props.active, resizeViewer, { flush: 'post' })

watch(
  () => [props.versionId, JSON.stringify(props.versions || [])],
  (value, previous) => {
    if (value[0] === previous?.[0] && value[1] === previous?.[1]) return
    if (value[0] === loadedVersionId && status.value === 'ready' && !props.versions?.length) return
    loadVersions(sceneVersions.value)
  },
)

watch(
  () => props.session,
  (session, previous) => {
    /* Родитель подгрузил сессию позже, а компонент уже в ошибке «нет сессии» — пробуем снова. */
    if (!session?.token || session === previous) return
    if (status.value === 'error' && /сесси|токен|http 5\d\d/i.test(errorText.value)) retry()
  },
)

watch(
  () => [props.selectedElNums, props.selection],
  () => {
    if (status.value !== 'ready') return
    const source = props.selection?.length ? props.selection : props.selectedElNums
    const incoming = normalizeSelectionInput(source)
    const incomingKeys = incoming.map((item) => item.modelVersionId + ':' + item.elNum)
    if (sameSelection(incomingKeys, appliedKeys)) return
    /* Эхо собственного выделения из сцены приходит в другом порядке (порядок обхода BVH,
       а не ElNum). Сцена уже выделена ровно этими элементами — не переприменяем выделение,
       иначе applySelection() сбросил бы изоляцию/скрытие (баг: рамка после «Изолировать»). */
    if (sameSelectionSet(incomingKeys, appliedKeys)) {
      appliedKeys = incomingKeys
      return
    }
    applySelection(source, { zoom: props.autoZoom })
  },
  { deep: false },
)

watch(
  () => props.graphicsSettings,
  (value) => {
    if (!value) return
    const next = normalizeGraphicsSettings(value)
    if (JSON.stringify(next) === JSON.stringify(graphicsSettings.value)) return
    graphicsSettings.value = next
    applyCurrentGraphicsSettings()
  },
  { deep: true },
)

watch(
  () => props.visibleElements,
  () => {
    if (status.value !== 'ready') return
    syncScopeFilter()
    applyEffectiveVisibility()
    if (boundsVisible.value) updateBoundsBox()
  },
)

defineExpose({
  /** Перезагрузить модель (например, после обновления токена). */
  reload: () => {
    destroyManagers()
    loadVersions(sceneVersions.value)
  },
  /** Текущее выделение в нумерации getTable (числа — single-режим). */
  getSelectedElNums: () => [...appliedCacheNums],
  /** Текущее выделение как [{ modelVersionId, elNum }] (мульти-режим). */
  getSelectionEntries: () => appliedKeys.map((key) => {
    const [modelVersionId, elNum] = key.split(':')
    return { modelVersionId, elNum: Number(elNum) }
  }),
  isMultiModel: () => isMultiModel.value,
  /* task-10: ручки для внешнего UI/тестов */
  isolateSelection: () => isolateSelection(),
  hideSelection: () => hideSelection(),
  showAllElements: () => showAllElements(),
  focusSelection: () => focusSelection(),
  toggleBoundsBox: () => toggleBoundsBox(),
  /* v1.9: инструменты отображения */
  toggleAxes: () => toggleAxes(),
  setControllerMode: (mode) => setControllerMode(mode),
  toggleCrop: () => toggleCrop(),
  /* v2.2: выделение рамкой (включено всегда, кнопок в тулбаре нет) */
  getAreaSelectionState: () => ({
    supported: areaSelectionSupported.value,
    enabled: Boolean(areaSelectionExt?.state?.enabled),
    mode: 'box',
    includeSubElements: Boolean(areaSelectionExt?.state?.includeSubElements),
    liveUpdate: Boolean(areaSelectionExt?.state?.liveUpdate),
    picked: Number(areaSelectionExt?.lastPickedCount) || 0,
  }),
  toggleSettings: () => toggleSettings(),
  closeSettings: () => closeSettings(),
  getGraphicsSettings: () => ({ ...graphicsSettings.value }),
  setGraphicsSettings: (patch) => patchGraphicsSettings(patch),
  resetGraphicsSettings: () => resetAllGraphicsSettings(),
  /* v2.0: свойства выбранного элемента */
  toggleProperties: () => toggleProperties(),
  closeProperties: () => closeProperties(),
  stepProperty: (delta) => stepProperty(delta),
  getPropertiesState: () => ({
    open: propertiesOpen.value && !props.propertiesCollapsed,
    loading: propertyLoading.value,
    error: propertyError.value,
    element: propertyElement.value ? { ...propertyElement.value } : null,
    rows: propertyRows.value.length,
    /* дерево: листья = параметры-значения, группы = раскрываемые объекты */
    leaves: propertyTree.value.leaves,
    groups: propertyTree.value.groups.length,
    roots: propertyTree.value.roots.length,
    index: propertyIndex.value,
    total: propertyTargets.value.length,
    targets: [...propertyTargets.value],
    sample: propertyRows.value.slice(0, 5),
  }),
  getVisibilityState: () => {
    const hidden = countHiddenElements()
    return {
      mode: visibilityMode.value,
      hidden,
      total: sceneManager?.elementDatas?.size ?? 0,
      filterActive: scopeFilterActive.value,
      filterVisible: scopeVisibleViewerNums ? scopeVisibleViewerNums.size : null,
      selection: [...appliedCacheNums],
      viewerNums: [...appliedViewerNums],
      boundsVisible: boundsVisible.value,
      boundsAttached: Boolean(boundsHelper?.parent),
      boundsHelperName: boundsHelper?.name || null,
      axesActive: axesActive.value,
      controllerMode: controllerMode.value,
      cropActive: cropActive.value,
      settingsOpen: settingsOpen.value,
      graphics: { ...graphicsSettings.value },
    }
  },
  /** Сцены/менеджеры — для отладки. */
  getManagers: () => ({ sceneManager, metaManager, renderManager }),
})
</script>

<template>
  <div ref="rootRef" class="tanglv" :style="rootStyle">
    <div class="tanglv__bar">
      <span class="tanglv__model ellipsis" :title="modelName">{{ modelName || 'Tangl Viewer' }}</span>
      <span class="tanglv__status" :class="'is-' + status">{{ statusLine }}</span>
      <span class="tanglv__spacer" />

      <div class="tanglv__tools" role="toolbar" aria-label="Инструменты 3D-вьюера">
        <button
          type="button"
          class="tanglv__tool"
          data-tool="fit-all"
          :disabled="status !== 'ready'"
          title="Вписать всю модель в окно (Сбросить вид)"
          aria-label="Сбросить вид (вписать всю модель)"
          @click="resetView"
        >
          <ViewerIcon name="fit-all" />
        </button>
        <button
          type="button"
          class="tanglv__tool"
          data-tool="focus"
          :disabled="status !== 'ready'"
          title="Приблизить камеру к выделенным элементам (F)"
          aria-label="Показать выделение (Фокус)"
          @click="focusSelection"
        >
          <ViewerIcon name="focus" />
        </button>

        <span class="tanglv__divider" aria-hidden="true" />

        <button
          type="button"
          class="tanglv__tool"
          data-tool="isolate"
          :class="{ 'is-active': visibilityMode === 'isolate' }"
          :disabled="!canActOnSelection"
          :aria-pressed="visibilityMode === 'isolate'"
          title="Оставить только выделенные элементы, остальные скрыть (I)"
          aria-label="Изолировать"
          @click="isolateSelection"
        >
          <ViewerIcon name="isolate" />
        </button>
        <button
          type="button"
          class="tanglv__tool"
          data-tool="hide"
          :class="{ 'is-active': visibilityMode === 'hide' }"
          :disabled="!canActOnSelection"
          :aria-pressed="visibilityMode === 'hide'"
          title="Скрыть выделенные элементы (H)"
          aria-label="Скрыть"
          @click="hideSelection"
        >
          <ViewerIcon name="hide" />
        </button>
        <button
          type="button"
          class="tanglv__tool"
          data-tool="show-all"
          :disabled="status !== 'ready' || !visibilityActive"
          title="Показать все элементы модели (снять изоляцию/скрытие)"
          aria-label="Показать всё"
          @click="showAllElements"
        >
          <ViewerIcon name="eye" />
        </button>
        <button
          type="button"
          class="tanglv__tool"
          data-tool="clear-selection"
          :disabled="!canActOnSelection"
          title="Снять выделение (Esc)"
          aria-label="Снять выделение"
          @click="clearSelection"
        >
          <ViewerIcon name="close" />
        </button>

        <span class="tanglv__divider" aria-hidden="true" />

        <button
          type="button"
          class="tanglv__tool"
          data-tool="orbit"
          :class="{ 'is-active': controllerMode === 'orbit' }"
          :disabled="status !== 'ready'"
          :aria-pressed="controllerMode === 'orbit'"
          title="Режим вращения модели (орбита)"
          aria-label="Орбита"
          @click="setControllerMode('orbit')"
        >
          <ViewerIcon name="orbit" />
        </button>
        <button
          type="button"
          class="tanglv__tool"
          data-tool="fly"
          :class="{ 'is-active': controllerMode === 'fly' }"
          :disabled="status !== 'ready'"
          :aria-pressed="controllerMode === 'fly'"
          title="Свободное перемещение по модели (полёт)"
          aria-label="Полёт"
          @click="setControllerMode('fly')"
        >
          <ViewerIcon name="fly" />
        </button>

        <span class="tanglv__divider" aria-hidden="true" />

        <button
          type="button"
          class="tanglv__tool"
          data-tool="crop"
          :class="{ 'is-active': cropActive }"
          :disabled="status !== 'ready'"
          :aria-pressed="cropActive"
          title="Рамка сечения: включить/выключить"
          aria-label="Сечение"
          @click="toggleCrop"
        >
          <ViewerIcon name="crop" />
        </button>
        <button
          type="button"
          class="tanglv__tool"
          data-tool="axes"
          :class="{ 'is-active': axesActive }"
          :disabled="status !== 'ready'"
          :aria-pressed="axesActive"
          title="Показать/скрыть оси модели"
          aria-label="Оси"
          @click="toggleAxes"
        >
          <ViewerIcon name="axes" />
        </button>
        <button type="button" class="tanglv__tool" data-tool="ruler" :class="{ 'is-active': rulerActive }"
          :disabled="status !== 'ready' || !rulerSupported" :aria-pressed="rulerActive"
          title="Измерить расстояние" aria-label="Линейка" @click="toggleRuler">
          <Icon name="ruler" :size="16" />
        </button>
        <button type="button" class="tanglv__tool" data-tool="levels" :class="{ 'is-active': levelsOpen }"
          :disabled="status !== 'ready'" :aria-expanded="levelsOpen"
          title="Уровни модели" aria-label="Уровни" @click="toggleLevels">
          <Icon name="levels" :size="16" />
        </button>
        <button
          type="button"
          class="tanglv__tool"
          data-tool="bounds"
          :class="{ 'is-active': boundsVisible }"
          :disabled="status !== 'ready'"
          :aria-pressed="boundsVisible"
          title="Показать/скрыть 3D-куб границ выделения (или всей сцены) (B)"
          aria-label="Куб границ"
          @click="toggleBoundsBox"
        >
          <ViewerIcon name="bounds" />
        </button>

        <span class="tanglv__divider" aria-hidden="true" />

        <button
          type="button"
          class="tanglv__tool"
          data-tool="properties"
          :class="{ 'is-active': propertiesOpen && !propertiesCollapsed }"
          :disabled="status !== 'ready'"
          :aria-pressed="propertiesOpen && !propertiesCollapsed"
          title="Свойства выбранного элемента из Tangl"
          aria-label="Свойства элемента"
          @click="toggleProperties"
        >
          <ViewerIcon name="properties" />
        </button>
        <button
          type="button"
          class="tanglv__tool"
          data-tool="settings"
          :class="{ 'is-active': settingsOpen }"
          :disabled="status !== 'ready'"
          :aria-pressed="settingsOpen"
          title="Настройки графики: фон, качество, эффекты, камера"
          aria-label="Настройки графики"
          :aria-expanded="settingsOpen"
          @click="toggleSettings"
        >
          <ViewerIcon name="settings" />
        </button>
      </div>
    </div>

    <div ref="stageRef" class="tanglv__stage">
      <div ref="viewportRef" class="tanglv__viewport">
        <div :id="hostId" class="tanglv__host" />
        <div :id="cubeId" class="tanglv__cube" />
        <ViewerLevels v-if="levelsOpen && status === 'ready'" class="tanglv__levels" :levels="levels" />
        <MeasurementLabel v-if="rulerActive && rulerResult && rulerPosition && status === 'ready'"
          :result="rulerResult" :x="rulerPosition.x" :y="rulerPosition.y" />
        <div v-if="rulerActive && status === 'ready'" class="tanglv__ruler" role="status">{{ rulerHint }}</div>

        <ViewerGraphicsPanel
          v-if="settingsOpen && status === 'ready'"
          :settings="graphicsSettings"
          @close="closeSettings"
          @update="patchGraphicsSettings"
          @reset="resetAllGraphicsSettings"
        />

        <div v-if="showOverlay" class="tanglv__overlay" :class="{ 'is-error': status === 'error' }">
          <template v-if="status === 'error'">
            <span class="tanglv__error-icon">!</span>
            <p class="tanglv__overlay-text">{{ errorText }}</p>
            <button type="button" class="tanglv__btn tanglv__btn--primary" @click="retry">Повторить</button>
          </template>
          <template v-else>
            <span v-if="status !== 'idle'" class="tanglv__spinner" />
            <p class="tanglv__overlay-text">{{ overlayText }}</p>
            <p v-if="status === 'loading'" class="tanglv__hint">
              Первая загрузка версии может занять несколько минут — Tangl готовит геометрию.
            </p>
          </template>
        </div>
      </div>

      <Teleport :to="propertiesHost || 'body'" :disabled="!propertiesHost">
        <ViewerPropertiesPanel
          v-if="propertiesOpen && status === 'ready'"
          :embedded="Boolean(propertiesHost)"
          :element="propertyElement"
          :tree="propertyTree"
          :loading="propertyLoading"
          :error="propertyError"
          :index="propertyIndex"
          :total="propertyTargets.length"
          @close="closeProperties"
          @prev="stepProperty(-1)"
          @next="stepProperty(1)"
          @retry="loadElementProperties"
        />
      </Teleport>
    </div>
  </div>
</template>

<style scoped>
.tanglv__levels { position: absolute; z-index: 3; left: 8px; top: 8px; }
.tanglv__ruler {
  position: absolute;
  z-index: 3;
  left: 8px;
  bottom: 8px;
  padding: 5px 8px;
  color: var(--pbi-fg);
  background: var(--pbi-surface);
  border: 1px solid var(--pbi-border);
  border-radius: 4px;
  pointer-events: none;
}

.tanglv {
  display: flex;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
  overflow: hidden;
  background: var(--pbi-surface-alt, #faf9f8);
  color: var(--pbi-fg, #201f1e);
  font-family: var(--pbi-font, 'Segoe UI', system-ui, sans-serif);
  box-sizing: border-box;
}

.tanglv__bar {
  display: flex;
  align-items: center;
  gap: 4px;
  flex: 0 0 auto;
  flex-wrap: wrap;
  min-height: 28px;
  padding: 3px 6px;
  border-bottom: 1px solid var(--pbi-border, #e1dfdd);
  background: var(--pbi-surface, #ffffff);
  font-size: var(--pbi-fs-small, 11px);
  row-gap: 2px;
}

.tanglv__model {
  color: var(--pbi-fg-2, #605e5c);
  max-width: 200px;
  flex: 0 1 auto;
  min-width: 0;
}

.tanglv__status {
  color: var(--pbi-fg-2, #605e5c);
  white-space: nowrap;
}

.tanglv__status.is-ready {
  color: var(--pbi-accent-dark, #12239e);
}

.tanglv__status.is-error {
  color: #a4262c;
}

.tanglv__spacer {
  flex: 1 1 auto;
}

/* Тулбар в стиле BudgetCalculation: компактные иконки с подсказками и разделителями. */
.tanglv__tools {
  display: flex;
  align-items: center;
  gap: 1px;
  flex: 0 1 auto;
  flex-wrap: wrap;
}

.tanglv__divider {
  flex: 0 0 auto;
  width: 1px;
  height: 16px;
  margin: 0 3px;
  background: var(--pbi-border, #e1dfdd);
}

.tanglv__tool {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
  width: 24px;
  height: 22px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: var(--pbi-radius-sm, 2px);
  background: transparent;
  color: var(--pbi-fg-2, #605e5c);
  cursor: pointer;
}

.tanglv__tool:hover:not(:disabled) {
  border-color: var(--pbi-border, #e1dfdd);
  background: var(--pbi-surface-alt, #f3f2f1);
  color: var(--pbi-accent-dark, #12239e);
}

.tanglv__tool.is-active {
  border-color: var(--pbi-accent, #118dff);
  background: var(--pbi-accent-tint, rgba(17, 141, 255, 0.12));
  color: var(--pbi-accent-dark, #12239e);
}

.tanglv__tool:disabled {
  opacity: 0.35;
  cursor: default;
}

.tanglv__tool:focus-visible {
  outline: 1px solid var(--pbi-accent, #118dff);
  outline-offset: 1px;
}

.tanglv__btn {
  flex: 0 0 auto;
  height: 21px;
  padding: 0 6px;
  border: 1px solid var(--pbi-border-strong, #c8c6c4);
  border-radius: var(--pbi-radius-sm, 2px);
  background: var(--pbi-surface, #ffffff);
  color: var(--pbi-fg, #201f1e);
  font: inherit;
  font-size: var(--pbi-fs-small, 11px);
  line-height: 1;
  cursor: pointer;
  white-space: nowrap;
}

.tanglv__btn:hover:not(:disabled) {
  border-color: var(--pbi-accent, #118dff);
  color: var(--pbi-accent-dark, #12239e);
}

.tanglv__btn.is-active {
  border-color: var(--pbi-accent, #118dff);
  background: var(--pbi-accent-tint, rgba(17, 141, 255, 0.12));
  color: var(--pbi-accent-dark, #12239e);
  font-weight: 600;
}

.tanglv__btn:disabled {
  opacity: 0.45;
  cursor: default;
}

.tanglv__btn--primary {
  border-color: var(--pbi-accent, #118dff);
  background: var(--pbi-accent, #118dff);
  color: #fff;
}

.tanglv__stage {
  position: relative;
  display: flex;
  flex: 1 1 auto;
  min-height: 0;
  min-width: 0;
  overflow: hidden;
  background: #f5f4f2;
}

/* 3D-область слева; панель свойств занимает правую часть stage. */
.tanglv__viewport {
  position: relative;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  background: transparent;
}

/* Библиотека принудительно ставит контейнеру inline position: relative,
   поэтому размер задаём через 100% от .tanglv__viewport. */
.tanglv__host {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
}

.tanglv__cube {
  position: absolute;
  right: 10px;
  bottom: 10px;
  width: 74px;
  height: 74px;
  z-index: 3;
}

.tanglv__overlay {
  position: absolute;
  inset: 0;
  z-index: 4;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 16px 22px;
  text-align: center;
  background: rgba(245, 244, 242, 0.94);
  color: var(--pbi-fg-2, #605e5c);
  font-size: 12px;
}

.tanglv__overlay.is-error {
  background: rgba(255, 255, 255, 0.97);
}

.tanglv__overlay-text {
  margin: 0;
  max-width: 460px;
  line-height: 1.45;
}

.tanglv__hint {
  margin: 0;
  max-width: 420px;
  color: var(--pbi-fg-3, #b3b0ad);
  font-size: 11px;
}

.tanglv__error-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border-radius: 50%;
  background: rgba(164, 38, 44, 0.12);
  color: #a4262c;
  font-weight: 700;
  font-size: 15px;
}

.tanglv__spinner {
  width: 22px;
  height: 22px;
  border: 3px solid #d7d5d3;
  border-top-color: var(--pbi-accent, #118dff);
  border-radius: 50%;
  animation: tanglv-spin 0.9s linear infinite;
}

@keyframes tanglv-spin {
  to {
    transform: rotate(360deg);
  }
}

.ellipsis {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
