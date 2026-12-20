/**
 * Параметры элемента Tangl -> дерево для панели свойств.
 *
 * `MetaManager.getElementMetaByNumbers()` отдаёт вложенный объект (Pars, Materials, Boundings,
 * Meta.Element…). Панель показывает его так же, как это делает облачный вьюер Tangl:
 * строки «ключ = значение», а вложенные объекты — группы со стрелкой раскрытия.
 *
 * Здесь только чистые функции без Vue и без обращений к сети.
 */

/** Разделитель ключей в `path` — не встречается в именах параметров (в отличие от точки). */
const PATH_SEP = '\u001f'

/**
 * Служебные поля элемента — в том же порядке, что в облачной панели Tangl:
 * имя, id, GUID'ы, категория, тип, файл. Затем идут остальные поля ответа как есть.
 */
const IDENTITY_KEYS = ['Name', 'Id', 'Guid', 'ElementGuid', 'Category', 'Type', 'File']

/** Пустое дерево (общий frozen-объект, чтобы не создавать новый на каждый рендер). */
export const EMPTY_PROPERTY_TREE = Object.freeze({ roots: [], groups: [], leaves: 0 })

/** Приводит значение параметра к строке для таблицы. */
export function formatPropertyValue(value) {
  if (value === null || value === undefined) return '—'
  if (typeof value === 'boolean') return value ? 'да' : 'нет'
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '—'
  if (typeof value === 'string') return value.trim() || '—'
  return String(value)
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Можно ли развернуть значение в группу: непустой объект или массив с объектами.
 * Массив примитивов остаётся значением («1, 2, 3»).
 */
function isExpandable(value) {
  if (Array.isArray(value)) return value.some((item) => isPlainObject(item) || Array.isArray(item))
  return isPlainObject(value) && Object.keys(value).length > 0
}

/** Дочерние пары группы: объект — ключи как есть, массив — индексы. */
function childEntries(value) {
  if (Array.isArray(value)) return value.map((item, index) => [String(index), item])
  return Object.entries(value)
}

/** Значение-лист: массивы примитивов склеиваются через запятую. */
function leafValue(value) {
  if (Array.isArray(value)) {
    return value.length ? value.map((item) => formatPropertyValue(item)).join(', ') : '—'
  }
  return formatPropertyValue(value)
}

/** Узел дерева: группа (есть стрелка) или значение. */
function buildNode(key, value, path) {
  const label = String(key)
  if (isExpandable(value)) {
    const children = childEntries(value).map(([childKey, childValue]) => (
      buildNode(childKey, childValue, `${path}${PATH_SEP}${childKey}`)
    ))
    return { key: label, label, path, isGroup: true, value: '', children }
  }
  return { key: label, label, path, isGroup: false, value: leafValue(value), children: null }
}

/** Пути всех групп дерева — для «развернуть всё» и «свернуть всё». */
export function collectGroupPaths(roots) {
  const groups = []
  const stack = [...(roots || [])]
  while (stack.length) {
    const node = stack.pop()
    if (!node || !node.isGroup) continue
    groups.push(node.path)
    if (node.children) stack.push(...node.children)
  }
  return groups
}

/** Все группы и число листьев — для «развернуть всё» и счётчика параметров. */
function summarize(roots) {
  let leaves = 0
  const stack = [...roots]
  while (stack.length) {
    const node = stack.pop()
    if (node.isGroup) {
      if (node.children) stack.push(...node.children)
    } else {
      leaves += 1
    }
  }
  return { groups: collectGroupPaths(roots), leaves }
}

/**
 * Строит дерево параметров из ответа `getElementMetaByNumbers`.
 *
 * Корень — `Meta.Element` (так же, как это делает облачный вьюер): служебные поля
 * Name/Id/Guid/ElementGuid/Category/Type/File поднимаются наверх, дальше — Pars,
 * Materials, Layers, Level, Boundings и т. д. в исходном порядке.
 */
export function buildPropertyTree(data) {
  if (!data || typeof data !== 'object') return { ...EMPTY_PROPERTY_TREE, roots: [] }
  const element = isPlainObject(data.Meta) && isPlainObject(data.Meta.Element) ? data.Meta.Element : data
  if (!isPlainObject(element)) return { ...EMPTY_PROPERTY_TREE, roots: [] }

  const roots = []
  const used = new Set()
  for (const key of IDENTITY_KEYS) {
    const hasElement = Object.prototype.hasOwnProperty.call(element, key)
    const hasData = Object.prototype.hasOwnProperty.call(data, key)
    if (!hasElement && !hasData) continue
    used.add(key)
    roots.push(buildNode(key, hasElement ? element[key] : data[key], key))
  }
  for (const [key, value] of Object.entries(element)) {
    if (used.has(key)) continue
    roots.push(buildNode(key, value, key))
  }

  const { groups, leaves } = summarize(roots)
  return { roots, groups, leaves }
}

function countLeaves(node) {
  if (!node.isGroup) return 1
  return (node.children || []).reduce((sum, child) => sum + countLeaves(child), 0)
}

/**
 * Фильтр дерева по подстроке (имя параметра или значение).
 *
 * Возвращает новые корни, где остались только совпадения и их предки; группы-предки
 * помечены `forceOpen` и перечислены в `openPaths` (поиск сам раскрывает нужные ветки).
 * `matches` — сколько значений найдено (совпадение по имени группы раскрывает её целиком).
 */
export function filterPropertyTree(tree, needle) {
  const term = String(needle || '').trim().toLowerCase()
  const roots = Array.isArray(tree?.roots) ? tree.roots : []
  const total = Number(tree?.leaves) || 0
  if (!term) {
    return { roots, matches: total, active: false, openPaths: new Set() }
  }

  const openPaths = new Set()
  let matches = 0

  const walk = (nodes) => {
    const out = []
    for (const node of nodes) {
      const labelHit = node.label.toLowerCase().includes(term)
      if (!node.isGroup) {
        if (labelHit || node.value.toLowerCase().includes(term)) {
          matches += 1
          out.push(node)
        }
        continue
      }
      if (labelHit) {
        matches += countLeaves(node)
        openPaths.add(node.path)
        out.push({ ...node, forceOpen: true })
        continue
      }
      const children = walk(node.children || [])
      if (children.length) {
        openPaths.add(node.path)
        out.push({ ...node, children, forceOpen: true })
      }
    }
    return out
  }

  return { roots: walk(roots), matches, active: true, openPaths }
}

/**
 * Рекурсивно разворачивает объект в [путь, значение] — плоский список для API/тестов
 * (`getPropertiesState`), панель же использует дерево выше.
 */
export function flattenProperties(value, prefix = '', rows = [], depth = 0) {
  if (depth > 15 || value === undefined || value === null) return rows

  if (typeof value !== 'object') {
    rows.push([prefix, formatPropertyValue(value)])
    return rows
  }

  if (Array.isArray(value)) {
    const primitive = value.every((item) => item === null || typeof item !== 'object')
    if (primitive) {
      rows.push([prefix, value.length ? value.map(formatPropertyValue).join(', ') : '—'])
    } else {
      value.forEach((item, index) => flattenProperties(item, `${prefix}.${index}`, rows, depth + 1))
    }
    return rows
  }

  for (const [key, child] of Object.entries(value)) {
    const path = prefix ? `${prefix}.${key}` : key
    flattenProperties(child, path, rows, depth + 1)
  }
  return rows
}

/** Убирает служебный префикс и делает путь читаемым (Pars['X'] -> Pars.X). */
export function canonicalProperty(path) {
  return String(path || '')
    .replace(/^Meta\.Element\./, '')
    .replaceAll("['", '.')
    .replaceAll("']", '')
    .replaceAll('["', '.')
    .replaceAll('"]', '')
}

/** Готовые строки [путь, значение] без дублей путей. */
export function normalizePropertyRows(data) {
  const map = new Map()
  for (const [path, value] of flattenProperties(data)) {
    const key = canonicalProperty(path) || '—'
    if (!map.has(key)) map.set(key, value)
  }
  return [...map.entries()]
}

/** Строковое представление ElNum для заголовка панели. */
export function formatElNum(value) {
  const number = Number(value)
  return Number.isFinite(number) ? new Intl.NumberFormat('ru-RU').format(number) : '—'
}
