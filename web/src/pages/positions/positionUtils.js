/**
 * Утилиты конструктора позиций отчёта.
 *
 * Условия — дерево { op: 'and'|'or'|'not', children } и листья { field, operator, value }.
 * Формула — Excel-подобное выражение с полями в [квадратных скобках]; синтаксис проверяет сервер.
 */

export const OPERATORS = [
  { id: 'eq', label: 'равно', kind: 'text' },
  { id: 'neq', label: 'не равно', kind: 'text' },
  { id: 'in', label: 'входит в список', kind: 'list' },
  { id: 'notIn', label: 'не входит в список', kind: 'list' },
  { id: 'contains', label: 'содержит', kind: 'text' },
  { id: 'notContains', label: 'не содержит', kind: 'text' },
  { id: 'startsWith', label: 'начинается с', kind: 'text' },
  { id: 'notStartsWith', label: 'не начинается с', kind: 'text' },
  { id: 'endsWith', label: 'заканчивается на', kind: 'text' },
  { id: 'notEndsWith', label: 'не заканчивается на', kind: 'text' },
  { id: 'gt', label: 'больше', kind: 'number' },
  { id: 'gte', label: 'больше или равно', kind: 'number' },
  { id: 'lt', label: 'меньше', kind: 'number' },
  { id: 'lte', label: 'меньше или равно', kind: 'number' },
  { id: 'between', label: 'в диапазоне (вкл.)', kind: 'range' },
  { id: 'notBetween', label: 'вне диапазона', kind: 'range' },
]

export const OPERATOR_INFO = Object.fromEntries(OPERATORS.map((item) => [item.id, item]))

export const GROUP_LABELS = {
  and: 'И — все условия',
  or: 'ИЛИ — любое условие',
  not: 'НЕ — инверсия',
}

export const UNIT_OPTIONS = ['м3', 'м2', 'м', 'тн', 'шт', 'м2/м3', 'компл.']

export const FORMULA_FUNCTIONS = [
  { name: 'IF', hint: 'IF(условие, значение_да, значение_нет)' },
  { name: 'COALESCE', hint: 'COALESCE(a, b, …) — первое непустое' },
  { name: 'ROUND', hint: 'ROUND(x, знаков)' },
  { name: 'ABS', hint: 'ABS(x)' },
  { name: 'MIN', hint: 'MIN(a, b, …)' },
  { name: 'MAX', hint: 'MAX(a, b, …)' },
  { name: 'AND', hint: 'AND(условие1, условие2, …)' },
  { name: 'OR', hint: 'OR(условие1, условие2, …)' },
  { name: 'NOT', hint: 'NOT(условие)' },
]

const TRANSLIT = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i',
  й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't',
  у: 'u', ф: 'f', х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '',
  э: 'e', ю: 'yu', я: 'ya',
}

export function slugify(value) {
  const s = String(value ?? '')
    .toLowerCase()
    .split('')
    .map((ch) => TRANSLIT[ch] ?? ch)
    .join('')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return s.slice(0, 64) || 'position'
}

export function operatorKind(operator) {
  return OPERATOR_INFO[operator]?.kind || 'text'
}

export function createLeaf() {
  return { field: '', operator: 'eq', value: '' }
}

export function createGroup(op = 'or') {
  return { op, children: [] }
}

export function isGroup(node) {
  return Boolean(node && Array.isArray(node.children))
}

/** Количество листовых условий (0 = позиция не сработает). */
export function conditionLeafCount(node) {
  if (!node || typeof node !== 'object') return 0
  if (Array.isArray(node.children)) return node.children.reduce((sum, child) => sum + conditionLeafCount(child), 0)
  return node.field ? 1 : 0
}

export function conditionFields(node, out = new Set()) {
  if (!node || typeof node !== 'object') return out
  if (Array.isArray(node.children)) {
    for (const child of node.children) conditionFields(child, out)
    return out
  }
  if (node.field) out.add(node.field)
  return out
}

/** Поля из формулы: разбор [ … ] с вложенными скобками и кавычками (как на сервере). */
export function formulaFields(source) {
  const s = String(source ?? '')
  const out = []
  let i = 0
  while (i < s.length) {
    if (s[i] !== '[') { i += 1; continue }
    let depth = 0
    let quote = null
    let value = ''
    i += 1
    while (i < s.length) {
      const c = s[i]
      if (quote) {
        value += c
        if (c === quote) quote = null
        i += 1
        continue
      }
      if (c === "'" || c === '"') { quote = c; value += c; i += 1; continue }
      if (c === '[') { depth += 1; value += c; i += 1; continue }
      if (c === ']') {
        if (depth === 0) { i += 1; break }
        depth -= 1
        value += c
        i += 1
        continue
      }
      value += c
      i += 1
    }
    const name = value.trim()
    if (name) out.push(name)
  }
  return [...new Set(out)]
}

/** Все поля позиции: условия + формула + колонки «Элементов статьи». */
export function positionFields(position) {
  const set = new Set(conditionFields(position?.conditions))
  for (const field of formulaFields(position?.formula)) set.add(field)
  for (const field of position?.fields || []) set.add(field)
  return [...set]
}

export function createPosition(sequence = 1, sheet = 'general') {
  const name = `Новая позиция ${sequence}`
  return {
    id: '',
    code: '',
    name,
    group: 'Новые позиции',
    sheet: sheet || 'general',
    path: ['Новые позиции', '', '', name],
    levels: {
      level1: { num: 0, label: 'Новые позиции' },
      level2: { num: 0, label: '' },
      level3: { num: 0, label: '' },
      level4: { num: 0, label: name },
      level5: { num: 0, label: null },
    },
    sort: [0, 0, 0, 0, 0, ''],
    unit: 'м3',
    measure: '',
    formula: '[Pars.Объем]',
    fields: [],
    conditions: { op: 'and', children: [createLeaf()] },
    typeId: null,
    enabled: true,
    source: 'api',
  }
}

/** Значение для отображения в поле листа. */
export function conditionValueText(node) {
  const kind = operatorKind(node?.operator)
  if (kind === 'list') return Array.isArray(node?.value) ? node.value.join(', ') : String(node?.value ?? '')
  if (kind === 'range') {
    const [lo, hi] = Array.isArray(node?.value) ? node.value : []
    return `${lo ?? ''}..${hi ?? ''}`
  }
  return node?.value === null || node?.value === undefined ? '' : String(node.value)
}

/** Разбор текста значения под оператор. */
export function parseConditionValue(operator, text) {
  const kind = operatorKind(operator)
  if (kind === 'list') {
    return String(text ?? '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean)
  }
  if (kind === 'range') {
    const [lo, hi] = String(text ?? '').split('..')
    return [lo?.trim() === '' || lo === undefined ? null : lo.trim(), hi?.trim() === '' || hi === undefined ? null : hi.trim()]
  }
  if (kind === 'number') {
    const normalized = String(text ?? '').trim().replace(',', '.')
    return normalized === '' ? null : Number(normalized)
  }
  return String(text ?? '')
}

/** Человекочитаемое описание условия (для списка/подсказок). */
export function describeCondition(node, fieldLabel) {
  if (!node) return ''
  if (Array.isArray(node.children)) {
    if (!node.children.length) return 'не заданы'
    const join = node.op === 'or' ? ' ИЛИ ' : node.op === 'not' ? ' НЕ ' : ' И '
    return node.children.map((child) => describeCondition(child, fieldLabel)).join(join)
  }
  const info = OPERATOR_INFO[node.operator]
  const value = operatorKind(node.operator) === 'list'
    ? (Array.isArray(node.value) ? node.value.join(' | ') : node.value)
    : operatorKind(node.operator) === 'range'
      ? (Array.isArray(node.value) ? node.value.join(' … ') : node.value)
      : node.value
  return `${fieldLabel ? fieldLabel(node.field) : node.field} ${info?.label || node.operator} ${value ?? ''}`.trim()
}
