/**
 * Разбор имён полей Tangl для конструктора позиций.
 *
 * Ключи приходят из `/api/columns` и `/api/reports/:id/positions` в формате
 * `Pars.Тип.Pars['Код по классификатору']` / `Pars['KS_Номер корпуса']`.
 * Бэкенд отдаёт label отдельно, но для bracket-имён он исторически мог
 * обрезаться, поэтому подпись/kind/группу считаем на клиенте тем же
 * алгоритмом, что и `server/src/seeds.mjs` (`splitFieldPath`/`fieldInfo`).
 */

/** Базовые колонки getTable — всегда приходят отдельно и не занимают лимит 20. */
export const BASE_COLUMN_KEYS = new Set([
  'Id', 'Guid', 'Name', 'Type', 'ElementGuid', 'Category',
  'ElNum', 'ModelId', 'ModelName', 'ModelVersionId', 'IsRef',
])

/** Разбить путь поля на сегменты: `Pars.Тип.Pars['Код']` → ['Pars','Тип','Pars','Код']. */
export function splitFieldPath(field) {
  const s = String(field ?? '')
  const out = []
  let cur = ''
  let i = 0
  const flush = () => {
    const t = cur.trim()
    if (t !== '') out.push(t)
    cur = ''
  }
  while (i < s.length) {
    const ch = s[i]
    if (ch === '.') {
      flush()
      i++
      continue
    }
    if (ch === '[') {
      flush()
      let j = i + 1
      let inner = ''
      let quote = null
      for (; j < s.length; j++) {
        const c = s[j]
        if (quote) {
          if (c === quote) quote = null
          else inner += c
          continue
        }
        if (c === "'" || c === '"') {
          quote = c
          continue
        }
        if (c === ']') break
        inner += c
      }
      const t = inner.trim()
      if (t !== '') out.push(t)
      i = j + 1
      continue
    }
    cur += ch
    i++
  }
  flush()
  return out.length ? out : [String(field ?? '')]
}

/** Человекочитаемое имя поля: последний сегмент пути без кавычек. */
export function fieldLabel(field) {
  const parts = splitFieldPath(String(field))
  const last = parts[parts.length - 1] ?? String(field)
  return last
    .replace(/^\[['"]?/, '')
    .replace(/['"]?\]$/, '')
    .trim()
}

/** Группа каталога по префиксу пути (как в ТЗ: Pars / Pars.Тип / Boundings / Materials / прочее). */
export function fieldGroupKey(pathOrKey) {
  const p = Array.isArray(pathOrKey) ? pathOrKey : splitFieldPath(pathOrKey)
  if (p[0] === 'Pars' && p[1] === 'Тип') return 'Pars.Тип'
  if (p[0] === 'Pars') return 'Pars'
  if (p[0] === 'Materials') return 'Materials'
  if (p[0] === 'Boundings') return 'Boundings'
  return 'Прочее'
}

/** Пояснения к корневым сегментам пути (дерево каталога, как в панели свойств элемента). */
export const FIELD_ROOT_HINTS = {
  Pars: 'параметры экземпляра',
  Materials: 'материалы',
  Boundings: 'габариты',
  Level: 'уровень',
  Layers: 'слои',
  Paints: 'окраски',
  Link: 'связи',
}

/** Порядок корневых групп каталога (как в текущем справочнике полей). */
export const FIELD_ROOT_ORDER = ['Pars', 'Materials', 'Boundings', 'Level', 'Layers', 'Paints', 'Link']

/** MIME перетаскиваемого поля Tangl (каталог → условия отбора / поля позиции). */
export const FIELD_DRAG_TYPE = 'application/x-tangl-field'

/** MIME перетаскиваемой строки «Поля Tangl позиции» (изменение порядка колонок). */
export const POSITION_FIELD_DRAG_TYPE = 'application/x-tangl-position-field'

function compareLabels(a, b) {
  return String(a).localeCompare(String(b), 'ru')
}

/** Сортировка дерева: группы раньше полей, внутри — по названию. */
export function sortFieldTree(nodes, root = false) {
  if (!Array.isArray(nodes)) return nodes
  for (const node of nodes) {
    if (node.isGroup) sortFieldTree(node.children)
  }
  nodes.sort((a, b) => {
    if (root && a.isGroup && b.isGroup) {
      const ai = FIELD_ROOT_ORDER.indexOf(a.label)
      const bi = FIELD_ROOT_ORDER.indexOf(b.label)
      if (ai !== bi) return (ai < 0 ? 99 : ai) - (bi < 0 ? 99 : bi)
    }
    if (a.isGroup !== b.isGroup) return a.isGroup ? -1 : 1
    return compareLabels(a.label, b.label)
  })
  return nodes
}

/**
 * Дерево каталога полей: каждый сегмент пути — раскрываемая группа, последний — поле.
 *
 * `Pars.Тип.Pars['Код по классификатору']` даёт ветку
 * Pars → Тип → Pars → [Код по классификатору]. Узлы групп несут `count` — число
 * полей в ветке (для бейджа у стрелки), как счётчик параметров в панели свойств.
 */
export function buildFieldTree(items) {
  const roots = []
  const rootIndex = new Map()
  for (const item of items || []) {
    if (!item?.key) continue
    const segments = Array.isArray(item.path) && item.path.length
      ? item.path.map((part) => String(part ?? '').trim()).filter(Boolean)
      : [String(item.key)]
    let children = roots
    let index = rootIndex
    const pathAcc = []
    for (let i = 0; i < segments.length - 1; i++) {
      const segment = segments[i]
      pathAcc.push(segment)
      let group = index.get(segment)
      if (!group) {
        group = {
          id: `g:${pathAcc.join('\u001f')}`,
          label: segment,
          path: [...pathAcc],
          depth: i,
          isGroup: true,
          count: 0,
          children: [],
          childIndex: new Map(),
        }
        index.set(segment, group)
        children.push(group)
      }
      group.count += 1
      children = group.children
      index = group.childIndex
    }
    children.push({
      id: `f:${item.key}`,
      key: item.key,
      label: item.label || segments[segments.length - 1] || item.key,
      path: segments,
      depth: segments.length - 1,
      isGroup: false,
      unit: item.unit || fieldUnit(item.key),
      kind: item.kind || 'other',
      children: null,
    })
  }
  return sortFieldTree(roots, true)
}

/** Id всех групп дерева — для «развернуть всё». */
export function collectFieldGroupIds(roots, out = []) {
  const stack = [...(roots || [])]
  while (stack.length) {
    const node = stack.pop()
    if (!node?.isGroup) continue
    out.push(node.id)
    if (node.children) stack.push(...node.children)
  }
  return out
}

export const FIELD_KIND_LABELS = {
  type: 'Тип',
  instance: 'Экземпляр',
  material: 'Материал',
  bounding: 'Границы',
  other: 'Прочее',
}

export const FIELD_KIND_ORDER = ['type', 'instance', 'material', 'bounding', 'other']

/** Нормализуем kind бэкенда (он редко ставит `instance`) по сегментам пути. */
export function normalizeFieldKind(kind, pathOrKey) {
  if (kind === 'type' || kind === 'instance' || kind === 'material' || kind === 'bounding') return kind
  const p = Array.isArray(pathOrKey) ? pathOrKey : splitFieldPath(pathOrKey)
  if (p[0] === 'Pars' && p[1] === 'Тип') return 'type'
  if (p[0] === 'Materials') return 'material'
  if (p[0] === 'Boundings') return 'bounding'
  if (p[0] === 'Pars') return 'instance'
  return 'other'
}

/** Единицы измерения известных полей (как в server/src/seeds.mjs). */
export const FIELD_UNITS = {
  'Pars.Объем': 'м3',
  'Pars.Площадь': 'м2',
  'Pars.Длина': 'м',
  "Pars['KS_Длина элемента']": 'мм',
  'Materials.0.Volume': 'м3',
  'Boundings.Top': 'мм',
  'Boundings.Bottom': 'мм',
  'Pars.Ширина': 'мм',
  'Pars.Тип.Pars.Толщина': 'мм',
  "Pars.Тип.Pars['KS_Масса погонного метра']": 'кг/м',
  "Pars['KS_Масса погонного метра']": 'т/м',
  'Pars.Тип.Pars.Профиль.Pars.KS_Периметр': 'мм',
  'Pars.KS_Периметр': 'мм',
  'Pars.ADSK_Количество': 'шт',
}

export function fieldUnit(key) {
  return FIELD_UNITS[key] || ''
}

/** Формулы количества отчёта (КЛ_Объем) → подпись и человекочитаемая формула. */
export const FORMULA_INFO = {
  volume: { label: 'Объём', hint: 'BIM = Pars.Объем' },
  area: { label: 'Площадь', hint: 'BIM = Pars.Площадь' },
  pcs: { label: 'Количество', hint: 'BIM = 1 шт на элемент' },
  weight: { label: 'Вес МК', hint: 'BIM = Pars.Длина × масса погонного метра ÷ 10⁶' },
  'weight+20%': { label: 'Вес МК + 20 %', hint: 'BIM = (Длина × масса погонного метра ÷ 10⁶) × 1,2' },
  'stair-volume': { label: 'Объём лестниц', hint: 'BIM = Materials.0.Volume, иначе Pars.Объем' },
  'length*perimeter': { label: 'Площадь развертки', hint: 'BIM = Pars.Длина × периметр ÷ 10⁶' },
  'length*height': { label: 'Площадь ограждения', hint: 'BIM = Pars.Длина × (Boundings.Top − Boundings.Bottom) ÷ 10⁶' },
  'one-venec': { label: 'Объём стены в 1 венец', hint: 'BIM = Толщина × Длина × 0,3 ÷ 10⁶' },
  'window-area': { label: 'Площадь окон', hint: 'BIM = (Top − Bottom) × Pars.Ширина ÷ 10⁶' },
  'length-m': { label: 'Длина, м пог.', hint: 'BIM = Pars.Длина ÷ 1000' },
  metric: { label: 'Метрика', hint: 'BIM-значения нет — источник экспертный расчёт' },
}

export function formulaInfo(formula) {
  return FORMULA_INFO[formula] || { label: formula || '—', hint: 'формула не описана' }
}

/** 20 полей — лимит одного getTable; число проходов = ceil(union / 20). */
export const FIELD_LIMIT = 20

export function batchCount(fieldCount) {
  const n = Number(fieldCount) || 0
  return Math.max(1, Math.ceil(n / FIELD_LIMIT))
}

/** «2 запроса» / «1 запрос» с правильным падежом (без импорта store). */
export function requestsWord(n) {
  const num = Math.abs(Math.round(Number(n) || 0))
  const mod10 = num % 10
  const mod100 = num % 100
  if (mod10 === 1 && mod100 !== 11) return 'запрос'
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) return 'запроса'
  return 'запросов'
}
