/**
 * Pure geometry helpers of BimContour Viewer. No DOM/WebGL here, so they are covered
 * by unit tests and reused by both the Vue component and the storage loader.
 */

/** Readable palette for model categories (stable for both themes). */
export const CATEGORY_PALETTE = [
  '#5b8def', '#e6a23c', '#67c23a', '#d96b8a', '#8e7cc3', '#4fb3bf',
  '#c98b5a', '#7d8fa9', '#b5c95b', '#cf7ad9', '#57a6d9', '#e17c61',
]

export const EMPTY_BOUNDS = Object.freeze({
  min: Object.freeze([0, 0, 0]),
  max: Object.freeze([0, 0, 0]),
})

/** Deterministic category color: the same category always gets the same palette entry. */
export function categoryColor(category) {
  const text = String(category || 'Без категории')
  let hash = 0
  for (let i = 0; i < text.length; i += 1) hash = ((hash * 31) + text.charCodeAt(i)) >>> 0
  return CATEGORY_PALETTE[hash % CATEGORY_PALETTE.length]
}

/** Whether a geometry item has a usable bounds box. */
export function hasBounds(item) {
  const b = item?.bounds
  return Boolean(
    b && Array.isArray(b.min) && Array.isArray(b.max) && b.min.length === 3 && b.max.length === 3
      && [...b.min, ...b.max].every((value) => typeof value === 'number' && Number.isFinite(value)),
  )
}

/** Compute an item's axis-aligned bounds in metres from `bounds` or from mesh positions. */
export function itemBounds(item) {
  if (hasBounds(item)) {
    const min = item.bounds.min.map((value, axis) => Math.min(value, item.bounds.max[axis]))
    const max = item.bounds.max.map((value, axis) => Math.max(value, item.bounds.min[axis]))
    return { min, max }
  }
  const positions = item?.positions
  if (!Array.isArray(positions) || positions.length < 9) return { min: [0, 0, 0], max: [0, 0, 0] }
  const min = [Infinity, Infinity, Infinity]
  const max = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i + 2 < positions.length; i += 3) {
    for (let axis = 0; axis < 3; axis += 1) {
      const value = positions[i + axis]
      if (!Number.isFinite(value)) continue
      if (value < min[axis]) min[axis] = value
      if (value > max[axis]) max[axis] = value
    }
  }
  if (!min.every(Number.isFinite)) return { min: [0, 0, 0], max: [0, 0, 0] }
  return { min, max }
}

/** Union of many item bounds; returns null for an empty list. */
export function unionBounds(items) {
  let min = null
  let max = null
  for (const item of items || []) {
    const bounds = itemBounds(item)
    if (!min) {
      min = [...bounds.min]
      max = [...bounds.max]
      continue
    }
    for (let axis = 0; axis < 3; axis += 1) {
      if (bounds.min[axis] < min[axis]) min[axis] = bounds.min[axis]
      if (bounds.max[axis] > max[axis]) max[axis] = bounds.max[axis]
    }
  }
  return min ? { min, max } : null
}

/** Size and centre of a bounds box; degenerate boxes get a small positive size. */
export function boundsMetrics(bounds) {
  const min = bounds?.min || [0, 0, 0]
  const max = bounds?.max || [0, 0, 0]
  const size = [0, 1, 2].map((axis) => Math.max(1e-6, max[axis] - min[axis]))
  const center = [0, 1, 2].map((axis) => (max[axis] + min[axis]) / 2)
  const radius = Math.hypot(size[0], size[1], size[2]) / 2
  return { min: [...min], max: [...max], size, center, radius }
}

/** A stable selection key across models: version + ElNum, or GUID when ElNum is absent. */
export function selectionKey(item) {
  if (item?.elNum !== undefined && item?.elNum !== null) {
    return `${item.modelVersionId ?? ''}:${item.elNum}`
  }
  return `guid:${item?.guid ?? ''}`
}

/** Does the item match an entry of the selection prop ({modelVersionId?, elNum})? */
export function isItemSelected(item, selection) {
  if (!Array.isArray(selection) || !selection.length) return false
  return selection.some((entry) => {
    if (entry && typeof entry === 'object') {
      if (entry.guid && entry.guid === item.guid) return true
      if (entry.elNum === undefined || entry.elNum === null) return false
      if (entry.elNum !== item.elNum) return false
      if (entry.modelVersionId && item.modelVersionId) return entry.modelVersionId === item.modelVersionId
      return true
    }
    return entry === item.elNum
  })
}
