/**
 * BimContour Storage element properties -> expandable parameter tree.
 *
 * Storage rows carry flat leaf keys whose dotted/bracket path IS the parameter hierarchy:
 *   Pars.Тип.Pars.Профиль.Name
 *   Pars.Тип.Pars.Профиль.Pars.KS_Периметр
 *   Pars.Основа.Pars.Марка
 * Object-valued Revit parameters therefore become groups with child parameters instead of being
 * dropped or rendered as "[object Object]". The builder is pure (no Vue/DOM) and covered by
 * web/tests/bimcontour-properties.test.mjs.
 */

import { splitFieldPath } from '../../pages/positions/fieldUtils.js'

const PATH_SEP = '\u001f'

const ROOT_DEFINITIONS = {
  type: { id: 'type', label: 'Параметры типа' },
  instance: { id: 'instance', label: 'Параметры экземпляра' },
  materials: { id: 'materials', label: 'Материалы' },
  boundings: { id: 'boundings', label: 'Границы' },
  other: { id: 'other', label: 'Прочее' },
}

const ROOT_ORDER = ['type', 'instance', 'materials', 'boundings', 'other']

const BOUNDING_LABELS = {
  Top: 'Верх (Top)',
  Bottom: 'Низ (Bottom)',
  Left: 'Лево (Left)',
  Right: 'Право (Right)',
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export function formatBimContourPropertyValue(value) {
  if (value === null || value === undefined) return ''
  if (typeof value === 'boolean') return value ? 'да' : 'нет'
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : ''
  if (Array.isArray(value)) {
    return value.every((item) => item === null || typeof item !== 'object')
      ? value.map(formatBimContourPropertyValue).filter(Boolean).join(', ')
      : JSON.stringify(value)
  }
  if (typeof value === 'object') return JSON.stringify(value)
  return String(value).trim()
}

/** Splits a storage key into its semantic root and the path below that root. */
export function resolvePropertyPath(key) {
  const segments = splitFieldPath(key)
  if (segments[0] === 'Pars') {
    // The synthetic type-parameter branch has four segments: Pars.Тип.Pars.<name>.
    // The instance parameter literally named "Тип" has only two and must stay an instance leaf.
    if (segments.length >= 4 && segments[1] === 'Тип' && segments[2] === 'Pars') {
      return { root: 'type', segments: segments.slice(3) }
    }
    return { root: 'instance', segments: segments.slice(1) }
  }
  if (segments[0] === 'Materials') return { root: 'materials', segments: segments.slice(1) }
  if (segments[0] === 'Boundings') return { root: 'boundings', segments: segments.slice(1) }
  return { root: 'other', segments }
}

function makeGroup(path, label) {
  return {
    key: label,
    label,
    path,
    isGroup: true,
    value: '',
    children: [],
    childIndex: new Map(),
  }
}

function displayLabel(segment, root, isLeaf) {
  if (root === 'boundings' && isLeaf && BOUNDING_LABELS[segment]) return BOUNDING_LABELS[segment]
  if (root === 'materials') {
    if (!isLeaf && /^\d+$/.test(segment)) return `Материал ${segment}`
    if (isLeaf && segment === 'Volume') return 'объём'
  }
  return segment
}

function addLeaf(current, path, label, scalar) {
  const value = formatBimContourPropertyValue(scalar)
  if (!value) return
  const existing = current.childIndex.get(label)
  if (existing) {
    // A scalar parameter and a group may share the first path token (e.g. instance "Тип" and
    // the synthetic type branch). Keep both the value and the group's children.
    existing.value = value
    return
  }
  const leaf = { key: label, label, path, isGroup: false, value, children: null }
  current.children.push(leaf)
  current.childIndex.set(label, leaf)
}

function addPath(rootNode, root, rawSegments, value) {
  if (rawSegments.length === 0) return
  // Some API consumers may still return nested objects; flatten them into the same tree.
  if (isPlainObject(value)) {
    for (const [childKey, childValue] of Object.entries(value)) {
      addPath(rootNode, root, [...rawSegments, ...splitFieldPath(childKey)], childValue)
    }
    return
  }

  let current = rootNode
  for (let index = 0; index < rawSegments.length; index++) {
    const segment = rawSegments[index]
    if (!segment) continue
    const isLast = index === rawSegments.length - 1
    const path = `${current.path}${PATH_SEP}${segment}`
    const label = displayLabel(segment, root, isLast)
    if (isLast) {
      addLeaf(current, path, label, value)
      return
    }

    let next = current.childIndex.get(label)
    if (!next) {
      next = makeGroup(path, label)
      current.children.push(next)
      current.childIndex.set(label, next)
    } else if (!next.isGroup) {
      next.isGroup = true
      next.children = []
      next.childIndex = new Map()
    }
    current = next
  }
}

function finalizeNode(node, groups) {
  if (!node.isGroup) return node.value ? 1 : 0
  groups.push(node.path)
  for (const child of node.children) {
    child.children?.sort?.((left, right) => {
      if (left.isGroup !== right.isGroup) return left.isGroup ? -1 : 1
      return left.label.localeCompare(right.label, 'ru')
    })
  }
  const leafCount = node.children.reduce((sum, child) => sum + finalizeNode(child, groups), 0)
  if (node.value) leafCount += 1
  delete node.childIndex
  return leafCount
}

/**
 * Builds roots/groups/leaves compatible with viewer-properties.filterPropertyTree and the
 * recursive ViewerPropertyNode renderer.
 */
export function buildBimContourPropertyTree(properties) {
  const raw = isPlainObject(properties) ? properties : {}
  const byRoot = new Map()

  for (const [key, value] of Object.entries(raw)) {
    if (value === null || value === undefined || value === '') continue
    const { root, segments } = resolvePropertyPath(key)
    if (!segments.length) continue
    let rootNode = byRoot.get(root)
    if (!rootNode) {
      const definition = ROOT_DEFINITIONS[root]
      rootNode = makeGroup(definition.id, definition.label)
      byRoot.set(root, rootNode)
    }
    addPath(rootNode, root, segments, value)
  }

  const roots = ROOT_ORDER.map((root) => byRoot.get(root)).filter(Boolean)
  const groups = []
  let leaves = 0
  for (const rootNode of roots) leaves += finalizeNode(rootNode, groups)
  return { roots, groups, leaves }
}
