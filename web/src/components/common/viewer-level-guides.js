import { BufferGeometry, Float32BufferAttribute, LineDashedMaterial, LineSegments } from 'three'

export function createLevelGuides(bounds, elevations, verticalAxis = 2) {
  if (!bounds || !elevations.length) return null
  const { min, max } = bounds
  if (![...min, ...max].every(Number.isFinite)) return null
  const [a, b] = [0, 1, 2].filter((axis) => axis !== verticalAxis)
  const length = Math.max(max[a] - min[a], max[b] - min[b], 1)
  const margin = length * 0.02
  const vertices = []
  for (const elevation of new Set(elevations.filter(Number.isFinite))) {
    const corners = [
      [min[a] - margin, min[b] - margin], [max[a] + margin, min[b] - margin],
      [max[a] + margin, max[b] + margin], [min[a] - margin, max[b] + margin],
    ].map(([x, y]) => {
      const point = []
      point[a] = x
      point[b] = y
      point[verticalAxis] = elevation
      return point
    })
    for (let i = 0; i < corners.length; i++) vertices.push(...corners[i], ...corners[(i + 1) % corners.length])
  }
  if (!vertices.length) return null
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new Float32BufferAttribute(vertices, 3))
  const guides = new LineSegments(geometry, new LineDashedMaterial({
    color: 0x006fbc, dashSize: length * 0.018, gapSize: length * 0.008,
    transparent: true, opacity: 0.65, depthWrite: false,
  }))
  guides.computeLineDistances()
  return guides
}

export function disposeLevelGuides(guides) {
  if (!guides) return
  guides.removeFromParent()
  guides.geometry.dispose()
  guides.material.dispose()
}
