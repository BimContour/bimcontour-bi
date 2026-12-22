import test from 'node:test'
import assert from 'node:assert/strict'
import {
  Box3, BoxGeometry, Float32BufferAttribute, InstancedBufferAttribute, InstancedMesh,
  Matrix4, Mesh, MeshBasicMaterial, PlaneGeometry, Scene, Vector3,
} from 'three'
import { buildTanglPlan, indexTanglPlan } from '../src/components/semantic/tangl-plan-geometry.js'
import { modelElementKey, normalizeRoomRow, planItemKey, planLabelLines } from '../src/components/semantic/planUtils.js'
import { roomFootprintGeometry } from '../src/components/bimcontour-viewer/core/room-footprints.js'

test('Tangl plan uses scene levels, shared vertices, instance transforms and flat room meshes', () => {
  const scene = new Scene()
  const material = new MeshBasicMaterial()
  const tag = (geometry, elNum) => {
    const count = geometry.getAttribute('position').count
    geometry.setAttribute('_elementnum', new Float32BufferAttribute(new Array(count).fill(elNum), 1))
    geometry.setAttribute('_modelnum', new Float32BufferAttribute(new Array(count).fill(0), 1))
    return geometry
  }
  const wall = new Mesh(tag(new BoxGeometry(4, 3, 0.3), 1), material)
  wall.position.set(2, 1.5, 0)
  scene.add(wall)

  const doorGeometry = new BoxGeometry(1, 2, 0.1)
  doorGeometry.setAttribute('_elementnum', new InstancedBufferAttribute(new Float32Array([2]), 1))
  doorGeometry.setAttribute('_modelnum', new InstancedBufferAttribute(new Float32Array([0]), 1))
  const door = new InstancedMesh(doorGeometry, material, 1)
  door.setMatrixAt(0, new Matrix4().makeRotationY(Math.PI / 2).setPosition(3, 1, 2))
  scene.add(door)

  const roomGeometry = new PlaneGeometry(4, 4)
  roomGeometry.rotateX(-Math.PI / 2)
  const room = new Mesh(tag(roomGeometry, 3), material)
  room.position.set(2, 0, 3)
  scene.add(room)
  const boundingBox = (min, max) => ({ bbox: new Box3(new Vector3(...min), new Vector3(...max)) })
  const manager = {
    scene,
    getGlobalOrigin: () => ({ y: 120 }),
    originalIndices: new Map(),
    models: new Map([['v', {
      geomNumber: 0,
      grids: [{ name: 'A', verts: [0, 0, 4, 0] }, { name: 'A', verts: [4, 0, 0, 0] }],
      levels: [{ name: 'Уровень 1', absoluteElevation: 120 }, { name: 'Уровень 2', absoluteElevation: 123 }],
      elementDatas: new Map([
        [10000001, boundingBox([0, 0, -0.15], [4, 3, 0.15])],
        [10000002, boundingBox([2.95, 0, 1.5], [3.05, 2, 2.5])],
        [10000003, boundingBox([0, 0, 1], [4, 0, 5])],
      ]),
    }]]),
  }
  const data = indexTanglPlan(manager, [{
    versionId: 'v', modelName: 'Demo',
    items: [
      { elNum: 1, category: 'Стена', floor: '1', building: 'A',
        wallWidth: 300, wallDescription: 'Наружная стена', wallCode: '09.02.03' },
      { elNum: 2, category: 'Дверь', tanglGuid: 'door', building: 'A',
        doorRoomType: 'Вход', doorWidth: 1000, doorLength: 100 },
      { elNum: 3, category: 'Помещение', number: '101', name: 'Холл', area: 16, building: '' },
    ],
  }])
  assert.deepEqual(data.floors, [{ building: 'A', floor: '1', rooms: 1, doors: 1 }])
  const plan = buildTanglPlan(data, 'A', '1')
  assert.equal(plan.geometrySource, 'tangl')
  assert.deepEqual(plan.warnings, [])
  assert.equal(plan.items.length, 3)
  assert.deepEqual(plan.axes, [{ name: 'A', path: 'M0.00,15.00 L400.00,15.00', ends: [[0, 15], [400, 15]] }])
  const planDoor = plan.items.find((item) => item.category === 'Дверь')
  assert.match(planDoor.path, /295\.00,165\.00/)
  assert.match(planDoor.path, /305\.00,265\.00/)
  assert.deepEqual(planLabelLines(planDoor), ['Вход', '2\u00a0000 × 1\u00a0000 мм', 'Длина 100 мм'])
  const planWall = plan.items.find((item) => item.category === 'Стена')
  assert.deepEqual(planLabelLines(planWall), ['Наружная стена', '3\u00a0000 × 300 мм'])
  assert.deepEqual(planLabelLines({ ...planWall, wallCode: '09.02' }), planLabelLines(planWall))
  assert.deepEqual(planLabelLines({ ...planWall, wallCode: '09.03' }), [])
  assert.deepEqual(planLabelLines({ ...planWall, wallCode: null }), [])
  const roomPath = plan.items.find((item) => item.number === '101').path
  assert.equal((roomPath.match(/ Z/g) || []).length, 1)
  assert.equal((roomPath.match(/[ML]/g) || []).length, 4)
  const planRoom = plan.items.find((item) => item.number === '101')
  assert.deepEqual(planRoom.labelPoint, [200, 315])
  assert.deepEqual(planLabelLines(planRoom), ['Холл', '№ 101', '16 м²'])
  assert.equal(planItemKey(planRoom), modelElementKey({ modelVersionId: 'v', elNum: 3 }))
  assert.equal(planItemKey(planRoom), normalizeRoomRow({ modelVersionId: 'v', elNum: 3, number: '101' }).key)
  assert.equal(buildTanglPlan(data, 'A', 'Уровень 2'), null)
})

test('a BimContour room boundary creates a pickable footprint with a hole', () => {
  const geometry = roomFootprintGeometry({
    modelVersionId: 'bcv-1', elNum: 9, elevation: 3,
    boundary: '0,0;4,0;4,4;0,4|1,1;2,1;2,2;1,2',
  })
  assert.equal(modelElementKey(geometry), 'bcv-1:9')
  assert.equal(geometry.roomFootprint, true)
  let area = 0
  for (let i = 0; i < geometry.indices.length; i += 3) {
    const [a, b, c] = geometry.indices.slice(i, i + 3).map((vertex) => geometry.positions.slice(vertex * 3, vertex * 3 + 3))
    area += Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])) / 2
  }
  assert.equal(area, 15)
})
