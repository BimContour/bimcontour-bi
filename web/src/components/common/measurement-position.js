export function measurementPosition(projected, width, height) {
  const { x, y, z } = projected
  if (!width || !height || ![x, y, z].every(Number.isFinite)
    || Math.abs(x) > 1 || Math.abs(y) > 1 || Math.abs(z) > 1) return null
  return {
    x: Math.round((x + 1) * width / 2),
    y: Math.round((1 - y) * height / 2),
  }
}
