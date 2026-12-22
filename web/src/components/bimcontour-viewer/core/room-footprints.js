import { ShapeUtils, Vector2 } from 'three'

function contains(points, point) {
  let inside = false
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const a = points[i]
    const b = points[j]
    if ((a.y > point.y) !== (b.y > point.y)
      && point.x < (b.x - a.x) * (point.y - a.y) / (b.y - a.y) + a.x) inside = !inside
  }
  return inside
}

export function roomFootprintGeometry(room) {
  if (!Number.isFinite(room.elevation) || !room.boundary) return null
  const rings = room.boundary.split('|').map((loop) => {
    const points = []
    for (const token of loop.split(';')) {
      const xy = token.split(',').map(Number)
      if (xy.length !== 2 || !xy.every(Number.isFinite)) continue
      const point = new Vector2(...xy)
      if (!points.at(-1)?.equals(point)) points.push(point)
    }
    if (points.length && points[0].equals(points.at(-1))) points.pop()
    return points
  }).filter((points) => points.length >= 3).map((points) => ({
    points, area: Math.abs(ShapeUtils.area(points)),
  })).sort((a, b) => b.area - a.area)
  const groups = []
  for (let index = 0; index < rings.length; index++) {
    const ring = rings[index]
    const parent = rings.slice(0, index).reverse().find((other) => contains(other.points, ring.points[0]))
    ring.depth = parent ? parent.depth + 1 : 0
    if (ring.depth % 2) parent.holes.push(ring.points)
    else {
      ring.holes = []
      groups.push(ring)
    }
  }
  const positions = []
  const indices = []
  for (const group of groups) {
    const offset = positions.length / 3
    const faces = ShapeUtils.triangulateShape(group.points, group.holes)
    for (const points of [group.points, ...group.holes]) {
      for (const point of points) positions.push(point.x, point.y, room.elevation + 0.015)
    }
    for (const face of faces) indices.push(...face.map((index) => offset + index))
  }
  if (!indices.length) return null
  return { ...room, positions, indices, roomFootprint: true }
}
