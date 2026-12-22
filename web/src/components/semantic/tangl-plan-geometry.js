import { Matrix4, Vector3 } from 'three'
import { meshSection, stitchPlanSegments } from '../../../../shared/plan-section.mjs'
import { normalizeFloor } from './planUtils.js'

const MODEL_OFFSET = 10_000_000
const CUT_HEIGHT = 1.20001
const EPSILON = 0.001

function datumAt(levels, bottom) {
  for (let index = levels.length - 1; index >= 0; index--) {
    if (levels[index].height <= bottom + 0.15) return levels[index]
  }
  return null
}

export function indexTanglPlan(manager, models) {
  const rows = new Map()
  const groups = new Map()
  const originY = manager.getGlobalOrigin().y
  for (const model of models) {
    const sceneModel = manager.models.get(model.versionId)
    if (!sceneModel?.elementDatas?.size) continue
    const levels = (sceneModel.levels || []).filter((level) =>
      Number.isFinite(level.absoluteElevation) && normalizeFloor(level.name),
    ).map((level) => ({
      name: normalizeFloor(level.name), height: level.absoluteElevation - originY,
    })).sort((a, b) => a.height - b.height)
    const buildings = [...new Set(model.items.map((row) => row.building).filter(Boolean))]
    const defaultBuilding = buildings.length === 1 ? buildings[0] : model.modelName || model.versionId
    const candidates = []
    const aliases = new Map()
    for (const row of model.items) {
      const elNum = (sceneModel.geomNumber + 1) * MODEL_OFFSET + row.elNum
      const box = sceneModel.elementDatas.get(elNum)?.bbox
      if (!Number.isFinite(box?.min.y) || !Number.isFinite(box?.max.y) || box.min.y > box.max.y) continue
      const building = row.building || defaultBuilding
      const floor = normalizeFloor(row.floor)
      const name = normalizeFloor(row.level)
      const level = levels.find((item) => item.name === name || item.name === floor) || datumAt(levels, box.min.y)
      if (level && floor && floor !== '—') {
        const key = JSON.stringify([building, level.name])
        if (!aliases.has(key)) aliases.set(key, floor)
        else if (aliases.get(key) !== floor) aliases.set(key, null)
      }
      candidates.push({ ...row, versionId: model.versionId, sceneElNum: elNum, box, building, floor, level, levelName: name })
    }
    for (const row of candidates) {
      const alias = row.level && aliases.get(JSON.stringify([row.building, row.level.name]))
      const floor = row.floor && row.floor !== '—' ? row.floor : alias || row.levelName || row.level?.name
      if (!floor || floor === '—') continue
      row.floor = floor
      rows.set(row.sceneElNum, row)
      const key = JSON.stringify([row.building, floor])
      if (!groups.has(key)) groups.set(key, { building: row.building, floor, items: [] })
      groups.get(key).items.push(row)
    }
  }
  const floors = [...groups.values()].map(({ building, floor, items }) => ({
    building, floor, rooms: items.filter((row) => row.category === 'Помещение').length,
    doors: items.filter((row) => row.category === 'Дверь').length,
  })).sort((a, b) => a.building.localeCompare(b.building, 'ru', { numeric: true })
    || a.floor.localeCompare(b.floor, 'ru', { numeric: true }))
  return { manager, rows, groups, floors }
}

function copyTriangle(position, indices, offset, transform, point, target) {
  for (let corner = 0; corner < 3; corner++) {
    const index = indices ? indices[offset + corner] : offset + corner
    point.fromBufferAttribute(position, index).applyMatrix4(transform)
    // Viewer space is Y-up. Map X/-Z to the plan and Y to the section height.
    target.push(point.x, -point.z, point.y)
  }
}

export function collectTanglTriangles(manager, candidates) {
  const collected = new Map()
  const point = new Vector3()
  const instance = new Matrix4()
  const world = new Matrix4()
  const bufferFor = (id) => {
    if (!collected.has(id)) collected.set(id, [])
    return collected.get(id)
  }
  const fullNumber = (element, model, index) => {
    const localId = element.getX(index)
    const modelIndex = model?.getX(index) ?? (manager.models.size === 1 ? 0 : -1)
    return (modelIndex + 1) * MODEL_OFFSET + localId
  }
  function collectInstances(object, geometry, numbers, models, count) {
    const position = geometry?.getAttribute('position')
    if (!position || !numbers) return
    const indices = geometry.getIndex()?.array
    for (let index = 0; index < count; index++) {
      const id = fullNumber(numbers, models, index)
      if (!candidates.has(id)) continue
      object.getMatrixAt(index, instance)
      world.multiplyMatrices(object.matrixWorld, instance)
      const target = bufferFor(id)
      for (let offset = 0; offset + 2 < (indices?.length ?? position.count); offset += 3) {
        copyTriangle(position, indices, offset, world, point, target)
      }
    }
  }
  manager.scene.updateMatrixWorld(true)
  manager.scene.traverse((object) => {
    if (object.isInstancedLods) {
      collectInstances(object, object.meshes[0]?.geometry, object.originalAttributes.get('_elementnum'),
        object.originalAttributes.get('_modelnum'), object.count)
      return
    }
    if (!object.isMesh || object.parent?.isInstancedLods) return
    const geometry = object.geometry
    const position = geometry?.getAttribute('position')
    const numbers = geometry?.getAttribute('_elementnum')
    const models = geometry?.getAttribute('_modelnum')
    if (!position || !numbers) return
    if (object.isInstancedMesh) {
      collectInstances(object, geometry, numbers, models, object.count)
      return
    }
    const indices = manager.originalIndices.get(geometry.uuid) || geometry.getIndex()?.array
    for (let offset = 0; offset + 2 < (indices?.length ?? position.count); offset += 3) {
      const index = indices ? indices[offset] : offset
      const id = fullNumber(numbers, models, index)
      if (candidates.has(id)) copyTriangle(position, indices, offset, object.matrixWorld, point, bufferFor(id))
    }
  })
  return collected
}

function flatRoomOutline(positions) {
  const edges = []
  for (let index = 0; index + 8 < positions.length; index += 9) {
    const a = positions.slice(index, index + 2)
    const b = positions.slice(index + 3, index + 5)
    const c = positions.slice(index + 6, index + 8)
    edges.push([a, b], [b, c], [c, a])
  }
  return stitchPlanSegments(edges, true).filter((path) => path.closed)
}

export function buildTanglPlan(data, building, floor) {
  const group = data.groups.get(JSON.stringify([building, floor]))
  if (!group) return null
  const cuts = new Map()
  for (const row of group.items) {
    if (row.level && !cuts.has(row.versionId)) cuts.set(row.versionId, row.level.height + CUT_HEIGHT)
  }
  const candidates = new Map()
  let estimated = false
  for (const row of data.rows.values()) {
    if (row.building !== building) continue
    const sameFloor = row.floor === floor
    if (!sameFloor && row.category !== 'Стена' && row.category !== 'Колонна') continue
    const { min, max } = row.box
    const levelCut = cuts.get(row.versionId)
    const room = row.category === 'Помещение'
    const flat = max.y - min.y < EPSILON
    if (flat && !room) continue
    let height = levelCut
    if (!(height >= min.y && height <= max.y)) {
      if (!sameFloor || (height !== undefined && !['Помещение', 'Дверь', 'Окно'].includes(row.category))) continue
      height = Math.min(min.y + CUT_HEIGHT, (min.y + max.y) / 2)
      estimated ||= levelCut === undefined
    }
    candidates.set(row.sceneElNum, { row, height, flat })
  }
  const drawn = []
  for (const [id, positions] of collectTanglTriangles(data.manager, candidates)) {
    const { row, height, flat } = candidates.get(id)
    const paths = flat ? flatRoomOutline(positions) : meshSection(positions, null, height)
    if (paths.length) drawn.push({ row, paths })
  }
  if (!drawn.length) return null

  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const { paths } of drawn) {
    for (const { points } of paths) {
      for (const [x, y] of points) {
        minX = Math.min(minX, x)
        maxX = Math.max(maxX, x)
        minY = Math.min(minY, y)
        maxY = Math.max(maxY, y)
      }
    }
  }
  const scale = 100
  const items = drawn.map(({ row, paths }) => ({
    id: row.sceneElNum, modelVersionId: row.versionId, elNum: row.elNum, setId: row.setId,
    building: row.building, floor: row.floor, category: row.category, tanglGuid: row.tanglGuid, name: row.name,
    number: row.number, department: row.department, area: row.area, fill: row.fill, stroke: row.stroke,
    doorType: row.doorType, doorWidth: row.doorWidth, doorHeight: row.doorHeight,
    label: row.number || row.doorType || row.name,
    open: paths.every((path) => !path.closed),
    path: paths.map(({ points, closed }) => points.map(([x, y], i) =>
      `${i ? 'L' : 'M'}${((x - minX) * scale).toFixed(2)},${((maxY - y) * scale).toFixed(2)}`,
    ).join(' ') + (closed ? ' Z' : '')).join(' '),
  }))
  return {
    building, floor, items, geometrySource: 'tangl',
    width: Math.max(1, (maxX - minX) * scale), height: Math.max(1, (maxY - minY) * scale),
    warnings: estimated ? ['Для части элементов отметка среза рассчитана по габаритам.'] : [],
  }
}
