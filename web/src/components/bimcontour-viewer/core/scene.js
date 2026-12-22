import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import {
  boundsMetrics,
  categoryColor,
  hasBounds,
  isItemSelected,
  itemBounds,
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
  constructor(container, { onPick, onReady } = {}) {
    this.container = container
    this.onPick = onPick || (() => {})
    this.onReady = onReady || (() => {})
    this.items = []
    this.pickables = []
    this.materials = new Map()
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
    this.selectionGroup = new THREE.Group()
    this.selectionGroup.name = 'bimcontour-selection'
    this.scene.add(this.selectionGroup)

    this.pointerDown = null
    this.handlePointerDown = (event) => {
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
    this.renderer.setAnimationLoop(() => {
      if (this.disposed) return
      this.controls.update()
      this.renderer.render(this.scene, this.camera)
    })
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

  clearItems() {
    for (const child of [...this.root.children]) {
      this.root.remove(child)
      child.geometry?.dispose?.()
    }
    for (const material of this.materials.values()) material.dispose()
    this.materials.clear()
    this.pickables = []
    this.items = []
  }

  /**
   * Rebuilds the scene from storage geometry items. Bounds-only items are batched into one
   * InstancedMesh per category color; tessellated items become regular meshes.
   */
  setItems(items) {
    if (this.disposed) return
    this.clearItems()
    this.items = Array.isArray(items) ? items : []
    const boxGroups = new Map()

    for (const item of this.items) {
      if (!item || typeof item !== 'object') continue
      const color = categoryColor(item.category)
      const hasMesh = Array.isArray(item.positions) && item.positions.length >= 9
      if (hasMesh) {
        try {
          const geometry = new THREE.BufferGeometry()
          geometry.setAttribute('position', new THREE.Float32BufferAttribute(item.positions, 3))
          if (Array.isArray(item.indices) && item.indices.length >= 3) geometry.setIndex(item.indices)
          geometry.computeVertexNormals()
          geometry.computeBoundingBox()
          geometry.computeBoundingSphere()
          const mesh = new THREE.Mesh(geometry, this.materialFor(color, item.roomFootprint))
          mesh.userData.item = item
          this.root.add(mesh)
          this.pickables.push(mesh)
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
      mesh.userData.instances = group
      this.root.add(mesh)
      this.pickables.push(mesh)
    }

    this.bounds = unionBounds(this.items)
    this.fit()
    let triangles = 0
    for (const item of this.items) triangles += Number(item.triangles) || 0
    this.onReady({ elements: this.items.length, triangles })
  }

  boundsOfSelection(selection) {
    return unionBounds(this.items.filter((item) => isItemSelected(item, selection)))
  }

  /** Draws accent-colored box helpers around selected elements. */
  setSelection(selection) {
    if (this.disposed) return
    for (const child of [...this.selectionGroup.children]) {
      this.selectionGroup.remove(child)
      child.geometry?.dispose?.()
      child.material?.dispose?.()
    }
    for (const item of this.items) {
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
  fit(bounds = this.bounds) {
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

  pick(event, additive) {
    if (!this.pickables.length) {
      if (!additive) this.onPick(null, false)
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
    const hit = this.raycaster.intersectObjects(this.pickables, false)[0]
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
    this.clearItems()
    this.selectionGroup.clear()
    this.controls.dispose()
    this.renderer.dispose()
    this.renderer.domElement.remove()
  }
}
