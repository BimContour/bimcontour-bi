/**
 * Утилиты детальных листов «Двери» и «Помещения»: ключи строк/элементов плана,
 * этажи для селекторов, разбор плоских строк помещений.
 */
import { fmtNumber } from '../../utils/format.js'

/** Plan zoom levels: 100% fits the block, the maximum is 1200%. */
export const PLAN_ZOOM_LEVELS = [1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]

/** GUID Tangl для связи Revit-плана и таблицы: lower/trim (как в контракте). */
export function normalizeGuid(value) {
  return String(value ?? '').trim().toLowerCase()
}

export function modelElementKey(item) {
  const version = String(item?.modelVersionId || item?.versionId || '').trim().toLowerCase()
  const elNum = item?.elNum === null || item?.elNum === undefined ? NaN : Number(item.elNum)
  return version && Number.isInteger(elNum) ? `${version}:${elNum}` : ''
}

/** Этаж как строка: «1.0» → «1», «-2» остаётся «-2». */
export function normalizeFloor(value) {
  if (value === null || value === undefined) return ''
  let text = String(value).trim()
  if (!text) return ''
  if (/^-?\d+\.0+$/.test(text)) text = text.replace(/\.0+$/, '')
  return text
}

/** Подпись этажа для селектора: «Этаж 5». */
export function floorLabel(floor) {
  const text = normalizeFloor(floor)
  if (!text) return '—'
  return `Этаж ${text}`
}

/** Подпись этажа из ответа API: если label пуст или равен номеру этажа — «Этаж N». */
export function normalizeFloorLabel(label, floor) {
  const value = normalizeFloor(floor)
  const text = String(label ?? '').trim()
  if (!text || text === value || normalizeFloor(text) === value) return floorLabel(value)
  return text
}

/** Числовое сравнение этажей (числовые по возрастанию, затем строковые). */
export function compareFloors(a, b) {
  const textA = normalizeFloor(a)
  const textB = normalizeFloor(b)
  const numA = textA === '' || textA === '—' ? null : Number(textA.replace(',', '.'))
  const numB = textB === '' || textB === '—' ? null : Number(textB.replace(',', '.'))
  const validA = numA !== null && Number.isFinite(numA)
  const validB = numB !== null && Number.isFinite(numB)
  if (validA && validB && numA !== numB) return numA - numB
  if (validA && !validB) return -1
  if (!validA && validB) return 1
  return textA.localeCompare(textB, 'ru')
}

/**
 * Ключ элемента плана: GUID (lower/trim), иначе категория + номер/подпись.
 * Тот же формат используется для строки помещения — так клик по плану находит строку.
 */
export function planItemKey(item) {
  if (!item || typeof item !== 'object') return ''
  const guid = modelElementKey(item) || normalizeGuid(item.tanglGuid)
  if (guid) return guid
  const category = String(item.category ?? '').trim()
  const number = item.number !== undefined && item.number !== null ? String(item.number).trim() : ''
  if (number) return `${category}|${number}`
  const label = String(item.label ?? item.name ?? '').trim()
  return `${category}|${label}`
}

/** Ключ строки помещения (tanglGuid — приоритетно, иначе категория + номер). */
export function roomRowKey(row) {
  if (!row || typeof row !== 'object') return ''
  const guid = modelElementKey(row) || normalizeGuid(row.tanglGuid)
  if (guid) return guid
  const values = row.values && typeof row.values === 'object' ? row.values : {}
  const number = row.number ?? values.number ?? row.label ?? row.id ?? ''
  return `Помещение|${String(number).trim()}`
}

/** Нормализация строки помещения из ответа /pages/premises (плоский список). */
export function normalizeRoomRow(row, index = 0) {
  const source = row && typeof row === 'object' ? row : {}
  const values = source.values && typeof source.values === 'object' ? source.values : {}
  const number = source.number ?? values.number ?? ''
  const normalized = {
    id: source.id ?? `room-${index}`,
    building: String(source.building ?? values.building ?? '').trim(),
    floor: normalizeFloor(source.floor ?? values.floor),
    number: String(number ?? '').trim(),
    name: String(source.name ?? values.name ?? source.label ?? '').trim(),
    department: String(source.department ?? values.department ?? '').trim(),
    area: source.area ?? values.area ?? null,
    color: source.color || '#D9D9D9',
    tanglGuid: source.tanglGuid ?? values.tanglGuid ?? '',
    modelVersionId: source.modelVersionId ?? '',
    elNum: source.elNum ?? null,
    setId: source.setId ?? null,
    elementId: source.elementId ?? values.elementId ?? null,
  }
  return { ...normalized, key: roomRowKey(normalized) }
}

/** Список корпусов: из ответа, иначе из этажей/строк (без дублей, в исходном порядке). */
export function uniqueBuildings(explicit, floors = [], rows = []) {
  const result = []
  const seen = new Set()
  const push = (value) => {
    const text = String(value ?? '').trim()
    if (!text || seen.has(text)) return
    seen.add(text)
    result.push(text)
  }
  if (Array.isArray(explicit) && explicit.length) {
    for (const name of explicit) push(name)
    return result
  }
  for (const floor of floors || []) push(floor?.building)
  for (const row of rows || []) push(row?.building)
  return result
}

/** Этажи помещений: из ответа (`floors`) или собираются из плоских строк. */
export function premiseFloors(rows = [], explicit = [], buildings = []) {
  const result = []
  const seen = new Set()
  const push = (building, floor, extra = {}) => {
    const b = String(building ?? '').trim()
    const f = normalizeFloor(floor)
    if (!b || !f || f === '—') return
    const key = `${b}|${f}`
    if (seen.has(key)) return
    seen.add(key)
    result.push({
      building: b,
      floor: f,
      label: normalizeFloorLabel(extra.label, f),
      ...(extra.rooms !== undefined ? { rooms: extra.rooms } : {}),
      ...(extra.area !== undefined ? { area: extra.area } : {}),
    })
  }

  if (Array.isArray(explicit) && explicit.length) {
    for (const item of explicit) {
      if (!item) continue
      push(item.building, item.floor ?? item.label, { label: item.label, rooms: item.rooms, area: item.area })
    }
    if (result.length) return result
  }

  const buildingOrder = uniqueBuildings(buildings, [], rows)
  const order = new Map(buildingOrder.map((name, index) => [name, index]))
  const groups = new Map()
  for (const row of rows || []) {
    const b = String(row?.building ?? '').trim()
    const f = normalizeFloor(row?.floor)
    if (!b || !f || f === '—') continue
    const key = `${b}|${f}`
    let group = groups.get(key)
    if (!group) {
      group = { building: b, floor: f, label: floorLabel(f), rooms: 0, area: 0 }
      groups.set(key, group)
    }
    group.rooms += 1
    const area = Number(row?.area)
    if (Number.isFinite(area)) group.area += area
  }
  const list = [...groups.values()]
  list.sort((a, b) => {
    const orderA = order.has(a.building) ? order.get(a.building) : Number.MAX_SAFE_INTEGER
    const orderB = order.has(b.building) ? order.get(b.building) : Number.MAX_SAFE_INTEGER
    if (orderA !== orderB) return orderA - orderB
    return compareFloors(a.floor, b.floor)
  })
  for (const group of list) {
    push(group.building, group.floor, {
      label: group.label,
      rooms: group.rooms,
      area: Math.round(group.area * 1000) / 1000,
    })
  }
  return result
}

/**
 * Этажи для плана дверей: из ответа (`floors`), иначе из дерева строк
 * building → group → floor → … (узлы kind === 'floor' или глубина 2).
 */
export function treeFloors(rows = [], explicit = []) {
  const result = []
  const seen = new Set()
  const push = (building, floor, label) => {
    const b = String(building ?? '').trim()
    const f = normalizeFloor(floor)
    if (!b || !f || f === '—') return
    const key = `${b}|${f}`
    if (seen.has(key)) return
    seen.add(key)
    result.push({ building: b, floor: f, label: normalizeFloorLabel(label, f) })
  }

  if (Array.isArray(explicit) && explicit.length) {
    for (const item of explicit) {
      if (!item) continue
      push(item.building, item.floor ?? item.label, item.label)
    }
    if (result.length) return result
  }

  const isFloorNode = (node, depth) => {
    if (!node) return false
    if (node.kind) return node.kind === 'floor'
    return depth === 2
  }
  const visit = (node, building, depth) => {
    if (!node) return
    if (isFloorNode(node, depth)) {
      push(building, node.label ?? node.floor ?? node.values?.floor)
      return
    }
    for (const child of node.children || []) visit(child, building, depth + 1)
  }
  for (const root of rows || []) {
    const building = String(root?.label ?? root?.building ?? '').trim()
    if (!building || isFloorNode(root, 0)) continue
    for (const child of root.children || []) visit(child, building, 1)
    if (result.length && !result.some((item) => item.building === building) && root.level === undefined) {
      // узел-корпус без детей-этажей — пропускаем
    }
  }
  return result
}

/**
 * Подобрать корпус/этаж для плана: сохранить текущий выбор, если он ещё доступен,
 * иначе взять первый этаж первого корпуса с данными.
 */
export function resolvePlanSelection(buildings = [], floors = [], current = {}) {
  const list = Array.isArray(buildings) && buildings.length
    ? buildings.slice()
    : [...new Set((floors || []).map((item) => item.building))]
  let building = String(current?.building ?? '').trim()
  let floor = normalizeFloor(current?.floor)
  if (!list.includes(building)) building = ''
  if (!building) building = floors?.[0]?.building || list[0] || ''
  const options = (floors || []).filter((item) => item.building === building)
  if (!options.some((item) => item.floor === floor)) floor = options[0]?.floor || ''
  return { building, floor }
}

/** Текстовая подпись элемента плана для строки статуса/подсказки. */
const dimension = (value) => Number(value) > 0 ? fmtNumber(Number(value), 0) : ''
const dimensions = (height, width) => {
  const h = dimension(height)
  const w = dimension(width)
  return h && w ? `${h} × ${w} мм` : [h && `В ${h} мм`, w && `Ш ${w} мм`].filter(Boolean).join(' · ')
}
const wallLabelLines = (item) => [item.wallDescription, dimensions(item.wallHeight, item.wallWidth)].filter(Boolean)

export function planLabelLines(item) {
  if (item.category === 'Помещение') {
    const area = item.area == null || item.area === '' ? '' : `${fmtNumber(item.area, 2)} м²`
    return [item.name, item.number && `№ ${item.number}`, area].filter(Boolean)
  }
  if (item.category === 'Дверь') {
    const length = dimension(item.doorLength)
    return [item.doorRoomType, dimensions(item.doorHeight, item.doorWidth), length && `Длина ${length} мм`].filter(Boolean)
  }
  if (item.category === 'Стена' && item.wallCode?.includes('09.02')) return wallLabelLines(item)
  return []
}

export function planItemInfo(item) {
  if (!item || typeof item !== 'object') return ''
  const category = String(item.category ?? '').trim()
  if (category === 'Помещение' || (!category && (item.number || item.department))) {
    const parts = []
    if (item.number) parts.push(`№ ${item.number}`)
    if (item.name) parts.push(item.name)
    if (item.department) parts.push(item.department)
    if (item.area !== null && item.area !== undefined && item.area !== '') {
      parts.push(`${fmtNumber(item.area, 2)} м²`)
    }
    return parts.join(' · ')
  }
  if (category === 'Дверь') {
    return ['Дверь', !item.doorRoomType && (item.doorType || item.label), ...planLabelLines(item)].filter(Boolean).join(' · ')
  }
  if (category === 'Стена') return ['Стена', ...wallLabelLines(item)].join(' · ')
  return [category || 'Элемент', item.label || item.name || ''].filter(Boolean).join(' · ')
}
