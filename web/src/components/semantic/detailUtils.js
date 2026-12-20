/**
 * Утилиты дерева детальных листов (Монолит/Фасад/Двери): значения колонок,
 * форматирование ячеек, итоги и число листовых строк.
 */
import { fmtNumber } from '@/utils/format'

/** Значение колонки у узла: values[key], для rate — узел.rate, иначе поле узла. */
export function nodeCellValue(node, col) {
  if (!node || !col) return undefined
  const key = col.key
  const values = node.values && typeof node.values === 'object' ? node.values : null
  let value
  if (values && Object.prototype.hasOwnProperty.call(values, key)) value = values[key]
  if (value === undefined && key === 'rate') value = node.rate
  if (value === undefined && Object.prototype.hasOwnProperty.call(node, key)) value = node[key]
  return value
}

/** Формат ячейки: null/пусто → «—»; числовые — с разделителями разрядов, до 3 знаков. */
export function formatCell(value, col) {
  if (value === null || value === undefined || value === '') return '—'
  const kind = col?.kind || (typeof value === 'number' ? 'num' : 'text')
  if (kind === 'num' || typeof value === 'number') {
    const n = Number(value)
    if (!Number.isFinite(n)) return String(value)
    return fmtNumber(n, 3)
  }
  return String(value)
}

/**
 * Оставить корневые строки дерева выбранного корпуса ('' — все корпуса).
 * Корни деревьев «Монолита», «Фасада» и «Дверей» — узлы-корпуса.
 */
export function filterRowsByBuilding(rows, building) {
  const list = Array.isArray(rows) ? rows : []
  const name = String(building ?? '').trim()
  if (!name) return list
  return list.filter((node) => String(node?.label ?? '').trim() === name)
}

/** Число листовых строк дерева (для бейджа «N строк»). */
export function countLeaves(nodes) {
  let count = 0
  const walk = (list) => {
    for (const node of list || []) {
      if (node?.children?.length) walk(node.children)
      else count += 1
    }
  }
  walk(nodes)
  return count
}

/** Полное число узлов дерева (для выбора глубины первичного раскрытия). */
export function countNodes(nodes) {
  let count = 0
  const walk = (list) => {
    for (const node of list || []) {
      count += 1
      if (node?.children?.length) walk(node.children)
    }
  }
  walk(nodes)
  return count
}

/**
 * Итоги по колонкам: из ответа API (`totals`), иначе сумма значений корневых узлов
 * для числовых колонок (если сервер не прислал итоги).
 */
export function resolveTotals(rows, columns, totals) {
  if (totals && typeof totals === 'object' && Object.keys(totals).length) return totals
  const result = {}
  for (const col of columns || []) {
    if (!col) continue
    const kind = col.kind || (col.key === 'rate' ? 'num' : 'num')
    if (kind !== 'num') continue
    let sum = 0
    let has = false
    for (const row of rows || []) {
      const raw = nodeCellValue(row, col)
      if (raw === null || raw === undefined || raw === '') continue
      const n = Number(raw)
      if (!Number.isFinite(n)) continue
      sum += n
      has = true
    }
    result[col.key] = has ? Math.round(sum * 1000) / 1000 : null
  }
  return result
}
