/**
 * Snapping ruler points to plan contour corners.
 * Plan paths are built from M/L segments (layoutPlan), but the parser also
 * understands H/V and relative commands so it does not depend on the format.
 */

const PATH_TOKEN = /[a-zA-Z]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g
const COMMAND = /^[a-zA-Z]$/
/** Sine of the minimum turn: collinear points on a straight line are not corners. */
const MIN_TURN_SIN = 0.02

function samePoint(a, b) {
  return Math.abs(a[0] - b[0]) < 1e-9 && Math.abs(a[1] - b[1]) < 1e-9
}

function compactPoints(points) {
  const result = []
  for (const point of points) {
    if (!result.length || !samePoint(result[result.length - 1], point)) result.push(point)
  }
  return result
}

/**
 * Parse an SVG path `d` into subpaths: [{ points: [[x, y], ...], closed }].
 * Unknown commands (for example curves) are skipped together with their arguments.
 */
export function pathSubpaths(path) {
  if (typeof path !== 'string' || !path.trim()) return []
  const tokens = path.match(PATH_TOKEN) || []
  const subpaths = []
  let cursor = null
  let command = ''
  let x = 0
  let y = 0
  let startX = 0
  let startY = 0
  let index = 0
  let guard = 0

  const readNumber = () => {
    if (index >= tokens.length || COMMAND.test(tokens[index])) return null
    const value = Number(tokens[index++])
    return Number.isFinite(value) ? value : null
  }
  const moveTo = (nx, ny) => {
    x = nx
    y = ny
    startX = nx
    startY = ny
    cursor = { points: [[x, y]], closed: false }
    subpaths.push(cursor)
  }
  const lineTo = (nx, ny) => {
    if (!cursor) return
    x = nx
    y = ny
    cursor.points.push([x, y])
  }

  while (index < tokens.length && guard++ < 1_000_000) {
    if (COMMAND.test(tokens[index])) command = tokens[index++]
    if (!command) break
    const relative = command === command.toLowerCase()
    const upper = command.toUpperCase()

    if (upper === 'M') {
      const first = readNumber()
      const second = readNumber()
      if (first === null || second === null) break
      moveTo(relative ? x + first : first, relative ? y + second : second)
      // Further coordinate pairs after M are implicit L commands.
      command = relative ? 'l' : 'L'
    } else if (upper === 'L') {
      const first = readNumber()
      const second = readNumber()
      if (first === null || second === null) break
      lineTo(relative ? x + first : first, relative ? y + second : second)
    } else if (upper === 'H') {
      const first = readNumber()
      if (first === null) break
      lineTo(relative ? x + first : first, y)
    } else if (upper === 'V') {
      const second = readNumber()
      if (second === null) break
      lineTo(x, relative ? y + second : second)
    } else if (upper === 'Z') {
      if (cursor) {
        cursor.closed = true
        x = startX
        y = startY
      }
      command = ''
    } else {
      // Unknown command: skip its numeric arguments until the next command.
      while (index < tokens.length && !COMMAND.test(tokens[index])) index++
      command = ''
    }
  }

  return subpaths.map((subpath) => ({ ...subpath, points: compactPoints(subpath.points) }))
}

/**
 * Corners of one SVG path. For closed contours these are vertices with a turn;
 * for open contours the start and end points are included as well.
 */
export function pathCorners(path, minTurnSin = MIN_TURN_SIN) {
  const corners = []
  for (const subpath of pathSubpaths(path)) {
    let points = subpath.points
    if (subpath.closed && points.length > 1 && samePoint(points[0], points[points.length - 1])) {
      points = points.slice(0, -1)
    }
    if (points.length < 2) continue
    if (subpath.closed && points.length < 3) continue

    const isCorner = (index) => {
      const previous = points[(index - 1 + points.length) % points.length]
      const current = points[index]
      const next = points[(index + 1) % points.length]
      const ax = previous[0] - current[0]
      const ay = previous[1] - current[1]
      const bx = next[0] - current[0]
      const by = next[1] - current[1]
      const lengthA = Math.hypot(ax, ay)
      const lengthB = Math.hypot(bx, by)
      if (!lengthA || !lengthB) return true
      return Math.abs(ax * by - ay * bx) > minTurnSin * lengthA * lengthB
    }

    if (!subpath.closed) {
      corners.push(points[0])
    }
    const start = subpath.closed ? 0 : 1
    const end = subpath.closed ? points.length : points.length - 1
    for (let index = start; index < end; index++) {
      if (isCorner(index)) corners.push(points[index])
    }
    if (!subpath.closed) corners.push(points[points.length - 1])
  }
  return corners
}

/** Corners of all plan elements; coincident points of adjacent contours are merged. */
export function collectPlanCorners(items) {
  const corners = new Map()
  for (const item of Array.isArray(items) ? items : []) {
    for (const point of pathCorners(item?.path)) {
      const key = `${Math.round(point[0] * 100)},${Math.round(point[1] * 100)}`
      if (!corners.has(key)) corners.set(key, point)
    }
  }
  return [...corners.values()].map(([x, y]) => ({ x, y }))
}

/**
 * Nearest corner within the radius (in screen pixels).
 * matrix is DOMMatrix/getScreenCTM: { a, b, c, d, e, f }.
 */
export function findNearestCorner(corners, clientX, clientY, matrix, radiusPx) {
  if (!Array.isArray(corners) || !corners.length || !matrix || !(radiusPx > 0)) return null
  let best = null
  let bestDistance = radiusPx * radiusPx
  for (const corner of corners) {
    const screenX = matrix.a * corner.x + matrix.c * corner.y + matrix.e
    const screenY = matrix.b * corner.x + matrix.d * corner.y + matrix.f
    const dx = screenX - clientX
    const dy = screenY - clientY
    const distance = dx * dx + dy * dy
    if (distance <= bestDistance) {
      bestDistance = distance
      best = { x: corner.x, y: corner.y }
    }
  }
  return best
}
