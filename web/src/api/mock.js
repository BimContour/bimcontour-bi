/**
 * Нейтральные демонстрационные данные BimContour BI (когда backend на 8790 недоступен).
 * Форма ответов повторяет контракт API; статьи и показатели ТЭП взяты из
 * синтетического сида server/seed. Мок включается автоматически, если `GET /api/health` недоступен.
 */
import leavesData from './mock-articles.json'
// Позиции листа «ТЭП» — те же показатели, что и в серверном сиде (единый источник).
import tepPositionsSeed from '../../../server/seed/positions-tep.seed.json'
import { ApiError } from './client'

const LEAVES = leavesData.leaves
const LEAF_INDEX = new Map(LEAVES.map((leaf, i) => [leaf.pathId, i]))
const TEP_POSITIONS = tepPositionsSeed

const MODEL_ID = '00000000-0000-4000-8000-000000000101'
const MODEL_NAME = 'DEMO-01_AR_K01_R01'
const VERSION_ID = '00000000-0000-4000-8000-000000000201'
const VERSION_INDEX = 1
const VERSION_DATE = '2026-01-15T09:00:00.000Z'
const COMPANY_ID = '00000000-0000-4000-8000-000000000001'

const TOTAL_ELEMENTS = 240
const BUILDINGS = ['Корпус A', 'Корпус B']
const BUILDING_TOTALS = { 'Корпус A': 140, 'Корпус B': 100 }
/** Элементы, не попавшие ни в одну статью (демо): часть общего количества, а не сверху него. */
const UNMATCHED_TOTALS = { 'Корпус A': 14, 'Корпус B': 10 }
/** Из них — с заполненным описанием, но без обязательного параметра классификации. */
const GAP_TOTALS = { 'Корпус A': 4, 'Корпус B': 2 }
const UNMATCHED_PATH_ID = '__unmatched__'
const UNMATCHED_LABEL = 'Элементы без статьи'
const CLASSIFICATION_GAP_PATH_ID = '__classification_gap__'
const CLASSIFICATION_GAP_LABEL = 'Не хватает параметров классификации'
const CLASSIFICATION_GAP_HINT =
  'Элементы с заполненным «Описанием по классификатору», у которых не хватает другого параметра классификации: без него они не попадают ни в одну статью'
const GAP_MISSING = 'KS_Подземная часть (0 или 1)'

function unmatchedTotal(building) {
  const total = building === 'Корпус A'
    ? UNMATCHED_TOTALS['Корпус A']
    : building === 'Корпус B'
      ? UNMATCHED_TOTALS['Корпус B']
      : UNMATCHED_TOTALS['Корпус A'] + UNMATCHED_TOTALS['Корпус B']
  return total
}

function gapTotal(building) {
  if (building === 'Корпус A') return GAP_TOTALS['Корпус A']
  if (building === 'Корпус B') return GAP_TOTALS['Корпус B']
  return GAP_TOTALS['Корпус A'] + GAP_TOTALS['Корпус B']
}

function unmatchedResidual(building) {
  return Math.max(0, unmatchedTotal(building) - gapTotal(building))
}

/* ------------------------------------------------------------------ */
/* детерминированный «рандом»                                          */
/* ------------------------------------------------------------------ */
function hash(str) {
  let h = 2166136261 >>> 0
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i)
    h = Math.imul(h, 16777619) >>> 0
  }
  return h >>> 0
}
function rand(str) {
  return hash(str) / 4294967296
}
function randInt(str, min, max) {
  return min + Math.floor(rand(str) * (max - min + 1))
}
function round3(value) {
  const n = Number(value)
  if (!Number.isFinite(n)) return null
  return Math.round(n * 1000) / 1000
}
function uuidFrom(str) {
  const hex = (seed) => hash(seed).toString(16).padStart(8, '0')
  const a = hex(str + '|a')
  const b = hex(str + '|b').slice(0, 4)
  const c = '4' + hex(str + '|c').slice(0, 3)
  const d = ((8 + (hash(str + '|d') % 4)).toString(16) + hex(str + '|d2').slice(0, 3))
  const e = hex(str + '|e') + hex(str + '|e2').slice(0, 4)
  return `${a}-${b}-${c}-${d}-${e}`
}
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function respond(fn, latency = 90) {
  await delay(latency + Math.random() * 110)
  return fn()
}
function clone(value) {
  return JSON.parse(JSON.stringify(value))
}

/* ------------------------------------------------------------------ */
/* агрегаты отчёта «Общее»                                             */
/* ------------------------------------------------------------------ */
const measureCache = new Map()

function leafWeights(leaf) {
  const empty = rand('empty|' + leaf.pathId) < 0.11
  const empty2 = rand('empty2|' + leaf.pathId) < 0.11
  return {
    w1: empty ? 0 : 0.15 + rand('w1|' + leaf.pathId) * 1.5,
    w2: empty2 ? 0 : 0.15 + rand('w2|' + leaf.pathId) * 1.5,
  }
}

function distribute(weights, target) {
  const sum = weights.reduce((acc, w) => acc + w, 0)
  if (!sum) return weights.map(() => 0)
  const counts = weights.map((w) => Math.round((target * w) / sum))
  const diff = target - counts.reduce((acc, c) => acc + c, 0)
  if (diff !== 0) {
    let maxIndex = 0
    for (let i = 1; i < counts.length; i++) if (counts[i] > counts[maxIndex]) maxIndex = i
    counts[maxIndex] += diff
  }
  return counts
}

function leafBimValue(leaf, count, scope) {
  if (!count) return null
  const r = rand('bim|' + leaf.pathId + '|' + scope)
  switch (leaf.measure) {
    case 'Объем':
      return round3(count * (0.25 + r * 2.75))
    case 'Площадь':
      return round3(count * (1.5 + r * 12))
    case 'Объем стены в 1 вен.':
      return round3(count * (0.1 + r * 0.9))
    case 'Вес МК':
      return round3(count * (0.002 + r * 0.03))
    case 'Количество':
      return count
    case 'Длина':
      return round3(count * (0.5 + r * 5))
    case 'Площадь развертки':
      return round3(count * (0.8 + r * 9))
    case 'Площадь ограждения':
      return round3(count * (0.8 + r * 7))
    default:
      return round3(count * (0.5 + r * 10))
  }
}

/**
 * Демо-статус заполнения: у примерно трети статей есть элементы с нерассчитанным
 * объёмом («Частично заполнен»). Число детерминировано и не зависит от среза/страницы —
 * матрица и drawer согласованы.
 */
function leafPartialCount(leaf, count) {
  if (!count) return 0
  const h = hash('partial|' + leaf.pathId)
  if (h % 3 !== 0) return 0
  return Math.min(count, 1 + (h % 7))
}

/**
 * Число заполненных элементов статьи: частичные в демо имеют меру 0 и в BIM не входят.
 */
function leafFilledCount(leaf, count) {
  return Math.max(0, count - leafPartialCount(leaf, count))
}

/**
 * Числа по всем листьям для среза: '' (все корпуса), 'Корпус A', 'Корпус B'.
 * Все корпуса = сумма корпусов, поэтому KPI сходятся между срезом и «Все».
 * BIM считается только по заполненным элементам — как на сервере, где частичные
 * (мера 0 или пустой корпус) не входят в сумму measure.
 */
function scopeNumbers(building) {
  const key = building || ''
  if (measureCache.has(key)) return measureCache.get(key)

  const counts1 = distribute(
    LEAVES.map((l) => leafWeights(l).w1),
    BUILDING_TOTALS['Корпус A'] - unmatchedTotal('Корпус A'),
  )
  const counts2 = distribute(
    LEAVES.map((l) => leafWeights(l).w2),
    BUILDING_TOTALS['Корпус B'] - unmatchedTotal('Корпус B'),
  )
  const bims1 = LEAVES.map((l, i) => leafBimValue(l, leafFilledCount(l, counts1[i]), '1'))
  const bims2 = LEAVES.map((l, i) => leafBimValue(l, leafFilledCount(l, counts2[i]), '2'))

  const data = {
    counts: LEAVES.map((l, i) => {
      if (key === 'Корпус A') return counts1[i]
      if (key === 'Корпус B') return counts2[i]
      return counts1[i] + counts2[i]
    }),
    bims: LEAVES.map((l, i) => {
      if (key === 'Корпус A') return bims1[i]
      if (key === 'Корпус B') return bims2[i]
      const sum = (bims1[i] || 0) + (bims2[i] || 0)
      return sum === 0 ? null : round3(sum)
    }),
  }
  measureCache.set(key, data)
  return data
}

/** Довносы в демо-API: та же форма, что на сервере — по корпусам (старая плоская → `''`). */
function normalizeMockDovnos(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const result = {}
  const add = (scope, rawPath, rawValue) => {
    const pathId = String(rawPath ?? '').trim()
    if (!pathId) return
    const value = Number(rawValue)
    if (!Number.isFinite(value) || value === 0) return
    if (!result[scope]) result[scope] = {}
    result[scope][pathId] = Math.round(value * 1000) / 1000
  }
  for (const [rawScope, rawValue] of Object.entries(source)) {
    if (rawValue && typeof rawValue === 'object' && !Array.isArray(rawValue)) {
      const scope = String(rawScope ?? '').trim()
      for (const [rawPath, pathValue] of Object.entries(rawValue)) add(scope, rawPath, pathValue)
    } else {
      add('', rawScope, rawValue)
    }
  }
  return result
}

function mergeMockDovnos(current, patch) {
  const result = normalizeMockDovnos(current)
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return result
  const mergeMap = (scope, values) => {
    const target = { ...(result[scope] || {}) }
    const touched = []
    for (const [rawPath, rawValue] of Object.entries(values || {})) {
      const pathId = String(rawPath ?? '').trim()
      if (!pathId) continue
      const value = Number(rawValue)
      if (rawValue === null || rawValue === '' || !Number.isFinite(value) || value === 0) {
        delete target[pathId]
        touched.push(pathId)
      } else {
        target[pathId] = Math.round(value * 1000) / 1000
        touched.push(pathId)
      }
    }
    if (Object.keys(target).length) result[scope] = target
    else delete result[scope]
    if (scope !== '' && touched.length && result['']) {
      for (const pathId of touched) delete result[''][pathId]
      if (!Object.keys(result['']).length) delete result['']
    }
  }
  for (const [rawScope, rawValue] of Object.entries(patch)) {
    if (rawValue && typeof rawValue === 'object' && !Array.isArray(rawValue)) {
      mergeMap(String(rawScope ?? '').trim(), rawValue)
    } else {
      mergeMap('', { [rawScope]: rawValue })
    }
  }
  return result
}

function buildReport(building, includeEmpty, dovnosByScope = {}) {
  const { counts, bims } = scopeNumbers(building)
  const normalizedDovnos = normalizeMockDovnos(dovnosByScope)
  let scopeDovnos = {}
  let dovEditable = false
  let dovScope = null
  if (building) {
    scopeDovnos = {
      ...(normalizedDovnos[''] || {}),
      ...(normalizedDovnos[building] || {}),
    }
    dovEditable = true
    dovScope = building
  } else if (!BUILDINGS.length) {
    scopeDovnos = { ...(normalizedDovnos[''] || {}) }
    dovEditable = true
    dovScope = ''
  } else {
    for (const scopeMap of Object.values(normalizedDovnos)) {
      for (const [pathId, value] of Object.entries(scopeMap || {})) {
        scopeDovnos[pathId] = round3((Number(scopeDovnos[pathId]) || 0) + (Number(value) || 0))
      }
    }
    dovEditable = false
    dovScope = null
  }
  let seq = 0

  /** @type {Map<string, any>} */
  const nodes = new Map()
  const roots = []

  LEAVES.forEach((leaf, index) => {
    const count = counts[index]
    const baseBim = bims[index]
    const leafDovnos = Number(scopeDovnos[leaf.pathId]) || 0
    const partialCount = leafPartialCount(leaf, count)
    const bim = baseBim === null
      ? (leafDovnos ? round3(leafDovnos) : null)
      : round3(baseBim + leafDovnos)
    let parent = null
    let keyPath = ''
    for (let level = 0; level < 4; level++) {
      keyPath += (level ? '/' : '') + leaf.path[level]
      let node = nodes.get(keyPath)
      if (!node) {
        node = {
          id: `node-${seq++}`,
          level,
          label: leaf.path[level],
          path: leaf.path.slice(0, level + 1),
          pathId: level === 3 ? leaf.pathId : null,
          unit: level === 3 ? leaf.unit : null,
          bim: null,
          bimBase: null,
          dovnos: 0,
          elements: 0,
          partialElements: 0,
          fillStatus: null,
          typeIds: level === 3 ? leaf.typeIds.slice() : [],
          children: [],
        }
        nodes.set(keyPath, node)
        if (parent) parent.children.push(node)
        else roots.push(node)
      }
      if (level === 3) {
        node.bim = bim
        node.bimBase = baseBim
        node.dovnos = leafDovnos
        node.elements = count
        node.partialElements = partialCount
        node.fillStatus = count ? (partialCount ? 'partial' : 'filled') : null
      } else {
        node.elements += count
        node.partialElements += partialCount
        if (bim !== null) node.bim = round3((node.bim || 0) + bim)
        if (baseBim !== null) node.bimBase = round3((node.bimBase || 0) + baseBim)
        node.dovnos = round3((node.dovnos || 0) + leafDovnos)
      }
      parent = node
    }
  })

  const prune = (node) => {
    if (node.level < 3) {
      node.children = node.children.map(prune).filter(Boolean)
      if (!node.children.length && !node.elements) return null
      // после фильтрации empty-листьев пересчитываем суммы
      node.elements = node.children.reduce((acc, c) => acc + c.elements, 0)
      node.partialElements = node.children.reduce((acc, c) => acc + (Number(c.partialElements) || 0), 0)
      const withBim = node.children.filter((c) => c.bim !== null && c.bim !== undefined)
      node.bim = withBim.length
        ? round3(withBim.reduce((acc, c) => acc + c.bim, 0))
        : null
      const withBase = node.children.filter((c) => c.bimBase !== null && c.bimBase !== undefined)
      node.bimBase = withBase.length
        ? round3(withBase.reduce((acc, c) => acc + c.bimBase, 0))
        : null
      node.dovnos = round3(node.children.reduce((acc, c) => acc + (Number(c.dovnos) || 0), 0))
    }
    if (includeEmpty === 0 && !node.elements && (node.bim === null || node.bim === undefined)) {
      return null
    }
    node.fillStatus = node.elements
      ? (node.partialElements ? 'partial' : 'filled')
      : null
    return node
  }

  const rows = roots.map(prune).filter(Boolean)

  // «Элементы без статьи» и «Не хватает параметров классификации» — не позиции,
  // а остаток: синтетические строки в конце матрицы.
  const unmatched = unmatchedTotal(building)
  const gaps = gapTotal(building)
  const residual = Math.max(0, unmatched - gaps)
  if (gaps > 0) {
    rows.push({
      id: `node-${seq++}`,
      level: 3,
      label: CLASSIFICATION_GAP_LABEL,
      path: [CLASSIFICATION_GAP_LABEL],
      pathId: CLASSIFICATION_GAP_PATH_ID,
      unit: null,
      bim: null,
      bimBase: null,
      dovnos: 0,
      elements: gaps,
      partialElements: 0,
      fillStatus: null,
      typeIds: [],
      children: [],
      synthetic: true,
      hint: CLASSIFICATION_GAP_HINT,
    })
  }
  if (residual > 0) {
    rows.push({
      id: `node-${seq++}`,
      level: 3,
      label: UNMATCHED_LABEL,
      path: [UNMATCHED_LABEL],
      pathId: UNMATCHED_PATH_ID,
      unit: null,
      bim: null,
      bimBase: null,
      dovnos: 0,
      elements: residual,
      partialElements: 0,
      fillStatus: null,
      typeIds: [],
      children: [],
      synthetic: true,
    })
  }

  const flat = []
  const walk = (node) => {
    flat.push({
      id: node.id,
      level: node.level,
      path: node.path,
      label: node.label,
      pathId: node.pathId,
      unit: node.unit,
      bim: node.bim,
      bimBase: node.bimBase ?? null,
      dovnos: Number(node.dovnos) || 0,
      elements: node.elements,
      partialElements: Number(node.partialElements) || 0,
      fillStatus: node.fillStatus ?? null,
      typeIds: node.typeIds,
      ...(node.synthetic ? { synthetic: true } : {}),
      ...(node.hint ? { hint: node.hint } : {}),
    })
    node.children.forEach(walk)
  }
  rows.forEach(walk)

  const leafRows = flat.filter((r) => r.level === 3)
  const volume = leafRows
    .filter((r) => r.unit === 'м3' && r.bim !== null)
    .reduce((acc, r) => acc + r.bim, 0)
  const area = leafRows
    .filter((r) => r.unit === 'м2' && r.bim !== null)
    .reduce((acc, r) => acc + r.bim, 0)
  const elements = building
    ? BUILDING_TOTALS[building] || 0
    : TOTAL_ELEMENTS

  const units = []
  for (const leaf of LEAVES) if (!units.includes(leaf.unit)) units.push(leaf.unit)

  return {
    kpi: {
      elements,
      typesWithData: leafRows.filter((r) => r.elements > 0 && !r.synthetic).length,
      volume: round3(volume),
      area: round3(area),
    },
    units,
    buildings: BUILDINGS.slice(),
    scope: building || null,
    dovnosEditable: dovEditable,
    dovnosScope: dovScope,
    meta: { positions: LEAVES.length, levels: 4, unmatchedElements: unmatched, classificationGapElements: gaps },
    rows,
    flat,
    activeSets: [
      {
        setId: 1,
        modelName: MODEL_NAME,
        versionId: VERSION_ID,
        versionIndex: VERSION_INDEX,
        elements: TOTAL_ELEMENTS,
      },
    ],
  }
}

/** Матрица листа «ТЭП»: те же строки-метрики, без элементов и BIM модели; значение — довнос. */
function buildTepReport(building, includeEmpty, dovnosByScope = {}) {
  const scopeDovnos = { ...(normalizeMockDovnos(dovnosByScope)[''] || {}) }
  let seq = 0
  const nodes = new Map()
  const roots = []

  TEP_POSITIONS.forEach((leaf) => {
    const leafDovnos = Number(scopeDovnos[leaf.code]) || 0
    const bim = leafDovnos ? round3(leafDovnos) : null
    let parent = null
    let keyPath = ''
    for (let level = 0; level < 4; level++) {
      const label = leaf.path[level]
      keyPath += (level ? '/' : '') + label
      let node = nodes.get(keyPath)
      if (!node) {
        node = {
          id: `node-${seq++}`,
          level,
          label,
          path: leaf.path.slice(0, level + 1),
          pathId: level === 3 ? leaf.code : null,
          unit: level === 3 ? leaf.unit : null,
          bim: null,
          bimBase: null,
          dovnos: 0,
          elements: 0,
          partialElements: 0,
          fillStatus: null,
          typeIds: [],
          children: [],
        }
        nodes.set(keyPath, node)
        if (parent) parent.children.push(node)
        else roots.push(node)
      }
      if (level === 3) {
        node.bim = bim
        node.bimBase = null
        node.dovnos = leafDovnos
      } else {
        if (bim !== null) node.bim = round3((node.bim || 0) + bim)
        node.dovnos = round3((node.dovnos || 0) + leafDovnos)
      }
      parent = node
    }
  })

  const prune = (node) => {
    if (node.level < 3) {
      node.children = node.children.map(prune).filter(Boolean)
      if (!node.children.length) return null
      const withBim = node.children.filter((child) => child.bim !== null && child.bim !== undefined)
      node.bim = withBim.length ? round3(withBim.reduce((acc, child) => acc + child.bim, 0)) : null
      node.dovnos = round3(node.children.reduce((acc, child) => acc + (Number(child.dovnos) || 0), 0))
    }
    if (includeEmpty === 0 && (node.bim === null || node.bim === undefined)) return null
    return node
  }
  const rows = roots.map(prune).filter(Boolean)

  const flat = []
  const walk = (node) => {
    flat.push({
      id: node.id,
      level: node.level,
      path: node.path,
      label: node.label,
      pathId: node.pathId,
      unit: node.unit,
      bim: node.bim,
      bimBase: null,
      dovnos: Number(node.dovnos) || 0,
      elements: 0,
      partialElements: 0,
      fillStatus: null,
      typeIds: node.typeIds,
    })
    node.children.forEach(walk)
  }
  rows.forEach(walk)

  const units = []
  for (const leaf of TEP_POSITIONS) if (leaf.unit && !units.includes(leaf.unit)) units.push(leaf.unit)
  return {
    sheet: 'tep',
    kpi: {
      elements: 0,
      typesWithData: flat.filter((row) => row.level === 3 && row.bim !== null).length,
      volume: 0,
      area: 0,
    },
    units,
    buildings: BUILDINGS.slice(),
    scope: building || null,
    dovnosEditable: true,
    dovnosScope: '',
    meta: {
      sheet: 'tep',
      positions: TEP_POSITIONS.length,
      levels: 4,
      unmatchedElements: 0,
      classificationGapElements: 0,
    },
    rows,
    flat,
    activeSets: clone(sets.map((set) => ({
      setId: set.setId,
      source: set.source,
      modelName: set.modelName,
      versionId: set.versionId,
      versionIndex: set.versionIndex,
      versionDate: set.versionDate,
      elements: set.elements,
    }))),
  }
}

/* ------------------------------------------------------------------ */
/* элементы (drawer + id для вьюера)                                   */
/* ------------------------------------------------------------------ */
const MEASURE_FIELDS = {
  Объем: [
    { key: 'Pars.Объем', label: 'Объем', unit: 'м3' },
    { key: 'Pars.Тип.Pars.Толщина', label: 'Толщина', unit: 'мм' },
  ],
  Площадь: [{ key: 'Pars.Площадь', label: 'Площадь', unit: 'м2' }],
  Длина: [{ key: 'Pars.Длина', label: 'Длина', unit: 'м' }],
  'Вес МК': [
    { key: 'Pars.Длина', label: 'Длина', unit: 'м' },
    {
      key: "Pars.Тип.Pars['KS_Масса погонного метра']",
      label: 'Масса погонного метра',
      unit: 'кг/м',
    },
  ],
  Количество: [
    { key: "Pars.Тип.Pars['Описание по классификатору']", label: 'Описание по классификатору', unit: '' },
  ],
  'Объем стены в 1 вен.': [
    { key: 'Pars.Тип.Pars.Толщина', label: 'Толщина', unit: 'мм' },
    { key: 'Pars.Длина', label: 'Длина', unit: 'м' },
  ],
  'Площадь развертки': [{ key: 'Pars.Длина', label: 'Длина', unit: 'м' }],
  'Площадь ограждения': [
    { key: 'Boundings.Top', label: 'Верх', unit: 'мм' },
    { key: 'Boundings.Bottom', label: 'Низ', unit: 'мм' },
  ],
}

/** Человекочитаемая подпись поля Tangl: "Pars.Тип.Pars.Толщина" -> "Толщина". */
function fieldLabel(key) {
  if (!key) return ''
  const bracket = key.match(/\['([^']+)'\]/)
  if (bracket) return bracket[1]
  const parts = key.split('.')
  return parts[parts.length - 1] || key
}

/** Колонки полей типа для drawer: показываем только поля типа (сид v3), мера — отдельно. */
function columnsFor(leaf) {
  const skip = new Set([
    "Pars['KS_Номер корпуса']",
    "Pars['KS_Номер этажа']",
    'Pars.KS_Описание',
    "Pars['KS_Подземная часть (0 или 1)']",
  ])
  const own = (leaf.fields || []).filter((key) => !skip.has(key))
  if (own.length) {
    return own.map((key) => ({ key, label: fieldLabel(key), unit: '' }))
  }
  return (MEASURE_FIELDS[leaf.measure] || []).map((c) => ({ ...c }))
}

const FALLBACK_NAMES = {
  Объем: 'Элемент',
  Площадь: 'Площадь',
  'Вес МК': 'Металлоконструкция',
  Количество: 'Изделие',
  Длина: 'Линейный элемент',
  'Объем стены в 1 вен.': 'Стена',
  'Площадь развертки': 'Профиль',
  'Площадь ограждения': 'Ограждение',
}

function resolveLeaf({ pathId, typeId, typeIds, articleKey } = {}) {
  if (pathId) {
    const found = LEAVES.find((leaf) => leaf.pathId === pathId)
    if (found) return found
  }
  const ids = []
  if (Array.isArray(typeIds)) ids.push(...typeIds)
  else if (typeof typeIds === 'string' && typeIds) ids.push(...typeIds.split(','))
  if (typeId) ids.push(typeId)
  if (ids.length) {
    const found = LEAVES.find((leaf) => leaf.typeIds.some((id) => ids.includes(id)))
    if (found) return found
  }
  if (articleKey) {
    const found = LEAVES.find((leaf) => leaf.articleKey === articleKey)
    if (found) return found
  }
  return null
}

function elNumBase(leaf) {
  return 100000 + (hash('elnum|' + leaf.pathId) % 800000)
}

function elementName(leaf, index) {
  const base = FALLBACK_NAMES[leaf.measure] || 'Элемент'
  const floor = 1 + (randInt('floor|' + leaf.pathId + '|' + index, 0, 24))
  const room = 1 + (randInt('room|' + leaf.pathId + '|' + index, 1, 40))
  return `${base}_${floor}.${String(room).padStart(2, '0')}`
}

function mockElements(leaf, {
  building,
  limit = 500,
  offset = 0,
  search = '',
  filters = null,
  sort = '',
  dir = '',
} = {}) {
  const { counts, bims } = scopeNumbers(building)
  const index = LEAF_INDEX.get(leaf.pathId)
  const total = counts[index] || 0
  const columns = columnsFor(leaf)
  const partialLimit = leafPartialCount(leaf, total)
  // Меру заполненных элементов размазываем на их число, чтобы сумма в drawer билась с BIM.
  const filledCount = total - partialLimit
  const avg = filledCount ? (bims[index] || 0) / filledCount : 0
  const needle = String(search || '').toLowerCase()
  const status = String(filters?.status || '').trim().toLowerCase()
  const all = []
  for (let i = 0; i < total; i++) {
    const r = rand('el|' + leaf.pathId + '|' + i)
    const name = elementName(leaf, i)
    if (needle && !name.toLowerCase().includes(needle) && !leaf.path[0].toLowerCase().includes(needle)) {
      continue
    }
    const measure = i < partialLimit ? 0 : round3(avg * (0.4 + r * 1.2))
    const measureUnit = leaf.unit
    const fields = {}
    for (const col of columns) {
      const value = col.key.startsWith('Boundings')
        ? String(randInt('bnd|' + col.key + '|' + leaf.pathId + '|' + i, 0, 120))
        : String(round3(((measure || 1) / Math.max(1, columns.length)) * (0.6 + rand('f|' + col.key + '|' + i) * 1.6)))
      fields[col.key] = value
    }
    all.push({
      guid: uuidFrom(leaf.pathId + '|' + i),
      elNum: elNumBase(leaf) + i * 3,
      revitId: String(1000000 + elNumBase(leaf) + i * 3),
      name,
      type: leaf.typeIds[0],
      category: leaf.group || 'Прочее',
      modelVersionId: VERSION_ID,
      building: building || (rand('bld|' + leaf.pathId + '|' + i) < 0.55 ? 'Корпус A' : 'Корпус B'),
      floor: String(1 + randInt('flr|' + leaf.pathId + '|' + i, 0, 24)),
      measure,
      unit: measureUnit,
      fillStatus: i < partialLimit ? 'partial' : 'filled',
      missingFields: i < partialLimit ? [leaf.measure || 'Объём'] : [],
      fields,
    })
  }
  const totalAll = all.length
  let filtered = status ? all.filter((item) => item.fillStatus === status) : all
  const revitFilter = String(filters?.revitId ?? '').trim()
  if (revitFilter) filtered = filtered.filter((item) => String(item.revitId) === revitFilter)
  if (sort === 'status') {
    const sign = dir === 'desc' ? -1 : 1
    filtered = [...filtered].sort(
      (a, b) => sign * ((a.fillStatus === 'partial' ? 1 : 0) - (b.fillStatus === 'partial' ? 1 : 0)),
    )
  }
  if (sort === 'revitId') {
    const sign = dir === 'desc' ? -1 : 1
    filtered = [...filtered].sort((a, b) => sign * (Number(a.revitId) - Number(b.revitId)))
  }
  return {
    total: filtered.length,
    totalAll,
    limit,
    offset,
    columns: columns.map((c) => ({ key: c.key, label: c.label, unit: c.unit })),
    items: filtered.slice(offset, offset + limit),
    filters: { ...(status ? { status } : {}), ...(revitFilter ? { revitId: revitFilter } : {}) },
    sort: sort || null,
    dir: sort ? dir || 'asc' : null,
    sortType: sort === 'status' || sort === 'revitId' ? 'num' : null,
  }
}

function mockElementIds(leaf, { building, limit = 5000, volumeOnly = false } = {}) {
  const { counts } = scopeNumbers(building)
  const total = counts[LEAF_INDEX.get(leaf.pathId)] || 0
  // В демо частичные элементы — первые leafPartialCount (мера 0) в общем списке статьи;
  // volumeOnly (выделение по строке) отдаёт только заполненные, как на сервере.
  const partial = leafPartialCount(leaf, total)
  const available = volumeOnly ? Math.max(0, total - partial) : total
  const take = Math.min(available, limit)
  const first = volumeOnly ? partial : 0
  const base = elNumBase(leaf)
  const items = []
  for (let i = 0; i < take; i++) {
    items.push({ elNum: base + (first + i) * 3, modelVersionId: VERSION_ID, setId: 1 })
  }
  return { items, total: available, limit }
}

/* ------------------------------------------------------------------ */
/* «Элементы без статьи» и «Не хватает параметров классификации» (демо) */
/* ------------------------------------------------------------------ */
function isUnmatchedParams(params = {}) {
  return Boolean(params.unmatched) || params.pathId === UNMATCHED_PATH_ID
}

function isClassificationGapParams(params = {}) {
  return params.pathId === CLASSIFICATION_GAP_PATH_ID
}

function unmatchedElementName(index) {
  const floor = 1 + (index % 24)
  const room = 1 + (index % 40)
  return `Элемент_${floor}.${String(room).padStart(2, '0')}`
}

function mockUnmatchedElements({ building, limit = 500, offset = 0, search = '' } = {}) {
  const total = unmatchedResidual(building)
  const needle = String(search || '').toLowerCase()
  const items = []
  for (let i = offset; i < offset + Math.min(total, limit); i++) {
    const name = unmatchedElementName(i)
    if (needle && !name.toLowerCase().includes(needle)) continue
    items.push({
      setId: 1,
      guid: uuidFrom('unmatched|' + i),
      elNum: 9000000 + i * 3,
      revitId: String(10000000 + i * 3),
      name,
      type: 'Без типа',
      category: 'Прочее',
      modelVersionId: VERSION_ID,
      building: building || (rand('bld|unmatched|' + i) < 0.55 ? 'Корпус A' : 'Корпус B'),
      floor: String(1 + randInt('flr|unmatched|' + i, 0, 24)),
      typeId: null,
      pathId: null,
      measure: null,
      unit: null,
      fillStatus: null,
      missingFields: [],
      fields: {},
    })
  }
  return { total, totalAll: total, limit, offset, columns: [], items }
}

function mockUnmatchedElementIds({ building, limit = 5000 } = {}) {
  const total = unmatchedResidual(building)
  const take = Math.min(total, limit)
  const items = []
  for (let i = 0; i < take; i++) {
    items.push({ elNum: 9000000 + i * 3, modelVersionId: VERSION_ID, setId: 1 })
  }
  return { items, total, limit }
}

function mockClassificationGapElements({ building, limit = 500, offset = 0, search = '' } = {}) {
  const total = gapTotal(building)
  const needle = String(search || '').toLowerCase()
  const items = []
  for (let i = offset; i < offset + Math.min(total, limit); i++) {
    const name = unmatchedElementName(i + 500)
    if (needle && !name.toLowerCase().includes(needle)) continue
    items.push({
      setId: 1,
      guid: uuidFrom('classification-gap|' + i),
      elNum: 9500000 + i * 3,
      revitId: String(10500000 + i * 3),
      name,
      type: 'Без типа',
      category: 'Стены',
      modelVersionId: VERSION_ID,
      building: building || (rand('bld|gap|' + i) < 0.55 ? 'Корпус A' : 'Корпус B'),
      floor: String(1 + randInt('flr|gap|' + i, 0, 24)),
      typeId: null,
      pathId: null,
      measure: null,
      unit: null,
      fillStatus: null,
      missingFields: [],
      fields: { classificationGap: GAP_MISSING },
    })
  }
  return {
    total,
    totalAll: total,
    limit,
    offset,
    columns: [{ key: 'classificationGap', label: 'Не хватает', unit: null, readonly: true }],
    items,
  }
}

function mockClassificationGapElementIds({ building, limit = 5000 } = {}) {
  const total = gapTotal(building)
  const take = Math.min(total, limit)
  const items = []
  for (let i = 0; i < take; i++) {
    items.push({ elNum: 9500000 + i * 3, modelVersionId: VERSION_ID, setId: 1 })
  }
  return { items, total, limit }
}

/* ------------------------------------------------------------------ */
/* модели (демонстрационный каталог, как metaModelsList)                */
/* ------------------------------------------------------------------ */
let modelsCache = null
let updatedAt = '2026-01-15T10:00:00.000Z'

const DISCIPLINES = ['AR', 'KR', 'KZh', 'OV', 'VK', 'GP', 'TO', 'EL']
const BLOCKS = ['K01', 'K02', 'K03', 'K04', 'K05', 'K06']
const PROJECTS = ['DEMO', 'SAMPLE', 'SANDBOX']

function makeVersions(modelId, count, latestIndex, baseDate, totalElements) {
  const versions = []
  for (let k = 0; k < Math.min(count, 4); k++) {
    const versionIndex = latestIndex - k
    const date = new Date(baseDate)
    date.setDate(date.getDate() - k * 3)
    const versionId =
      modelId === MODEL_ID && versionIndex === VERSION_INDEX
        ? VERSION_ID
        : uuidFrom(modelId + '|v|' + versionIndex)
    versions.push({
      id: versionId,
      versionIndex,
      date: date.toISOString(),
      totalElementsCount: Math.max(100, Math.round(totalElements * (1 - k * 0.02))),
      status: 'ok',
      synced: versionId === VERSION_ID,
    })
  }
  return versions
}

function allModels() {
  if (modelsCache) return modelsCache
  const models = []
  for (let i = 0; i < 64; i++) {
    const project = PROJECTS[i % PROJECTS.length]
    const discipline = DISCIPLINES[i % DISCIPLINES.length]
    const block = BLOCKS[Math.floor(i / DISCIPLINES.length) % BLOCKS.length]
    const isPrimary = i === 0
    const versionsCount = isPrimary ? VERSION_INDEX : 1 + (hash('vc|' + i) % 8)
    const latestIndex = versionsCount
    const baseDate = new Date(VERSION_DATE)
    baseDate.setHours(baseDate.getHours() - (i % 240))
    const totalElements = isPrimary ? TOTAL_ELEMENTS : 40 + (hash('el|' + i) % 240)
    const name = isPrimary
      ? MODEL_NAME
      : `${project}_${discipline}_${block}_R${String(latestIndex).padStart(2, '0')}`
    const id = isPrimary ? MODEL_ID : uuidFrom('model|' + i)
    const versions = makeVersions(id, versionsCount, latestIndex, baseDate, totalElements)
    const model = {
      id,
      name,
      externalModelId: uuidFrom('ext|' + i),
      versionsCount,
      versions,
      latest: versions[0],
      latestVersionIndex: latestIndex,
      date: versions[0].date,
      totalElementsCount: totalElements,
      synced: isPrimary
        ? { setId: 1, elements: TOTAL_ELEMENTS, syncedAt: '2026-01-15T10:00:00.000Z', fields: 26, source: 'tangl' }
        : null,
      source: isPrimary ? 'tangl' : null,
    }
    models.push(model)
  }
  modelsCache = models
  return models
}

function modelByName(name) {
  return allModels().find((m) => m.name === name) || null
}

function modelVersionsByModelId(modelId) {
  const model = allModels().find((m) => m.id === modelId)
  if (!model) return null
  // как GET /api/models/:modelId/versions — все версии, свежие сверху
  const items = []
  for (let k = 0; k < Math.min(model.versionsCount, 40); k++) {
    const versionIndex = model.latestVersionIndex - k
    const date = new Date(model.latest.date)
    date.setDate(date.getDate() - k * 3)
    const id = versionIndex === VERSION_INDEX && model.id === MODEL_ID
      ? VERSION_ID
      : uuidFrom(model.id + '|v|' + versionIndex)
    items.push({
      id,
      versionIndex,
      date: date.toISOString(),
      totalElementsCount: Math.max(100, Math.round(model.totalElementsCount * (1 - k * 0.01))),
      status: 'ok',
      synced: id === VERSION_ID,
    })
  }
  return items
}

/* ------------------------------------------------------------------ */
/* синхронизация (эмуляция задачи)                                     */
/* ------------------------------------------------------------------ */
const JOB_DURATION = 9000
const jobs = new Map()
let jobSeq = 0
const sets = [
  {
    setId: 1,
    source: 'tangl',
    modelId: MODEL_ID,
    modelName: MODEL_NAME,
    versionId: VERSION_ID,
    versionIndex: VERSION_INDEX,
    versionDate: VERSION_DATE,
    elements: TOTAL_ELEMENTS,
    fields: 26,
    syncedAt: '2026-01-15T10:00:00.000Z',
  },
]

/* ------------------------------------------------------------------ */
/* отчёты (демо-реестр)                                                */
/* ------------------------------------------------------------------ */
const MOCK_SHEETS = [
  { id: 'general', name: 'Общее', order: 0 },
  { id: 'monolith', name: 'Монолит', order: 1 },
  { id: 'facade', name: 'Фасад', order: 2 },
  { id: 'doors', name: 'Двери', order: 3 },
  { id: 'premises', name: 'Помещения', order: 4 },
  { id: 'comparison', name: 'Сопоставление помещений', order: 5 },
  { id: 'tep', name: 'ТЭП', order: 6 },
]

const MOCK_TYPE_SHEETS = {
  budget: MOCK_SHEETS,
  collisions: [{ id: 'general', name: 'Общее', order: 0 }],
  ai: [{ id: 'general', name: 'Общее', order: 0 }],
}

const MOCK_REPORT_TYPES = [
  { value: 'budget', label: 'Бюджетный' },
  { value: 'collisions', label: 'Коллизии' },
  { value: 'ai', label: 'АИ' },
].map((item) => ({
  ...item,
  sheets: (MOCK_TYPE_SHEETS[item.value] || MOCK_TYPE_SHEETS.budget).map((sheet) => sheet.name),
}))

function mockSheetSettings(sheetId = '') {
  return {
    building: '',
    includeEmpty: sheetId === 'tep',
    search: '',
    viewer: {},
  }
}

function mockDefaultSettings(type = 'budget') {
  const sheets = clone(MOCK_TYPE_SHEETS[type] || MOCK_TYPE_SHEETS.budget)
  return {
    building: '',
    includeEmpty: false,
    search: '',
    viewer: {},
    models: [],
    dovnos: {},
    dovnosSource: 'service',
    dovnosCalculationId: '',
    sheets,
    sheetSettings: Object.fromEntries(sheets.map((sheet) => [sheet.id, mockSheetSettings(sheet.id)])),
  }
}

function mockSheetsWithCounts(report) {
  const hasPositions = Number(report.positionsCount) > 0
  const counts = new Map([
    ['general', hasPositions ? LEAVES.length : 0],
    ['tep', hasPositions ? TEP_POSITIONS.length : 0],
  ])
  return (report.settings?.sheets || MOCK_SHEETS).map((sheet) => {
    const total = counts.get(sheet.id) || 0
    return {
      ...sheet,
      positionsCount: total,
      // В демо-режиме выключенных позиций нет: все позиции листа дают статьи.
      enabledPositionsCount: total,
    }
  })
}

let mockReportSeq = 1
const mockReports = [
  {
    id: mockReportSeq,
    type: 'budget',
    name: 'Бюджетный отчёт',
    createdAt: '2026-01-15T08:00:00.000Z',
    updatedAt: '2026-01-15T10:00:00.000Z',
    recalculatedAt: '2026-01-15T10:00:00.000Z',
    needsRecalc: false,
    positionsCount: LEAVES.length + TEP_POSITIONS.length,
    settings: {
      ...mockDefaultSettings(),
      models: [{ modelId: MODEL_ID, modelName: MODEL_NAME }],
    },
  },
]

let activeSource = 'tangl'

function mockReportSets(report, source = activeSource) {
  const selection = report.settings.models.filter((model) => !source || (model.source || 'tangl') === source)
  const result = selection.map((model) => sets.filter((set) => set.source === (model.source || 'tangl') && set.modelId === model.modelId
    && (model.setId == null || set.setId === model.setId))
    .sort((a, b) => b.versionIndex - a.versionIndex || b.setId - a.setId)[0]).filter(Boolean)
  return clone(result.sort((a, b) => String(b.versionDate).localeCompare(String(a.versionDate)) || b.setId - a.setId))
}

/* --- версии отчётов (демо-режим) ---------------------------------------- */
const mockReportVersions = new Map()

const MOCK_VERSION_REASONS = {
  baseline: 'Исходная версия',
  create: 'Создание отчёта',
  copy: 'Копия отчёта',
  settings: 'Настройки',
  rename: 'Переименование',
  sheets: 'Листы',
  models: 'Модели',
  refresh: 'Снимок данных',
  manual: 'Сохранено вручную',
  restore: 'Восстановление',
}

function mockVersionSignature(report) {
  return JSON.stringify({
    name: report.name,
    settings: report.settings,
    positionsCount: Number(report.positionsCount) || 0,
  })
}

function mockVersionsOf(report) {
  return mockReportVersions.get(String(report.id)) || []
}

function mockCaptureVersion(report, reason, label = null, { force = false } = {}) {
  const list = mockVersionsOf(report)
  const signature = mockVersionSignature(report)
  const latest = list[0]
  if (!force && latest && latest.signature === signature) {
    return { created: false, version: { ...latest, current: true, sameAsCurrent: true } }
  }
  const versionSets = mockReportSets(report, null)
  const version = {
    versionIndex: (latest?.versionIndex || 0) + 1,
    createdAt: new Date().toISOString(),
    reason,
    reasonLabel: MOCK_VERSION_REASONS[reason] || reason,
    label,
    name: report.name,
    positionsCount: Number(report.positionsCount) || 0,
    setsCount: versionSets.length,
    modelsCount: new Set(versionSets.map((set) => set.modelId)).size,
    elements: versionSets.reduce((sum, set) => sum + (Number(set.elements) || 0), 0),
    needsRecalc: Boolean(report.needsRecalc),
    recalculatedAt: report.recalculatedAt || null,
    positionsSource: report.positionsSource || 'seed',
    positionsSeedVersion: report.positionsSeedVersion || 1,
    current: true,
    sameAsCurrent: true,
    signature,
    settings: clone(report.settings),
  }
  mockReportVersions.set(report.id, [version, ...list])
  return { created: true, version }
}

function mockEnsureVersions(report) {
  if (!mockVersionsOf(report).length) mockCaptureVersion(report, 'baseline')
  return mockVersionsOf(report)
}

function mockVersionPayload(report) {
  const list = mockEnsureVersions(report)
  const signature = mockVersionSignature(report)
  let currentVersionIndex = null
  const items = list.map((version) => {
    const sameAsCurrent = version.signature === signature
    const current = sameAsCurrent && currentVersionIndex === null
    if (current) currentVersionIndex = version.versionIndex
    return { ...version, current, sameAsCurrent }
  })
  return {
    reportId: report.id,
    reportName: report.name,
    total: items.length,
    currentVersionIndex,
    items,
  }
}

// Базовая версия демо-отчёта — как у настоящего сервера при первом запуске.
mockCaptureVersion(mockReports[0], 'baseline')

function mockReportSummary(report) {
  const reportSets = mockReportSets(report)
  const versions = mockVersionsOf(report)
  const type = report.type || 'budget'
  const typeMeta = MOCK_REPORT_TYPES.find((item) => item.value === type)
  return {
    id: report.id,
    type,
    typeLabel: typeMeta?.label || type,
    name: report.name,
    createdAt: report.createdAt,
    updatedAt: report.updatedAt,
    recalculatedAt: report.recalculatedAt,
    needsRecalc: Boolean(report.needsRecalc),
    settings: { ...clone(report.settings), models: reportSets.map(({ modelId, modelName }) => ({ modelId, modelName })) },
    positionsUpdatedAt: report.updatedAt,
    positionsSource: 'seed',
    positionsSeedVersion: 1,
    positionsCount: report.positionsCount,
    enabledPositionsCount: Number(report.positionsCount) || 0,
    sheets: mockSheetsWithCounts(report),
    setsCount: reportSets.length,
    modelsCount: new Set(reportSets.map((set) => set.modelId)).size,
    elements: reportSets.reduce((sum, set) => sum + (Number(set.elements) || 0), 0),
    versionsCount: versions.length,
    latestVersion: versions[0]
      ? {
          versionIndex: versions[0].versionIndex,
          createdAt: versions[0].createdAt,
          reason: versions[0].reason,
          label: versions[0].label || null,
        }
      : null,
    newerSets: [],
    hasNewerVersions: false,
  }
}

function mockReportDetail(reportId) {
  const report = mockReports.find((item) => String(item.id) === String(reportId))
  if (!report) {
    throw new ApiError({ code: 'report_not_found', message: `Не найдено: отчёт ${reportId}`, status: 404 })
  }
  return {
    source: activeSource,
    report: mockReportSummary(report),
    sets: mockReportSets(report).map((set) => ({
      set_id: set.setId,
      source: set.source,
      model_id: set.modelId,
      model_name: set.modelName,
      version_id: set.versionId,
      version_index: set.versionIndex,
      version_date: set.versionDate,
      elements: set.elements,
      fields: set.fields,
      synced_at: set.syncedAt,
    })),
  }
}

function resolveSyncItem(item = {}) {
  const models = allModels()
  let model = null
  if (item.modelId) model = models.find((m) => m.id === item.modelId) || null
  if (!model && item.name) model = models.find((m) => m.name === item.name) || null
  if (!model && item.versionId) {
    model =
      models.find((m) => m.id === MODEL_ID && item.versionId === VERSION_ID) ||
      models.find((m) => m.versions.some((v) => v.id === item.versionId)) ||
      null
  }
  if (!model) model = models[0]
  const versionId = item.versionId || model.latest.id
  const version = model.versions.find((v) => v.id === versionId) || model.latest || model.versions[0]
  return { model, versionId, versionIndex: version?.versionIndex ?? model.latestVersionIndex }
}

const STAGE_PLAN = [
  [0.0, 0.08, 'models', 0, 6, 'Подготовка моделей и версий'],
  [0.08, 0.55, 'fetch', 6, 65, 'getTable: 20 полей'],
  [0.55, 0.72, 'join', 65, 80, 'Склейка проходов по Guid'],
  [0.72, 0.9, 'derive', 80, 94, 'Применение правил отбора и measure'],
  [0.9, 1.0, 'save', 94, 100, 'Сохранение набора в SQLite'],
]

function advanceJob(job) {
  const elapsed = Date.now() - job._createdAt
  const t = Math.min(1, elapsed / JOB_DURATION)
  const itemCount = Math.max(1, job.items.length)
  const state = t >= 1 ? 'done' : 'running'
  let stage = 'models'
  let percent = 0
  let message = ''
  for (const [from, to, st, pFrom, pTo, msg] of STAGE_PLAN) {
    if (t >= from && t < to) {
      stage = st
      percent = Math.round(pFrom + ((t - from) / (to - from)) * (pTo - pFrom))
      message = st === 'fetch' ? `${msg} (${Math.min(4, 1 + Math.floor((t - from) / (to - from) * 4))}/4)` : msg
    }
  }
  if (t >= 1) {
    stage = 'done'
    percent = 100
    message = 'Синхронизация завершена'
  }

  const passDone = Math.round((percent / 100) * itemCount)
  job.progress = { done: state === 'done' ? itemCount : passDone, total: itemCount, percent }
  job.stage = stage
  job.message = message
  job.state = state
  job.items.forEach((item, index) => {
    if (state === 'done') {
      item.state = 'done'
      item.elements = Math.round((item.elementsTarget || 0))
    } else if (index < passDone || percent > 10) {
      item.state = 'running'
      item.elements = Math.round(((item.elementsTarget || 0) * percent) / 100)
    }
  })
  if (job.state === 'done' && !job.finishedAt) {
    job.finishedAt = new Date().toISOString()
    finishJob(job)
  }
  if (!job._stageLog.has(stage)) {
    job._stageLog.add(stage)
    job.log.push({
      ts: new Date().toISOString(),
      level: state === 'done' ? 'success' : 'info',
      text: message,
    })
  }
}

function finishJob(job) {
  const resultSets = []
  for (const item of job.items) {
    let existing = sets.find((s) => s.source === job.source && s.versionId === item.versionId)
    if (!existing) {
      const model = modelByName(item.modelName) || allModels()[0]
      existing = {
        setId: sets.length + 1,
        source: job.source,
        modelId: model?.id || MODEL_ID,
        modelName: item.modelName,
        versionId: item.versionId,
        versionIndex: item.versionIndex || 1,
        versionDate: new Date().toISOString(),
        elements: item.elementsTarget || 0,
        fields: 26,
        syncedAt: new Date().toISOString(),
      }
      sets.push(existing)
      if (model) {
        model.synced = {
          setId: existing.setId,
          elements: existing.elements,
          syncedAt: existing.syncedAt,
          fields: 26,
          source: job.source,
        }
        model.versions.forEach((v) => {
          if (v.id === existing.versionId) v.synced = true
        })
      }
    }
    resultSets.push({
      setId: existing.setId,
      modelId: existing.modelId,
      versionId: existing.versionId,
      modelName: existing.modelName,
      elements: existing.elements,
      fields: existing.fields,
    })
  }
  job.result = { sets: resultSets }
  job.log.push({
    ts: new Date().toISOString(),
    level: 'success',
    text: `Готово: ${resultSets.length} набор(ов), ${resultSets.map((s) => s.elements).reduce((a, b) => a + b, 0)} элементов`,
  })
}

function sanitizeJob(job) {
  const copy = clone(job)
  for (const key of Object.keys(copy)) if (key.startsWith('_')) delete copy[key]
  return copy
}

/* ------------------------------------------------------------------ */
/* статус                                                              */
/* ------------------------------------------------------------------ */
let tokenExpiresAt = Date.now() + 5 * 24 * 3600 * 1000

function buildStatus() {
  const expiresInSec = Math.max(0, Math.floor((tokenExpiresAt - Date.now()) / 1000))
  return {
    app: { name: 'BimContour BI', version: '0.1.0', port: 8790, mode: 'mock' },
    token: {
      valid: expiresInSec > 0,
      expiresAt: new Date(tokenExpiresAt).toISOString(),
      expiresInSec,
      user: 'demo@example.invalid',
      companyId: COMPANY_ID,
      source: 'revit-cfg',
    },
    sources: {
      tangl: { available: true },
      bimcontour: { available: false, reason: 'Демо-режим: локальный сервер BI не подключён' },
      dwh: { available: false, reason: 'Демо-режим: DWH не подключён' },
    },
    activeSource,
    db: {
      models: 64,
      versions: allModels().reduce((acc, m) => acc + m.versionsCount, 0),
      syncedSets: sets.length,
      elements: sets.reduce((acc, s) => acc + s.elements, 0),
    },
    demo: true,
  }
}

/* ------------------------------------------------------------------ */
/* детальные листы отчёта (демо-заглушки)                              */
/* ------------------------------------------------------------------ */
const MOCK_DETAIL_PAGES = {
  monolith: {
    title: 'Монолит',
    subtitle: 'Поэтажный расчет монолита и арматуры для проверки тендера',
    columns: [
      { key: 'volume', label: 'Объём, м³', kind: 'num' },
      { key: 'armature', label: 'Арматура, т', kind: 'num' },
      { key: 'rate', label: 'Расход, кг/м³', kind: 'num' },
    ],
    extra: { rates: [] },
  },
  facade: {
    title: 'Фасад',
    subtitle: 'Детальный расчет для проверки тендера',
    columns: [
      { key: 'osn1', label: 'ОснПок1, м²', kind: 'num' },
      { key: 'osn2', label: 'ОснПок2, м.п.', kind: 'num' },
      { key: 'osn3', label: 'ОснПок3, шт', kind: 'num' },
    ],
  },
  doors: {
    title: 'Двери',
    subtitle: 'Поэтажный расчет дверей в BIM модели',
    columns: [{ key: 'count', label: 'Количество, шт', kind: 'num' }],
    extra: { legend: [] },
  },
  premises: {
    title: 'Помещения',
    subtitle: 'Перечень помещений из BIM-модели',
    columns: [
      { key: 'building', label: 'Корпус', kind: 'text' },
      { key: 'floor', label: 'Этаж', kind: 'text' },
      { key: 'number', label: 'Номер', kind: 'text' },
      { key: 'name', label: 'Наименование', kind: 'text' },
      { key: 'department', label: 'Назначение', kind: 'text' },
      { key: 'area', label: 'Площадь, м²', kind: 'num' },
    ],
    extra: { floors: [], legend: [] },
  },
  comparison: {
    title: 'Сопоставление помещений',
    subtitle: 'Сопоставление площадей помещений между BIM-моделью и экспликацией продукта',
    columns: [
      { key: 'buildingProduct', label: 'Корпус продукта', kind: 'text' },
      { key: 'floorProduct', label: 'Этаж продукта', kind: 'text' },
      { key: 'numberProduct', label: 'Номер продукта', kind: 'text' },
      { key: 'nameProduct', label: 'Имя продукта', kind: 'text' },
      { key: 'numberBim', label: 'Номер BIM', kind: 'text' },
      { key: 'floorBim', label: 'Этаж BIM', kind: 'text' },
      { key: 'nameBim', label: 'Имя BIM', kind: 'text' },
      { key: 'areaProduct', label: 'Площадь продукта', kind: 'num' },
      { key: 'areaBim', label: 'Площадь BIM', kind: 'num' },
      { key: 'deltaArea', label: 'Дельта, м2', kind: 'num' },
      { key: 'deltaPercent', label: 'Дельта, %', kind: 'percent' },
      { key: 'result', label: 'Результат проверки', kind: 'text' },
    ],
    extra: { summary: [], results: [], floors: [], legend: [] },
  },
}

/* ------------------------------------------------------------------ */
/* экспорт                                                             */
/* ------------------------------------------------------------------ */
export const mockApi = {
  health: () => respond(() => ({ ok: true, uptimeSec: 3600, demo: true }), 30),

  status: () => respond(buildStatus),
  refreshToken: () =>
    respond(() => {
      tokenExpiresAt = Date.now() + 5 * 24 * 3600 * 1000
      return buildStatus()
    }, 150),
  setSource: (source) =>
    respond(() => {
      if (!['tangl', 'dwh'].includes(source)) {
        throw new ApiError({ code: 'bad_source', message: 'Неизвестный источник данных', status: 400 })
      }
      activeSource = source
      return { ok: true, activeSource }
    }),

  models: ({ search = '', page = 1, pageSize = 50, refresh = false } = {}) =>
    respond(() => {
      if (refresh) updatedAt = new Date().toISOString()
      const needle = search.trim().toLowerCase()
      const filtered = needle
        ? allModels().filter((m) => m.name.toLowerCase().includes(needle))
        : allModels().slice()
      filtered.sort((a, b) => b.latest.date.localeCompare(a.latest.date) || a.name.localeCompare(b.name, 'ru'))
      const total = filtered.length
      const start = (Math.max(1, page) - 1) * pageSize
      return {
        updatedAt,
        total,
        page,
        pageSize,
        items: clone(filtered.slice(start, start + pageSize)),
      }
    }, 130),

  modelVersions: (modelId) =>
    respond(() => {
      const items = modelVersionsByModelId(modelId)
      if (!items) throw new ApiError({ code: 'model_not_found', message: 'Модель не найдена', status: 404 })
      return { items }
    }),

  columns: (modelVersionId) =>
    respond(() => ({
      modelVersionId,
      count: LEAVES.reduce((acc, leaf) => acc + (leaf.fields?.length || 0), 0),
      items: LEAVES.flatMap((leaf) =>
        (leaf.fields || []).map((key) => ({
          key,
          label: fieldLabel(key),
          depth: key.split('.').length,
          kind: key.includes('.Тип.') ? 'type' : 'instance',
          path: key.split('.'),
        })),
      ),
    })),

  syncStart: (payload = {}) =>
    respond(() => {
      if (activeSource === 'dwh' && !buildStatus().sources.dwh.available) {
        throw new ApiError({
          code: 'source_unavailable',
          message: 'Резервный источник DWH недоступен. Переключитесь на Tangl.',
          status: 409,
        })
      }
      const rawItems = Array.isArray(payload.items) && payload.items.length ? payload.items : [{ modelId: MODEL_ID }]
      const items = rawItems.map((item) => {
        const resolved = resolveSyncItem(item)
        return {
          modelName: resolved.model.name,
          versionId: resolved.versionId,
          versionIndex: resolved.versionIndex,
          state: 'queued',
          elements: 0,
          elementsTarget: resolved.model.totalElementsCount,
        }
      })
      const jobId = `sync-mock-${Date.now()}-${++jobSeq}`
      const job = {
        jobId,
        state: 'queued',
        startedAt: new Date().toISOString(),
        finishedAt: null,
        stage: 'models',
        progress: { done: 0, total: items.length, percent: 0 },
        message: 'Задача поставлена в очередь',
        log: [
          {
            ts: new Date().toISOString(),
            level: 'info',
            text: `Создана задача синхронизации (демо-режим, ${items.length} версия(и))`,
          },
        ],
        items,
        result: null,
        source: payload.source || activeSource,
        _createdAt: Date.now(),
        _stageLog: new Set(),
      }
      jobs.set(jobId, job)
      return {
        jobId,
        state: 'queued',
        items: items.map(({ elementsTarget, ...item }) => item),
      }
    }, 120),

  syncJob: (jobId) =>
    respond(() => {
      const job = jobs.get(jobId)
      if (!job) {
        throw new ApiError({ code: 'job_not_found', message: 'Задача синхронизации не найдена', status: 404 })
      }
      advanceJob(job)
      return sanitizeJob(job)
    }, 40),

  syncJobEventsUrl: () => null,

  syncSets: () => respond(() => ({ items: clone(sets) })),

  syncSetDelete: (setId) =>
    respond(() => {
      const index = sets.findIndex((s) => String(s.setId) === String(setId))
      if (index === -1) throw new ApiError({ code: 'set_not_found', message: 'Набор не найден', status: 404 })
      const [removed] = sets.splice(index, 1)
      const model = modelByName(removed.modelName)
      if (model) model.synced = null
      return { ok: true }
    }),

  reports: () => respond(() => ({
    items: mockReports.map(mockReportSummary),
    types: clone(MOCK_REPORT_TYPES),
  }), 80),

  externalDovnosCalculations: () =>
    respond(() => ({ ok: true, calculations: [] }), 40),

  report: (reportId) => respond(() => mockReportDetail(reportId), 60),

  reportCreate: ({ name, type = null, copyFromId = null } = {}) =>
    respond(() => {
      const clean = String(name || '').trim()
      if (!clean) throw new ApiError({ code: 'bad_name', message: 'Имя отчёта не может быть пустым', status: 400 })
      const source = copyFromId ? mockReports.find((item) => String(item.id) === String(copyFromId)) : null
      if (copyFromId && !source) throw new ApiError({ code: 'report_not_found', message: 'Отчёт-источник не найден', status: 404 })
      const reportType = source ? (source.type || 'budget') : (type || 'budget')
      if (!MOCK_REPORT_TYPES.some((item) => item.value === reportType)) {
        throw new ApiError({ code: 'bad_report_type', message: `Неизвестный тип отчёта: ${reportType}`, status: 400 })
      }
      const now = new Date().toISOString()
      mockReportSeq += 1
      const report = {
        id: mockReportSeq,
        type: reportType,
        name: clean,
        createdAt: now,
        updatedAt: now,
        recalculatedAt: source ? null : now,
        needsRecalc: Boolean(source),
        positionsCount: source ? source.positionsCount : 0,
        settings: source
          ? clone(source.settings)
          : mockDefaultSettings(reportType),
      }
      mockReports.push(report)
      const captured = mockCaptureVersion(report, source ? 'copy' : 'create', null, { force: true })
      return { ok: true, ...mockReportDetail(report.id), version: captured.version }
    }, 160),

  reportUpdate: (reportId, payload = {}) =>
    respond(() => {
      const report = mockReports.find((item) => String(item.id) === String(reportId))
      if (!report) throw new ApiError({ code: 'report_not_found', message: 'Отчёт не найден', status: 404 })
      if (payload.name !== undefined) report.name = String(payload.name || '').trim() || report.name
      if (payload.settings) {
        const sheetId = payload.sheetId ? String(payload.sheetId) : null
        const patch = payload.settings || {}
        const { dovnosSource, dovnosCalculationId, ...sheetPatch } = patch
        if (!report.settings.sheets) report.settings = { ...mockDefaultSettings(report.type), ...report.settings }
        if (!report.settings.sheetSettings) report.settings.sheetSettings = mockDefaultSettings(report.type).sheetSettings
        const target = sheetId || 'general'
        if (report.settings.sheetSettings[target]) {
          report.settings.sheetSettings[target] = {
            ...report.settings.sheetSettings[target],
            ...sheetPatch,
            viewer: { ...report.settings.sheetSettings[target].viewer, ...(sheetPatch.viewer || {}) },
          }
        }
        if (patch.sheetSettings) {
          for (const [id, value] of Object.entries(patch.sheetSettings)) {
            if (!report.settings.sheetSettings[id]) continue
            report.settings.sheetSettings[id] = {
              ...report.settings.sheetSettings[id],
              ...value,
              viewer: { ...report.settings.sheetSettings[id].viewer, ...(value?.viewer || {}) },
            }
          }
        }
        if (patch.dovnos && typeof patch.dovnos === 'object' && !Array.isArray(patch.dovnos)) {
          report.settings.dovnos = mergeMockDovnos(report.settings.dovnos, patch.dovnos)
        }
        report.settings = {
          ...report.settings,
          ...patch,
          dovnosSource: String((dovnosSource !== undefined ? dovnosSource : report.settings.dovnosSource) ?? '')
            .trim().toLowerCase() === 'external'
            ? 'external'
            : 'service',
          dovnosCalculationId: String(
            (dovnosCalculationId !== undefined ? dovnosCalculationId : report.settings.dovnosCalculationId) ?? '',
          ).trim().slice(0, 120),
          dovnos: report.settings.dovnos || {},
          sheetSettings: report.settings.sheetSettings,
          viewer: report.settings.sheetSettings.general.viewer,
          models: report.settings.models,
        }
        report.settings.sheets = report.settings.sheets
          || clone(MOCK_TYPE_SHEETS[report.type] || MOCK_TYPE_SHEETS.budget)
      }
      report.updatedAt = new Date().toISOString()
      const captured = mockCaptureVersion(report, payload.name !== undefined ? 'rename' : 'settings')
      return { ...mockReportDetail(report.id), version: captured.version }
    }, 100),

  reportDataSources: (reportId) =>
    respond(() => {
      const report = mockReports.find((item) => String(item.id) === String(reportId)) || mockReports[0]
      return {
        reportId: report?.id ?? null,
        productExplication: {
          source: 'none',
          path: '',
          uploaded: null,
          files: [],
          defaultPath: '',
          demo: true,
        },
      }
    }, 40),

  reportUploadProductExplication: () =>
    respond(() => {
      throw new ApiError({
        code: 'demo',
        message: 'Демо-режим: загрузка Excel доступна только с backend',
        status: 400,
      })
    }, 40),

  reportDeleteProductExplication: () =>
    respond(() => {
      throw new ApiError({
        code: 'demo',
        message: 'Демо-режим: удаление Excel доступно только с backend',
        status: 400,
      })
    }, 40),

  reportSheetCreate: (reportId, name, preset) =>
    respond(() => {
      const report = mockReports.find((item) => String(item.id) === String(reportId))
      if (!report) throw new ApiError({ code: 'report_not_found', message: 'Отчёт не найден', status: 404 })
      if (!report.settings.sheets) {
        report.settings.sheets = clone(MOCK_TYPE_SHEETS[report.type] || MOCK_TYPE_SHEETS.budget)
      }
      if (!report.settings.sheetSettings) report.settings.sheetSettings = mockDefaultSettings(report.type).sheetSettings
      const presetIds = ['monolith', 'facade', 'doors', 'premises']
      const definition = presetIds.includes(preset) ? MOCK_SHEETS.find((sheet) => sheet.id === preset) : null
      if (preset != null && !definition) throw new ApiError({ code: 'bad_sheet_preset', message: 'Неизвестный тип листа', status: 400 })
      if (definition && report.settings.sheets.some((sheet) => sheet.id === definition.id)) {
        throw new ApiError({ code: 'sheet_exists', message: `Лист «${definition.name}» уже существует`, status: 400 })
      }
      const clean = String(name ?? definition?.name ?? '').trim()
      if (!clean) throw new ApiError({ code: 'bad_sheet_name', message: 'Название листа не может быть пустым', status: 400 })
      if (report.settings.sheets.some((sheet) => sheet.name.toLowerCase() === clean.toLowerCase())) {
        throw new ApiError({ code: 'sheet_exists', message: `Лист с названием «${clean}» уже существует`, status: 400 })
      }
      let base = clean.toLowerCase().replace(/[^a-z0-9а-я]+/gi, '-').replace(/^-+|-+$/g, '') || 'sheet'
      if (base === 'general' || presetIds.includes(base)) base = `${base}-sheet`
      let id = definition?.id || base
      let n = 2
      while (report.settings.sheets.some((sheet) => sheet.id === id)) {
        id = `${base}-${n}`
        n += 1
      }
      const sheet = { id, name: clean, order: report.settings.sheets.length }
      report.settings.sheets.push(sheet)
      report.settings.sheetSettings[id] = mockSheetSettings()
      report.updatedAt = new Date().toISOString()
      const captured = mockCaptureVersion(report, 'sheets')
      return { ok: true, sheet, ...mockReportDetail(report.id), version: captured.version }
    }, 120),

  reportSheetRename: (reportId, sheetId, name) =>
    respond(() => {
      const report = mockReports.find((item) => String(item.id) === String(reportId))
      if (!report) throw new ApiError({ code: 'report_not_found', message: 'Отчёт не найден', status: 404 })
      const sheet = (report.settings.sheets || []).find((item) => item.id === sheetId)
      if (!sheet) throw new ApiError({ code: 'sheet_not_found', message: 'Лист не найден', status: 404 })
      if (sheetId === 'general') throw new ApiError({ code: 'sheet_reserved', message: 'Лист «Общее» нельзя переименовать', status: 400 })
      const clean = String(name || '').trim()
      if (!clean) throw new ApiError({ code: 'bad_sheet_name', message: 'Название листа не может быть пустым', status: 400 })
      sheet.name = clean
      report.updatedAt = new Date().toISOString()
      const captured = mockCaptureVersion(report, 'sheets')
      return { ok: true, sheet, ...mockReportDetail(report.id), version: captured.version }
    }, 100),

  reportSheetDelete: (reportId, sheetId) =>
    respond(() => {
      const report = mockReports.find((item) => String(item.id) === String(reportId))
      if (!report) throw new ApiError({ code: 'report_not_found', message: 'Отчёт не найден', status: 404 })
      if (sheetId === 'general') throw new ApiError({ code: 'sheet_reserved', message: 'Лист «Общее» нельзя удалить', status: 400 })
      const sheet = (report.settings.sheets || []).find((item) => item.id === sheetId)
      if (!sheet) throw new ApiError({ code: 'sheet_not_found', message: 'Лист не найден', status: 404 })
      report.settings.sheets = (report.settings.sheets || []).filter((item) => item.id !== sheetId)
      if (report.settings.sheetSettings) delete report.settings.sheetSettings[sheetId]
      report.updatedAt = new Date().toISOString()
      const captured = mockCaptureVersion(report, 'sheets')
      return { ok: true, sheet, moved: 0, ...mockReportDetail(report.id), version: captured.version }
    }, 100),

  reportModels: (reportId, models = [], source = activeSource) =>
    respond(() => {
      const report = mockReports.find((item) => String(item.id) === String(reportId))
      if (!report) throw new ApiError({ code: 'report_not_found', message: 'Отчёт не найден', status: 404 })
      const desired = (Array.isArray(models) ? models : [])
        .map((item) => String(item?.modelId ?? item ?? ''))
        .filter(Boolean)
      if (desired.length && !desired.every((modelId) => sets.some((set) => set.source === source && set.modelId === modelId))) {
        throw new ApiError({ code: 'model_not_synced', message: 'Нет синхронизированных данных для выбранной модели', status: 409 })
      }
      report.settings.models = [
        ...report.settings.models.filter((model) => (model.source || 'tangl') !== source),
        ...desired.map((modelId) => {
          const set = sets.find((item) => item.source === source && item.modelId === modelId)
          return { modelId, modelName: set?.modelName || '', source }
        }),
      ]
      report.positionsCount = report.positionsCount || 0
      report.needsRecalc = false
      report.recalculatedAt = new Date().toISOString()
      report.updatedAt = report.recalculatedAt
      const captured = mockCaptureVersion(report, 'models')
      return { ...mockReportDetail(report.id), setsChanged: true, apply: null, version: captured.version }
    }, 200),

  reportRecalculate: (reportId) =>
    respond(() => {
      const report = mockReports.find((item) => String(item.id) === String(reportId))
      if (!report) throw new ApiError({ code: 'report_not_found', message: 'Отчёт не найден', status: 404 })
      report.needsRecalc = false
      report.recalculatedAt = new Date().toISOString()
      report.updatedAt = report.recalculatedAt
      return { ok: true, apply: null, ...mockReportDetail(report.id) }
    }, 120),

  reportRefresh: (reportId, { source = activeSource, models } = {}) =>
    respond(() => {
      const report = mockReports.find((item) => String(item.id) === String(reportId))
      if (!report) throw new ApiError({ code: 'report_not_found', message: 'Отчёт не найден', status: 404 })
      if (Array.isArray(models)) {
        const selected = models.map((model) => {
          const set = sets.find((item) => item.source === source && item.modelId === model.modelId && item.setId === model.setId)
          if (!set) throw new ApiError({ code: 'model_not_synced', message: 'Нет синхронизированных данных для выбранной модели', status: 409 })
          return { modelId: set.modelId, modelName: set.modelName, source, setId: set.setId }
        })
        report.settings.models = [
          ...report.settings.models.filter((model) => (model.source || 'tangl') !== source),
          ...selected,
        ]
        report.needsRecalc = false
        report.recalculatedAt = new Date().toISOString()
        report.updatedAt = report.recalculatedAt
      }
      const captured = mockCaptureVersion(report, 'refresh')
      return { ok: true, changed: Array.isArray(models), apply: null, ...mockReportDetail(reportId), version: captured.version }
    }, 120),

  /* --- версии отчётов --- */
  reportVersions: (reportId) =>
    respond(() => {
      const report = mockReports.find((item) => String(item.id) === String(reportId))
      if (!report) throw new ApiError({ code: 'report_not_found', message: 'Отчёт не найден', status: 404 })
      return mockVersionPayload(report)
    }, 80),

  reportVersion: (reportId, versionIndex) =>
    respond(() => {
      const report = mockReports.find((item) => String(item.id) === String(reportId))
      if (!report) throw new ApiError({ code: 'report_not_found', message: 'Отчёт не найден', status: 404 })
      const version = mockVersionsOf(report).find((item) => Number(item.versionIndex) === Number(versionIndex))
      if (!version) throw new ApiError({ code: 'version_not_found', message: 'Версия отчёта не найдена', status: 404 })
      return { version, settings: clone(version.settings), positions: [], sets: [], setsCount: version.setsCount, missingSetIds: [] }
    }, 80),

  reportVersionCreate: (reportId, label = null) =>
    respond(() => {
      const report = mockReports.find((item) => String(item.id) === String(reportId))
      if (!report) throw new ApiError({ code: 'report_not_found', message: 'Отчёт не найден', status: 404 })
      mockEnsureVersions(report)
      const captured = mockCaptureVersion(report, 'manual', label, { force: true })
      return { ok: true, ...captured, ...mockReportDetail(report.id) }
    }, 120),

  reportVersionRestore: (reportId, versionIndex) =>
    respond(() => {
      const report = mockReports.find((item) => String(item.id) === String(reportId))
      if (!report) throw new ApiError({ code: 'report_not_found', message: 'Отчёт не найден', status: 404 })
      const version = mockVersionsOf(report).find((item) => Number(item.versionIndex) === Number(versionIndex))
      if (!version) throw new ApiError({ code: 'version_not_found', message: 'Версия отчёта не найдена', status: 404 })
      report.name = version.name
      report.positionsCount = version.positionsCount
      report.settings = clone(version.settings)
      report.needsRecalc = false
      report.recalculatedAt = new Date().toISOString()
      report.updatedAt = report.recalculatedAt
      const captured = mockCaptureVersion(report, 'restore', `Восстановлена версия v${version.versionIndex}`, { force: true })
      return {
        ok: true,
        restoredFrom: Number(versionIndex),
        skippedSetIds: [],
        apply: null,
        version: captured.version,
        ...mockReportDetail(report.id),
      }
    }, 200),

  reportGeneral: ({ reportId, building = '', includeEmpty = 1, sheet = 'general' } = {}) =>
    respond(() => {
      const sheetId = sheet || 'general'
      const report = mockReports.find((item) => String(item.id) === String(reportId)) || mockReports[0]
      if (sheetId === 'tep') {
        if (!report || Number(report.positionsCount) <= 0) {
          return {
            sheet: 'tep',
            kpi: { elements: 0, typesWithData: 0, volume: 0, area: 0 },
            units: [],
            buildings: clone(BUILDINGS),
            scope: building || null,
            dovnosEditable: true,
            dovnosScope: '',
            meta: { sheet: 'tep', positions: 0, levels: 4, unmatchedElements: 0, classificationGapElements: 0 },
            rows: [],
            flat: [],
            activeSets: [],
          }
        }
        return buildTepReport(
          building,
          Number(includeEmpty) === 0 ? 0 : 1,
          report?.settings?.dovnos || {},
        )
      }
      if (sheetId !== 'general') {
        return {
          sheet: sheetId,
          kpi: { elements: TOTAL_ELEMENTS, typesWithData: 0, volume: 0, area: 0 },
          units: [],
          buildings: clone(BUILDINGS),
          scope: building || null,
          dovnosEditable: false,
          dovnosScope: null,
          meta: { sheet: sheetId, positions: 0, levels: 4, unmatchedElements: 0, classificationGapElements: 0 },
          rows: [],
          flat: [],
          activeSets: clone(sets.map((set) => ({
            setId: set.setId,
            source: set.source,
            modelName: set.modelName,
            versionId: set.versionId,
            versionIndex: set.versionIndex,
            versionDate: set.versionDate,
            elements: set.elements,
          }))),
        }
      }
      return buildReport(building, Number(includeEmpty) === 0 ? 0 : 1, report?.settings?.dovnos || {})
    }, 160),

  reportElements: (params = {}) =>
    respond(() => {
      if (params.sheet && params.sheet !== 'general') {
        return { total: 0, totalAll: 0, limit: params.limit ?? 500, offset: params.offset ?? 0, columns: [], items: [], filters: {} }
      }
      if (isClassificationGapParams(params)) {
        return mockClassificationGapElements({
          building: params.building,
          limit: params.limit ?? 500,
          offset: params.offset ?? 0,
          search: params.search,
        })
      }
      if (isUnmatchedParams(params)) {
        return mockUnmatchedElements({
          building: params.building,
          limit: params.limit ?? 500,
          offset: params.offset ?? 0,
          search: params.search,
        })
      }
      const leaf = resolveLeaf(params)
      if (!leaf) {
        throw new ApiError({
          code: 'article_not_found',
          message: 'Статья не найдена: нет типа с таким pathId/typeIds',
          status: 404,
        })
      }
      return mockElements(leaf, {
        building: params.building,
        limit: params.limit ?? 500,
        offset: params.offset ?? 0,
        search: params.search,
        filters: params.filters,
        sort: params.sort,
        dir: params.dir,
      })
    }, 140),

  reportElementIds: (params = {}) =>
    respond(() => {
      if (params.sheet && params.sheet !== 'general') {
        return { total: 0, items: [], limit: params.limit ?? 5000, offset: params.offset ?? 0 }
      }
      if (isClassificationGapParams(params)) {
        return mockClassificationGapElementIds({
          building: params.building,
          limit: params.limit ?? 5000,
        })
      }
      if (isUnmatchedParams(params)) {
        return mockUnmatchedElementIds({
          building: params.building,
          limit: params.limit ?? 5000,
        })
      }
      const leaf = resolveLeaf(params)
      if (!leaf) {
        throw new ApiError({
          code: 'article_not_found',
          message: 'Статья не найдена: нет типа с таким pathId/typeIds',
          status: 404,
        })
      }
      return mockElementIds(leaf, {
        building: params.building,
        limit: params.limit ?? 5000,
        volumeOnly: Boolean(params.volumeOnly),
      })
    }, 100),

  /* --- детальные листы отчёта (демо-заглушки: пустые данные + предупреждение) --- */
  reportPage: ({ reportId, page } = {}) =>
    respond(() => {
      const meta = MOCK_DETAIL_PAGES[page]
      if (!meta) {
        throw new ApiError({ code: 'page_not_found', message: `Неизвестная страница листа: ${page}`, status: 404 })
      }
      const report = mockReports.find((item) => String(item.id) === String(reportId)) || mockReports[0]
      const reportSets = mockReportSets(report)
      return {
        page,
        title: meta.title,
        subtitle: meta.subtitle,
        activeSets: clone(reportSets.map((set) => ({
          setId: set.setId,
          modelId: set.modelId,
          modelName: set.modelName,
          versionId: set.versionId,
          versionIndex: set.versionIndex,
          elements: set.elements,
        }))),
        buildings: [],
        columns: clone(meta.columns),
        rows: [],
        totals: {},
        meta: { rows: 0, elements: 0, demo: true },
        warnings: ['Демо-режим: детальные листы доступны только с backend — данные не загружены.'],
        ...(meta.extra ? clone(meta.extra) : {}),
      }
    }, 80),

  reportPageElements: (params = {}) =>
    respond(() => {
      if (!MOCK_DETAIL_PAGES[params.page]) {
        throw new ApiError({ code: 'page_not_found', message: `Неизвестная страница листа: ${params.page}`, status: 404 })
      }
      let select = params.select
      if (typeof select === 'string') {
        try {
          select = JSON.parse(select)
        } catch {
          select = null
        }
      }
      return { items: [], total: 0, select: select || {} }
    }, 80),

  tanglPlanElements: () => Promise.resolve({ models: [] }),

  reportPlan: ({ page, building = '', floor = '' } = {}) =>
    respond(() => {
      if (page !== 'premises' && page !== 'doors' && page !== 'comparison') {
        throw new ApiError({ code: 'page_not_found', message: `План недоступен для листа: ${page}`, status: 404 })
      }
      return {
        building: String(building || ''),
        floor: String(floor ?? ''),
        width: 0,
        height: 0,
        items: [],
        legend: [],
        warnings: ['Демо-режим: SVG-план доступен только с backend.'],
      }
    }, 80),

  /* Индекс статей для клика в 3D: в демо-режиме пуст (реальный индекс строится только с backend). */
  reportSelectionIndex: ({ sheet = '', building = '' } = {}) =>
    respond(() => ({
      sheet: String(sheet || ''),
      building: building ? String(building) : null,
      items: [],
      total: 0,
      meta: { demo: true },
    }), 20),

  /* Фильтр 3D по корпусу: в демо-режиме реальной версии Tangl нет, группы пустые. */
  reportBuildingElements: ({ building = '' } = {}) =>
    respond(() => ({
      building: building ? String(building) : null,
      items: [],
      total: 0,
      activeSets: [],
      demo: true,
    }), 20),

  bimcontourGeometry: () => respond(() => ({ versionId: '', total: 0, offset: 0, limit: 0, items: [] }), 20),
  bimcontourLevels: () => respond(() => ({ items: [] }), 20),
  bimcontourElement: () => respond(() => { throw new ApiError({ code: 'element_not_found', message: 'Демо-режим: свойства BimContour недоступны', status: 404 }) }, 20),

  viewerSession: (versionId) =>
    respond(() => {
      const model =
        allModels().find(
          (m) =>
            m.id === MODEL_ID &&
            (!versionId || versionId === VERSION_ID) &&
            versionId === VERSION_ID,
        ) || allModels().find((m) => m.versions.some((v) => v.id === versionId)) || allModels()[0]
      const version = model.versions.find((v) => v.id === versionId) || model.latest
      return {
        modelVersionId: version.id,
        modelName: model.name,
        versionIndex: version.versionIndex,
        elements: version.totalElementsCount,
        token: 'DEMO-' + 'A'.repeat(96),
        companyId: COMPANY_ID,
        authServer: 'https://auth.tangl.cloud',
        server: 'https://platform.tangl.cloud',
        cacheServer: 'https://cache.tangl.cloud',
        demo: true,
      }
    }, 120),
}
