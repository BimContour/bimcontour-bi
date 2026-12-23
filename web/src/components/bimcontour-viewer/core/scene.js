import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { createLevelGuides, disposeLevelGuides } from '../../common/viewer-level-guides.js'
import { measurementPosition } from '../../common/measurement-position.js'
import {
  boundsMetrics,
  categoryColor,
  hasBounds,
  isItemSelected,
  itemBounds,
  selectionKey,
  unionBounds,
} from './geometry.js'

const BACKGROUND = 0xf5f4f2
const SELECTION_COLOR = 0x118dff

/**
 * Imperative Three.js scene behind <BimContourViewer>. Accepts geometry items from
 * BimContour Storage: triangulated meshes (positions/indices in metres) and/or bounds boxes.
 * Coordinates are Revit/BI metres with Z up. All state lives in this class, so the Vue wrapper
 * stays thin and the scene can also be used from plain JavaScript.
 */
export class BimContourScene {
  constructor(container, { onPick, onReady, onMeasure, onMeasurePosition } = {}) {
    this.container = container
    this.onPick = onPick || (() => {})
    this.onReady = onReady || (() => {})
    this.onMeasure = onMeasure || (() => {})
    this.onMeasurePosition = onMeasurePosition || (() => {})
    this.measuring = false
    this.measurePoints = []
    this.measureMidpoint = new THREE.Vector3()
    this.measureProjected = new THREE.Vector3()
    this.lastMeasurePosition = null
    this.levelElevations = []
    this.levelGuides = null
    this.items = []
    this.footprints = []
    this.visibleKeys = null
    this.materials = new Map()
    this.modelBounds = null
    this.bounds = null
    this.disposed = false

    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'high-performance' })
    this.renderer.setPixelRatio(Math.min(globalThis.devicePixelRatio || 1, 2))
    this.renderer.domElement.style.display = 'block'
    this.renderer.domElement.style.width = '100%'
    this.renderer.domElement.style.height = '100%'
    this.renderer.domElement.setAttribute('aria-label', '3D-модель BimContour')
    container.appendChild(this.renderer.domElement)

    this.scene = new THREE.Scene()
    this.scene.background = new THREE.Color(BACKGROUND)
    this.camera = new THREE.PerspectiveCamera(45, 1, 0.01, 100000)
    this.camera.up.set(0, 0, 1)
    this.camera.position.set(12, -12, 10)

    this.controls = new OrbitControls(this.camera, this.renderer.domElement)
    this.controls.enableDamping = true
    this.controls.dampingFactor = 0.09
    this.controls.screenSpacePanning = true
    this.controls.target.set(0, 0, 0)
    this.controls.update()

    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x8f96a3, 2.1))
    const key = new THREE.DirectionalLight(0xffffff, 1.6)
    key.position.set(20, -30, 40)
    this.scene.add(key)
    const fill = new THREE.DirectionalLight(0xffffff, 0.55)
    fill.position.set(-25, 20, -10)
    this.scene.add(fill)

    this.root = new THREE.Group()
    this.root.name = 'bimcontour-model'
    this.scene.add(this.root)
    this.footprintRoot = new THREE.Group()
    this.scene.add(this.footprintRoot)
    this.selectionGroup = new THREE.Group()
    this.selectionGroup.name = 'bimcontour-selection'
    this.scene.add(this.selectionGroup)
    const rulerGeometry = new THREE.BufferGeometry()
    this.rulerLine = new THREE.Line(rulerGeometry, new THREE.LineBasicMaterial({ color: 0x006fbc, depthTest: false }))
    this.rulerMarkers = new THREE.Points(rulerGeometry, new THREE.PointsMaterial({
      color: 0x006fbc, size: 8, sizeAttenuation: false, depthTest: false,
    }))
    this.rulerLine.renderOrder = 1000
    this.rulerMarkers.renderOrder = 1001
    this.scene.add(this.rulerLine, this.rulerMarkers)

    this.pointerDown = null
    this.handlePointerDown = (event) => {
      if (event.button !== 0) return
      this.pointerDown = { x: event.clientX, y: event.clientY }
    }
    this.handlePointerUp = (event) => {
      const start = this.pointerDown
      this.pointerDown = null
      if (!start) return
      if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 4) return
      this.pick(event, event.ctrlKey || event.metaKey || event.shiftKey)
    }
    this.renderer.domElement.addEventListener('pointerdown', this.handlePointerDown)
    this.renderer.domElement.addEventListener('pointerup', this.handlePointerUp)

    this.resizeObserver = new ResizeObserver(() => this.resize())
    this.resizeObserver.observe(container)
    this.resize()
    this.draw = () => {
      if (this.disposed) return
      this.controls.update()
      this.renderer.render(this.scene, this.camera)
      this.updateMeasurePosition()
    }
    this.setActive(true)
  }

  setActive(active) {
    if (active) this.resize()
    this.renderer.setAnimationLoop(active ? this.draw : null)
  }

  resize() {
    if (this.disposed) return
    const width = Math.max(1, this.container.clientWidth || 1)
    const height = Math.max(1, this.container.clientHeight || 1)
    this.renderer.setSize(width, height, false)
    this.camera.aspect = width / height
    this.camera.updateProjectionMatrix()
  }

  materialFor(color, footprint = false) {
    const key = footprint ? `room:${color}` : color
    let material = this.materials.get(key)
    if (!material) {
      material = new THREE.MeshStandardMaterial({
        color,
        roughness: 0.78,
        metalness: 0.04,
        side: THREE.DoubleSide,
        ...(footprint ? { transparent: true, opacity: 0.28, depthWrite: false } : {}),
      })
      this.materials.set(key, material)
    }
    return material
  }

  clearMeshes(group) {
    for (const child of [...group.children]) {
      group.remove(child)
      child.geometry?.dispose?.()
      child.dispose?.()
    }
  }

  addMesh(item, group) {
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(item.positions, 3))
    if (Array.isArray(item.indices) && item.indices.length >= 3) geometry.setIndex(item.indices)
    geometry.computeVertexNormals()
    geometry.computeBoundingBox()
    geometry.computeBoundingSphere()
    const mesh = new THREE.Mesh(geometry, this.materialFor(categoryColor(item.category), item.roomFootprint))
    mesh.userData.item = item
    group.add(mesh)
  }

  /**
   * Rebuilds the scene from storage geometry items. Bounds-only items are batched into one
   * InstancedMesh per category color; tessellated items become regular meshes.
   */
  setItems(items) {
    if (this.disposed) return
    this.setMeasuring(this.measuring)
    this.clearMeshes(this.root)
    this.items = Array.isArray(items) ? items : []
    const boxGroups = new Map()

    for (const item of this.items) {
      if (!item || typeof item !== 'object') continue
      const color = categoryColor(item.category)
      const hasMesh = Array.isArray(item.positions) && item.positions.length >= 9
      if (hasMesh) {
        try {
          this.addMesh(item, this.root)
          continue
        } catch {
          // A malformed mesh falls back to its bounds box below when they are present.
        }
      }
      if (hasBounds(item)) {
        const group = boxGroups.get(color) || []
        group.push(item)
        boxGroups.set(color, group)
      }
    }

    for (const [color, group] of boxGroups) {
      const geometry = new THREE.BoxGeometry(1, 1, 1)
      const mesh = new THREE.InstancedMesh(geometry, this.materialFor(color), group.length)
      const dummy = new THREE.Object3D()
      group.forEach((item, index) => {
        const { center, size } = boundsMetrics(itemBounds(item))
        dummy.position.set(center[0], center[1], center[2])
        dummy.scale.set(size[0], size[1], size[2])
        dummy.rotation.set(0, 0, 0)
        dummy.updateMatrix()
        mesh.setMatrixAt(index, dummy.matrix)
      })
      mesh.instanceMatrix.needsUpdate = true
      mesh.frustumCulled = false
      mesh.computeBoundingSphere()
      mesh.userData.items = group
      mesh.userData.matrices = mesh.instanceMatrix.array.slice()
      this.root.add(mesh)
    }

    this.applyVisibility(this.root)
    this.modelBounds = unionBounds(this.items)
    this.updateBounds()
    this.setLevels(this.levelElevations)
    this.fit()
    let triangles = 0
    for (const item of this.items) triangles += Number(item.triangles) || 0
    this.onReady({ elements: this.items.length, triangles })
  }

  setFootprints(items) {
    if (this.disposed) return
    this.clearMeshes(this.footprintRoot)
    this.footprints = items
    for (const item of items) this.addMesh(item, this.footprintRoot)
    this.applyVisibility(this.footprintRoot)
    const hadBounds = this.bounds
    this.updateBounds()
    if (!hadBounds && this.bounds) this.fit()
  }

  updateBounds() {
    this.bounds = unionBounds(this.modelBounds
      ? [{ bounds: this.modelBounds }, ...this.footprints]
      : this.footprints)
  }

  isVisible(item) {
    return !this.visibleKeys || this.visibleKeys.has(selectionKey(item))
  }

  setVisibleKeys(keys) {
    this.visibleKeys = keys
    this.applyVisibility(this.root)
    this.applyVisibility(this.footprintRoot)
  }

  applyVisibility(group) {
    for (const mesh of group.children) {
      if (!mesh.isInstancedMesh) {
        mesh.visible = this.isVisible(mesh.userData.item)
        continue
      }
      const { items, matrices } = mesh.userData
      if (!this.visibleKeys) {
        mesh.instanceMatrix.array.set(matrices)
        mesh.userData.instances = items
      } else {
        const instances = []
        items.forEach((item, index) => {
          if (!this.isVisible(item)) return
          mesh.instanceMatrix.array.set(matrices.subarray(index * 16, (index + 1) * 16), instances.length * 16)
          instances.push(item)
        })
        mesh.userData.instances = instances
      }
      mesh.count = mesh.userData.instances.length
      mesh.visible = mesh.count > 0
      mesh.instanceMatrix.needsUpdate = true
    }
  }

  visibleItems() {
    return [...this.items, ...this.footprints].filter((item) => this.isVisible(item))
  }

  boundsOfSelection(selection) {
    return unionBounds(this.visibleItems().filter((item) => isItemSelected(item, selection)))
  }

  /** Draws accent-colored box helpers around selected elements. */
  setSelection(selection) {
    if (this.disposed) return
    for (const child of [...this.selectionGroup.children]) {
      this.selectionGroup.remove(child)
      child.geometry?.dispose?.()
      child.material?.dispose?.()
    }
    for (const item of this.visibleItems()) {
      if (!isItemSelected(item, selection)) continue
      const bounds = itemBounds(item)
      const box = new THREE.Box3(
        new THREE.Vector3(bounds.min[0], bounds.min[1], bounds.min[2]),
        new THREE.Vector3(bounds.max[0], bounds.max[1], bounds.max[2]),
      )
      if (box.isEmpty()) continue
      const helper = new THREE.Box3Helper(box, SELECTION_COLOR)
      helper.material.depthTest = false
      helper.material.transparent = true
      helper.material.opacity = 0.95
      helper.renderOrder = 999
      this.selectionGroup.add(helper)
    }
  }

  /** Fits the camera to the whole model or to a given bounds box. */
  fit(bounds = this.visibleKeys ? unionBounds(this.visibleItems()) : this.bounds) {
    if (this.disposed) return
    if (!bounds) {
      this.camera.position.set(12, -12, 10)
      this.controls.target.set(0, 0, 0)
      this.controls.update()
      return
    }
    const { min, max, center, radius } = boundsMetrics(bounds)
    const fov = THREE.MathUtils.degToRad(this.camera.fov)
    const distance = Math.max(radius / Math.sin(fov / 2), 0.5) * 1.15
    const direction = new THREE.Vector3(1, -1.25, 0.75).normalize()
    this.controls.target.set(center[0], center[1], center[2])
    this.camera.position.set(
      center[0] + direction.x * distance,
      center[1] + direction.y * distance,
      center[2] + direction.z * distance,
    )
    this.camera.near = Math.max(radius / 10000, 0.001)
    this.camera.far = Math.max(radius * 100, 1000)
    this.camera.updateProjectionMatrix()
    this.controls.update()
    // Keep min/max referenced for callers reading scene.bounds diagnostics.
    this.lastFit = { min, max }
  }

  focusSelection(selection) {
    const bounds = this.boundsOfSelection(selection)
    if (bounds) this.fit(bounds)
  }

  setMeasuring(active) {
    this.measuring = active
    this.measurePoints = []
    this.drawMeasurement()
  }

  setLevels(elevations) {
    this.levelElevations = elevations
    disposeLevelGuides(this.levelGuides)
    this.levelGuides = createLevelGuides(this.bounds, elevations)
    if (this.levelGuides) this.scene.add(this.levelGuides)
  }

  drawMeasurement() {
    const geometry = new THREE.BufferGeometry().setFromPoints(this.measurePoints)
    this.rulerLine.geometry.dispose()
    this.rulerLine.geometry = geometry
    this.rulerMarkers.geometry = geometry
    this.rulerLine.visible = this.measurePoints.length === 2
    this.rulerMarkers.visible = this.measurePoints.length > 0
    const [a, b] = this.measurePoints
    if (b) this.measureMidpoint.copy(a).lerp(b, 0.5)
    this.onMeasure(this.measurePoints.length, b ? a.distanceTo(b) : null)
    this.updateMeasurePosition()
  }

  updateMeasurePosition() {
    const position = this.measurePoints.length === 2 ? measurementPosition(
      this.measureProjected.copy(this.measureMidpoint).project(this.camera),
      this.renderer.domElement.clientWidth, this.renderer.domElement.clientHeight,
    ) : null
    if (position?.x === this.lastMeasurePosition?.x && position?.y === this.lastMeasurePosition?.y) return
    this.lastMeasurePosition = position
    this.onMeasurePosition(position)
  }

  pick(event, additive) {
    const pickables = [...this.root.children, ...this.footprintRoot.children].filter((mesh) => mesh.visible)
    if (!pickables.length) {
      if (!additive && !this.measuring) this.onPick(null, false)
      return
    }
    const rect = this.renderer.domElement.getBoundingClientRect()
    if (!rect.width || !rect.height) return
    const pointer = new THREE.Vector2(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -((event.clientY - rect.top) / rect.height) * 2 + 1,
    )
    this.raycaster ||= new THREE.Raycaster()
    this.raycaster.setFromCamera(pointer, this.camera)
    const hit = this.raycaster.intersectObjects(pickables, false)[0]
    if (this.measuring) {
      if (!hit) return
      this.measurePoints = this.measurePoints.length === 1 ? [this.measurePoints[0], hit.point] : [hit.point]
      this.drawMeasurement()
      return
    }
    let item = null
    if (hit?.object) {
      if (Array.isArray(hit.object.userData.instances)) item = hit.object.userData.instances[hit.instanceId] || null
      else item = hit.object.userData.item || null
    }
    this.onPick(item, additive)
  }

  dispose() {
    if (this.disposed) return
    this.disposed = true
    this.renderer.setAnimationLoop(null)
    this.resizeObserver.disconnect()
    this.renderer.domElement.removeEventListener('pointerdown', this.handlePointerDown)
    this.renderer.domElement.removeEventListener('pointerup', this.handlePointerUp)
    this.clearMeshes(this.root)
    this.clearMeshes(this.footprintRoot)
    for (const material of this.materials.values()) material.dispose()
    this.materials.clear()
    this.selectionGroup.clear()
    this.rulerLine.geometry.dispose()
    this.rulerLine.material.dispose()
    this.rulerMarkers.material.dispose()
    disposeLevelGuides(this.levelGuides)
    this.controls.dispose()
    this.renderer.dispose()
    this.renderer.domElement.remove()
  }
}
