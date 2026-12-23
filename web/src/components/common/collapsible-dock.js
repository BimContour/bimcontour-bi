/**
 * Geometry for blocks collapsed into a thin strip.
 * A collapsed block docks to the nearest viewport edge; several strips on the
 * same edge are stacked without overlapping.
 */
import { reactive } from 'vue'

export const DOCK_THICKNESS = 28
export const DOCK_MARGIN = 8
export const DOCK_GAP = 6

/** Strips currently docked to each viewport edge. */
export const edgeDockStacks = reactive({
  left: [],
  right: [],
  top: [],
  bottom: [],
})

export function pickNearestEdge(rect, viewportWidth, viewportHeight) {
  const distances = {
    left: rect.left,
    right: viewportWidth - rect.right,
    top: rect.top,
    bottom: viewportHeight - rect.bottom,
  }
  let best = 'left'
  for (const edge of ['right', 'top', 'bottom']) {
    if (distances[edge] < distances[best]) best = edge
  }
  return best
}

export function isVerticalEdge(edge) {
  return edge === 'left' || edge === 'right'
}

export function dockSpan(edge, rect, viewportWidth, viewportHeight) {
  const vertical = isVerticalEdge(edge)
  const available = (vertical ? viewportHeight : viewportWidth) - DOCK_MARGIN * 2
  const min = Math.min(vertical ? 120 : 160, available)
  const max = Math.min(vertical ? 280 : 300, available)
  const natural = vertical ? rect.height : rect.width
  return Math.max(min, Math.min(max, Math.round(natural) || min))
}

/**
 * Reserve a slot on an edge and return the strip start coordinate along it.
 * center is the original block center along the edge axis.
 */
export function reserveDock(stack, edge, id, span, center, viewportWidth, viewportHeight) {
  const vertical = isVerticalEdge(edge)
  const limit = vertical ? viewportHeight : viewportWidth
  const maxStart = Math.max(DOCK_MARGIN, limit - span - DOCK_MARGIN)
  const clampStart = (value) => Math.min(maxStart, Math.max(DOCK_MARGIN, Math.round(value)))
  const occupied = stack[edge]
  let start = clampStart(center - span / 2)
  const overlaps = (candidate) => occupied.some((entry) => (
    candidate < entry.start + entry.span + DOCK_GAP
    && candidate + span + DOCK_GAP > entry.start
  ))
  let guard = 0
  while (overlaps(start) && guard++ <= occupied.length + 1) {
    const blocking = occupied
      .filter((entry) => start < entry.start + entry.span + DOCK_GAP && start + span + DOCK_GAP > entry.start)
      .sort((a, b) => a.start - b.start)
    start = blocking.length ? blocking[blocking.length - 1].start + blocking[blocking.length - 1].span + DOCK_GAP : start
  }
  if (start > maxStart) {
    // No room below — look for a free gap from top to bottom.
    let candidate = DOCK_MARGIN
    for (const entry of [...occupied].sort((a, b) => a.start - b.start)) {
      if (candidate + span + DOCK_GAP <= entry.start) break
      candidate = Math.max(candidate, entry.start + entry.span + DOCK_GAP)
    }
    start = clampStart(candidate)
  }
  occupied.push({ id, span, start })
  return start
}

export function releaseDock(stack, edge, id) {
  const list = stack[edge]
  if (!list?.length) return
  const index = list.findIndex((entry) => entry.id === id)
  if (index >= 0) list.splice(index, 1)
}

export function releaseDockAnywhere(stack, id) {
  for (const edge of ['left', 'right', 'top', 'bottom']) {
    const list = stack[edge]
    const index = list.findIndex((entry) => entry.id === id)
    if (index >= 0) list.splice(index, 1)
  }
}

/** CSS position of a strip at a viewport edge. */
export function dockStripStyle(edge, entry, viewportWidth, viewportHeight) {
  if (!edge || !entry) return null
  const vertical = isVerticalEdge(edge)
  const thickness = DOCK_THICKNESS
  const limit = vertical ? viewportHeight : viewportWidth
  const maxStart = Math.max(DOCK_MARGIN, limit - entry.span - DOCK_MARGIN)
  const start = Math.min(maxStart, Math.max(DOCK_MARGIN, Math.round(entry.start)))
  return vertical
    ? { position: 'fixed', [edge]: '0', top: `${start}px`, width: `${thickness}px`, height: `${entry.span}px` }
    : { position: 'fixed', [edge]: '0', left: `${start}px`, width: `${entry.span}px`, height: `${thickness}px` }
}
