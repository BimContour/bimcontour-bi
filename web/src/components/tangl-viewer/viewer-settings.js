/**
 * Настройки графики Tangl Viewer: значения по умолчанию, хранение в localStorage
 * и применение к SceneManager/RenderManager библиотеки `tangl-viewer` 0.9.5.
 *
 * Почему отдельный модуль: TanglViewer.vue держит жизненный цикл менеджеров,
 * а этот файл — чистые функции без Vue. Их же удобно дергать из defineExpose и тестов.
 */
import { InstancedLods } from 'tangl-viewer'

export const GRAPHICS_SETTINGS_KEY = 'bimcontour.viewer.graphics.v1'

/**
 * Значения по умолчанию подобраны так, чтобы внешний вид вьюера не менялся:
 * светлый фон, без AA/теней/тумана, перспективная камера 45°.
 */
export const DEFAULT_GRAPHICS_SETTINGS = Object.freeze({
  background: '#f5f4f2',
  antialiasing: false,
  gtao: false,
  edges: false,
  edgesColor: '#111111',
  fog: false,
  shadow: false,
  sky: false,
  sketch: false,
  progressive: true,
  lods: true,
  perspective: true,
  fov: 45,
})

export const BACKGROUND_PRESETS = Object.freeze([
  { label: 'Светлый', value: '#f5f4f2' },
  { label: 'Белый', value: '#ffffff' },
  { label: 'Серый', value: '#d8dce0' },
  { label: 'Тёмный', value: '#24272a' },
])

const BOOLEAN_KEYS = [
  'antialiasing',
  'gtao',
  'edges',
  'fog',
  'shadow',
  'sky',
  'sketch',
  'progressive',
  'lods',
  'perspective',
]

const HEX_RE = /^#[0-9a-f]{6}$/i

/** Безопасное значение цвета: только #rrggbb, иначе fallback. */
export function normalizeHexColor(value, fallback = DEFAULT_GRAPHICS_SETTINGS.background) {
  return HEX_RE.test(String(value || '')) ? String(value).toLowerCase() : fallback
}

/** #rrggbb -> 0xrrggbb (ColorRepresentation для renderManager.setBackgroundColor). */
export function hexToNumber(hex) {
  return Number.parseInt(normalizeHexColor(hex).slice(1), 16)
}

/** Приводит произвольный объект к известной схеме (для localStorage/defineExpose). */
export function normalizeGraphicsSettings(input = {}) {
  const source = input && typeof input === 'object' ? input : {}
  const result = { ...DEFAULT_GRAPHICS_SETTINGS }
  result.background = normalizeHexColor(source.background, DEFAULT_GRAPHICS_SETTINGS.background)
  result.edgesColor = normalizeHexColor(source.edgesColor, DEFAULT_GRAPHICS_SETTINGS.edgesColor)
  for (const key of BOOLEAN_KEYS) {
    if (typeof source[key] === 'boolean') result[key] = source[key]
  }
  const fov = Number(source.fov)
  if (Number.isFinite(fov)) result.fov = Math.min(90, Math.max(20, Math.round(fov)))
  return result
}

/** Читает сохранённые настройки; при ошибке/пустом значении — defaults. */
export function readGraphicsSettings() {
  try {
    const raw = window.localStorage.getItem(GRAPHICS_SETTINGS_KEY)
    if (!raw) return { ...DEFAULT_GRAPHICS_SETTINGS }
    return normalizeGraphicsSettings(JSON.parse(raw))
  } catch {
    return { ...DEFAULT_GRAPHICS_SETTINGS }
  }
}

/** Сохраняет настройки; отсутствие localStorage не должно ломать вьюер. */
export function writeGraphicsSettings(settings) {
  try {
    window.localStorage.setItem(GRAPHICS_SETTINGS_KEY, JSON.stringify(normalizeGraphicsSettings(settings)))
  } catch {
    /* приватный режим/переполнение — настройки остаются на один сеанс */
  }
}

function quietly(action, label) {
  try {
    action()
  } catch (error) {
    console.warn(`[TanglViewer] настройки графики (${label}):`, error?.message || error)
  }
}

/**
 * Применяет настройки к менеджерам библиотеки.
 *
 * renderManager.state — публичное состояние рендера (AA/GTAO/fog/shadow/sky/sketch/edges);
 * sceneManager.showFog/showGroundShadow/isProgressive — сценические флаги (см. SettingsExtension 0.9.5).
 */
export function applyGraphicsSettings({ renderManager, sceneManager, stageEl } = {}, settings) {
  if (!renderManager) return null
  const value = normalizeGraphicsSettings(settings)

  quietly(() => renderManager.setBackgroundColor(hexToNumber(value.background)), 'фон')
  if (stageEl?.style) stageEl.style.backgroundColor = value.background

  const state = renderManager.state
  let cameraModeChanged = false
  let fovChanged = false
  if (state) {
    const antialiasingChanged = state.antialiasing !== value.antialiasing
    state.antialiasing = value.antialiasing
    if (antialiasingChanged) quietly(() => renderManager.onResize?.(), 'antialiasing')
    cameraModeChanged = state.perspective !== value.perspective
    fovChanged = state.fov !== value.fov
    state.gtao = value.gtao
    state.edges = value.edges
    state.edgesColor = value.edgesColor
    state.fog = value.fog
    state.shadow = value.shadow
    state.sky = value.sky
    state.sketchView = value.sketch
    state.progressive = value.progressive
    state.lods = value.lods
    state.perspective = value.perspective
    state.fov = value.fov
  }

  quietly(() => {
    InstancedLods.isUpdateEnabled = value.lods
  }, 'LOD')

  if (sceneManager) {
    const shadowChanged = sceneManager.showGroundShadow !== value.shadow
    sceneManager.showFog = value.fog
    sceneManager.showGroundShadow = value.shadow
    sceneManager.isProgressive = value.progressive
    if (shadowChanged) quietly(() => sceneManager.sceneShadow?.update?.(), 'тени')
  }

  if (cameraModeChanged) {
    quietly(() => {
      const actual = renderManager.setCameraMode(value.perspective)
      if (renderManager.state) renderManager.state.perspective = actual
    }, 'проекция')
    quietly(() => renderManager.cubeControl?.onNavChange?.(), 'куб навигации')
  }
  if (fovChanged) quietly(() => renderManager.setCameraFov(value.fov), 'FOV')

  quietly(() => renderManager.requestUpdate(true), 'перерисовка')
  return value
}
