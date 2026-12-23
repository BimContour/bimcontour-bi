// Detail report pages (Монолит / Фасад / Двери / Помещения / Сопоставление помещений) — server-side port of the
// Power BI report pages by the binding contract `.tmp/detail-pages-contract.md`.
//
// Data sources:
//   - monolith: enabled sheet positions and report_matches. Volume comes from
//     `data_json['Pars.Объем']` and reinforcement is volume * rate / 1000.
//   - facade: active model elements grouped by facade mapping row and building.
//   - doors: enabled report positions and matching doors from the selected model versions.
//   - premises and comparison: rooms and plans from the selected BIM source.
//   - facade and premises use assigned positions to filter elements when configured.
import * as db from './db.mjs';
import { getPositions } from './positions.mjs';
import { getActiveReportSets, requireReport } from './reports.mjs';
import { parseSetIds, round3, compareSort } from './report.mjs';
import { badRequest, notFound } from './errors.mjs';
import { createLogger } from './log.mjs';
import { floorText, indexPlanRows, modelPlanFloors, planLookup } from './semantic/model-plan-data.mjs';
import { getSnapshotPlanData } from './semantic/snapshot-plan-data.mjs';
import { getBimContourPlanData, buildBimContourSection } from './semantic/bimcontour-plan.mjs';
import {
  buildingsList, rebarRateMap, roomColorsList,
  roomColorMap, doorColorMap, roomColor, doorColor, refKey,
} from './semantic/reference.mjs';
import {
  getFacadeMapping, fasadLevel3, fasadLevel2, fasadIsNfs, fasadOsn,
  fasadInsulationTarget, fasadBaseRows, fasadInsulationRows,
} from './semantic/facade.mjs';
import { getProductExplication } from './semantic/product-explication.mjs';
import { buildRoomComparison } from './semantic/room-comparison.mjs';
import { getReportProductExplicationPath } from './report-sources.mjs';

const log = createLogger('semantic-pages');

export const PAGES = {
  monolith: {
    title: 'Монолит',
    subtitle: 'Поэтажный расчет монолита и арматуры для проверки тендера',
  },
  facade: {
    title: 'Фасад',
    subtitle: 'Детальный расчет для проверки тендера',
  },
  doors: {
    title: 'Двери',
    subtitle: 'Поэтажный расчет дверей в BIM модели',
  },
  premises: {
    title: 'Помещения',
    subtitle: 'Перечень помещений из BIM-модели',
  },
  comparison: {
    title: 'Сопоставление помещений',
    subtitle: 'Сопоставление площадей помещений между BIM-моделью и экспликацией продукта',
  },
};

export const PAGE_IDS = Object.keys(PAGES);

const MONOLITH_GROUPS = new Set([
  '0-цикл: монолитные работы ниже 0',
  '0-цикл: фундаментная плита',
  'Монолитные работы выше отметки 0',
]);

const DOORS_GROUPS = new Set([
  'Двери в помещения собственников',
  'Двери в помещения собственников | Двери в невозводимых перегородках (доп.)',
  'Двери в технические помещения',
  'Двери МОП',
]);

const MONOLITH_COLUMNS = [
  { key: 'volume', label: 'Объём, м³', kind: 'num' },
  { key: 'armature', label: 'Арматура, т', kind: 'num' },
  { key: 'rate', label: 'Расход, кг/м³', kind: 'num' },
];
const FACADE_COLUMNS = [
  { key: 'osn1', label: 'ОснПок1, м²', kind: 'num' },
  { key: 'osn2', label: 'ОснПок2, м.п.', kind: 'num' },
  { key: 'osn3', label: 'ОснПок3, шт', kind: 'num' },
];
const DOORS_COLUMNS = [
  { key: 'count', label: 'Количество, шт', kind: 'num' },
];
const PREMISES_COLUMNS = [
  { key: 'building', label: 'Корпус', kind: 'text' },
  { key: 'floor', label: 'Этаж', kind: 'text' },
  { key: 'number', label: 'Номер', kind: 'text' },
  { key: 'name', label: 'Наименование', kind: 'text' },
  { key: 'department', label: 'Назначение', kind: 'text' },
  { key: 'area', label: 'Площадь, м²', kind: 'num' },
];
const COMPARISON_COLUMNS = [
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
];

const EMPTY_LABEL = '—';

// Поля, без которых расчёт фасада неполон (старые наборы без новых полей).
const FACADE_REQUIRED_FIELDS = [
  "Pars.Тип.Pars['Описание по классификатору']",
  'Pars.KS_Описание',
  "Pars['Код основы'].Pars.Тип.Pars['Описание по классификатору']",
  'Pars.Комментарии',
  'Pars.Ширина',
  'Pars.Тип.Pars.Ширина',
  'Boundings.Top',
  'Boundings.Bottom',
  'Pars.Длина',
  'Pars.Тип.Pars.Профиль.Pars.KS_Периметр',
  'Pars.Площадь',
];

// Поля элемента, которые тянем из data_json для расчёта фасада (json_extract).
const FACADE_FIELD_KEYS = FACADE_REQUIRED_FIELDS;

// ===========================================================================
// Generic helpers
// ===========================================================================
function placeholders(n) {
  return Array.from({ length: n }, () => '?').join(',');
}

function trimText(value) {
  return value === null || value === undefined ? '' : String(value).trim();
}

function buildingLabel(value) {
  return trimText(value) || EMPTY_LABEL;
}

function makeBuildingOrder() {
  const list = buildingsList();
  const rank = new Map(list.map((b, i) => [b, i]));
  const cmp = (a, b) => {
    const ra = rank.has(a) ? rank.get(a) : 10000;
    const rb = rank.has(b) ? rank.get(b) : 10000;
    if (ra !== rb) return ra - rb;
    if (a === b) return 0;
    const ea = a === EMPTY_LABEL ? 1 : 0;
    const eb = b === EMPTY_LABEL ? 1 : 0;
    if (ea !== eb) return ea - eb;
    return String(a).localeCompare(String(b), 'ru');
  };
  return { compare: cmp, list };
}

/** Каноническая подпись этажа: числа без лишних нулей, пусто → «—». */
function floorKey(value) {
  if (value === null || value === undefined) return EMPTY_LABEL;
  const textValue = floorText(value);
  return textValue === null || textValue === '' ? EMPTY_LABEL : textValue;
}

function floorNumber(label) {
  if (typeof label !== 'string' || !/^-?\d+(?:\.\d+)?$/.test(label)) return null;
  const num = Number(label);
  return Number.isFinite(num) ? num : null;
}

function compareFloorLabels(a, b) {
  const na = floorNumber(a);
  const nb = floorNumber(b);
  if (na !== null && nb !== null) return na - nb || String(a).localeCompare(String(b), 'ru');
  if (na !== null) return -1;
  if (nb !== null) return 1;
  if (a === EMPTY_LABEL && b !== EMPTY_LABEL) return 1;
  if (b === EMPTY_LABEL && a !== EMPTY_LABEL) return -1;
  return String(a).localeCompare(String(b), 'ru', { numeric: true });
}

/** Естественная сортировка номеров помещений: «1.7» раньше «1.28», «2.10» после «2.9». */
function tokenizeNatural(value) {
  const s = String(value ?? '');
  const out = [];
  const re = /(\d+)|(\D+)/g;
  let match;
  while ((match = re.exec(s)) !== null) {
    if (match[1] !== undefined) out.push({ num: Number(match[1]), digits: match[1] });
    else out.push({ text: match[2] });
  }
  return out;
}

function compareNatural(a, b) {
  const sa = String(a ?? '');
  const sb = String(b ?? '');
  if (sa === sb) return 0;
  const ta = tokenizeNatural(sa);
  const tb = tokenizeNatural(sb);
  const len = Math.min(ta.length, tb.length);
  for (let i = 0; i < len; i += 1) {
    const x = ta[i];
    const y = tb[i];
    if (x.num !== undefined && y.num !== undefined) {
      if (x.num !== y.num) return x.num - y.num;
      if (x.digits.length !== y.digits.length) return x.digits.length - y.digits.length;
    } else if (x.text !== undefined && y.text !== undefined) {
      const cmp = x.text.localeCompare(y.text, 'ru');
      if (cmp !== 0) return cmp;
    } else {
      return x.num !== undefined ? -1 : 1;
    }
  }
  if (ta.length !== tb.length) return ta.length - tb.length;
  return sa.localeCompare(sb, 'ru');
}

function toNumberLoose(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const s = String(value).replace(/\u00a0/g, ' ').trim();
  if (s === '') return null;
  const normalized = s.replace(/\s+/g, '').replace(',', '.');
  if (!/^[-+]?(?:\d+\.?\d*|\.\d+)$/.test(normalized)) return null;
  const num = Number(normalized);
  return Number.isFinite(num) ? num : null;
}

function parseData(json) {
  if (!json) return {};
  try {
    const data = JSON.parse(json);
    return data && typeof data === 'object' ? data : {};
  } catch {
    return {};
  }
}

function sumNullable(values) {
  let has = false;
  let sum = 0;
  for (const value of values) {
    if (typeof value === 'number' && Number.isFinite(value)) {
      has = true;
      sum += value;
    }
  }
  return has ? sum : null;
}

function roundNullable(value) {
  return value === null || value === undefined ? null : round3(value);
}

function assignTreeValues(roots, valueKeys) {
  const walk = (node) => {
    if (node.children.length) {
      for (const child of node.children) walk(child);
      const values = {};
      for (const key of valueKeys) values[key] = sumNullable(node.children.map((child) => child.values[key]));
      node.values = values;
    } else {
      node.values = node.rawValues || Object.fromEntries(valueKeys.map((key) => [key, null]));
    }
  };
  for (const root of roots) walk(root);
}

function serializeTree(roots, valueKeys, idPrefix) {
  let seq = 0;
  const serialize = (node) => {
    const out = {
      id: `${idPrefix}-${seq++}`,
      level: node.level,
      kind: node.kind,
      label: node.label,
      values: {},
    };
    for (const key of valueKeys) {
      const value = node.values[key];
      out.values[key] = value === null || value === undefined ? null : round3(value);
    }
    if (node.rate !== undefined) out.rate = node.rate;
    out.children = node.children.map(serialize);
    if (node.select) out.select = node.select;
    if (node.elements) out.elements = node.elements;
    return out;
  };
  return roots.map(serialize);
}

function countLeaves(roots) {
  let count = 0;
  const walk = (node) => {
    if (!node.children.length) {
      count += 1;
      return;
    }
    for (const child of node.children) walk(child);
  };
  for (const root of roots) walk(root);
  return count;
}

function sortElementItems(map) {
  return [...map.values()].sort((a, b) => {
    const na = Number(a.elNum);
    const nb = Number(b.elNum);
    const ea = Number.isFinite(na) ? na : 0;
    const eb = Number.isFinite(nb) ? nb : 0;
    if (ea !== eb) return ea - eb;
    if (a.setId !== b.setId) return a.setId - b.setId;
    return String(a.guid).localeCompare(String(b.guid));
  });
}

function elementKey(setId, guid) {
  return `${setId}\u0001${guid}`;
}

// ===========================================================================
// Active sets / positions / select parsing
// ===========================================================================
function getActiveSets(reportId, setIdsParam, source) {
  if (Array.isArray(setIdsParam) && !setIdsParam.length) return [];
  const all = getActiveReportSets(reportId, source);
  const wanted = parseSetIds(setIdsParam);
  if (!wanted) return all;
  return all.filter((set) => wanted.includes(set.set_id));
}

function activeSetsPayload(sets) {
  return sets.map((set) => ({
    setId: set.set_id,
    modelId: set.model_id ?? null,
    modelName: set.model_name ?? null,
    versionId: set.version_id ?? null,
    versionIndex: set.version_index ?? null,
    elements: set.elements ?? 0,
  }));
}

function requirePageId(page) {
  const id = trimText(page);
  if (!Object.prototype.hasOwnProperty.call(PAGES, id)) {
    throw notFound('page_not_found', `Неизвестная страница: ${page === undefined || page === null ? '' : page}`);
  }
  return id;
}

function parseSelect(raw) {
  if (raw === undefined || raw === null) return {};
  let obj = raw;
  if (typeof raw === 'string') {
    const textValue = raw.trim();
    if (!textValue) return {};
    try {
      obj = JSON.parse(textValue);
    } catch (error) {
      throw badRequest('bad_select', 'select: невалидный JSON — ' + error.message);
    }
  }
  if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) {
    throw badRequest('bad_select', 'select должен быть JSON-объектом');
  }
  return obj;
}

function selectValue(select, key) {
  if (!select || select[key] === undefined || select[key] === null) return null;
  return String(select[key]);
}

function positionsForPage(reportId, page, { includeDisabled = false } = {}) {
  const all = getPositions(reportId).filter(Boolean);
  const assigned = all.filter((position) => position.sheet === page);
  if (assigned.length) return assigned.filter((position) => includeDisabled || position.enabled !== false);
  if (page !== 'monolith' && page !== 'doors') return null;
  const positions = all.filter((position) => (
    (includeDisabled || position.enabled !== false) && (!position.sheet || position.sheet === 'general')
  ));
  if (page === 'monolith') {
    return positions.filter((position) => MONOLITH_GROUPS.has(trimText(position.path?.[2])));
  }
  if (page === 'doors') {
    return positions.filter((position) => (
      DOORS_GROUPS.has(trimText(position.path?.[2])) && trimText(position.unit) === 'шт'
    ));
  }
}

function positionLookup(positions) {
  const map = new Map();
  for (const position of positions) {
    if (position.id) map.set(String(position.id), position);
    if (position.typeId) map.set(String(position.typeId), position);
  }
  return map;
}

function pageElementFilter(reportId, page, sets) {
  const positions = positionsForPage(reportId, page);
  if (positions === null) return () => true;
  const matched = new Set();
  if (positions.length && sets.length) {
    const positionIds = [...positionLookup(positions).keys()];
    const setIds = sets.map((set) => set.set_id);
    const rows = db.getDb().prepare(`
      SELECT DISTINCT set_id, guid FROM report_matches
      WHERE report_id = ? AND set_id IN (${placeholders(setIds.length)})
        AND (position_id IN (SELECT value FROM json_each(?)) OR type_id IN (SELECT value FROM json_each(?)))
    `).all(Number(reportId), ...setIds, JSON.stringify(positionIds), JSON.stringify(positionIds));
    for (const row of rows) matched.add(elementKey(row.set_id, row.guid));
  }
  return (row) => matched.has(elementKey(row.setId, row.guid));
}

// ===========================================================================
// Monolith
// ===========================================================================
function collectMonolithRecords({ reportId, sets, positions }) {
  const setIds = sets.map((set) => set.set_id);
  if (!setIds.length || !positions.length) return [];
  const posMap = positionLookup(positions);
  const posIds = [...new Set(positions.flatMap((p) => [p.id, p.typeId].filter(Boolean)).map(String))];
  const ph = placeholders(setIds.length);
  const pph = placeholders(posIds.length);
  const rows = db.getDb().prepare(`
    SELECT m.set_id, m.guid, m.position_id, m.type_id, m.building AS match_building,
           e.building AS element_building, e.floor, e.el_num, e.model_version_id, e.data_json
    FROM report_matches m
    JOIN elements e ON e.set_id = m.set_id AND e.guid = m.guid
    WHERE m.report_id = ? AND m.set_id IN (${ph})
      AND (m.position_id IN (${pph}) OR m.type_id IN (${pph}))
  `).all(Number(reportId), ...setIds, ...posIds, ...posIds);

  const out = [];
  for (const row of rows) {
    const position = posMap.get(String(row.position_id ?? '')) || posMap.get(String(row.type_id ?? ''));
    if (!position) continue;
    const data = parseData(row.data_json);
    const volume = toNumberLoose(data['Pars.Объем']) ?? 0;
    out.push({
      setId: row.set_id,
      guid: row.guid,
      elNum: row.el_num,
      modelVersionId: row.model_version_id,
      building: buildingLabel(row.element_building || row.match_building),
      group: trimText(position.path?.[1] ?? position.group) || EMPTY_LABEL,
      floor: floorKey(row.floor),
      article: trimText(position.name) || EMPTY_LABEL,
      positionId: position.id,
      volume,
      articleSort: position.sort || [],
    });
  }
  return out;
}

function buildMonolithPage({ reportId, sets, rebarRates }) {
  const started = Date.now();
  const order = makeBuildingOrder();
  const allPositions = positionsForPage(reportId, 'monolith', { includeDisabled: true });
  const positions = allPositions.filter((position) => position.enabled !== false);
  const defaults = rebarRateMap();
  const rates = allPositions.map((position) => {
    const article = trimText(position.name) || EMPTY_LABEL;
    const fallback = defaults.get(article);
    return {
      positionId: position.id,
      code: position.code,
      article,
      path: (position.path || []).slice(0, 3).map(trimText).filter(Boolean),
      enabled: position.enabled !== false,
      color: fallback?.color ?? null,
      rate: Object.hasOwn(rebarRates, position.id) ? rebarRates[position.id] : (fallback?.rate ?? null),
    };
  });
  const warnings = [];
  const payload = {
    page: 'monolith',
    title: PAGES.monolith.title,
    subtitle: PAGES.monolith.subtitle,
    activeSets: activeSetsPayload(sets),
    buildings: [],
    columns: MONOLITH_COLUMNS,
    rows: [],
    totals: { volume: null, armature: null, rate: null },
    rates,
    meta: {
      elements: 0, matches: 0, positions: positions.length, articles: positions.length,
      rows: 0, buildings: 0, generatedAt: new Date().toISOString(), elapsedMs: 0,
    },
    warnings,
  };
  if (!sets.length) {
    warnings.push('Нет активных наборов');
    payload.meta.elapsedMs = Date.now() - started;
    return payload;
  }
  if (!positions.length) {
    payload.meta.elapsedMs = Date.now() - started;
    return payload;
  }

  const records = collectMonolithRecords({ reportId, sets, positions });
  const rateMap = new Map(rates.map(({ positionId, rate }) => [positionId, rate]));

  const leafMap = new Map();
  for (const record of records) {
    const key = [record.building, record.group, record.floor, record.positionId].join('\u0001');
    let leaf = leafMap.get(key);
    if (!leaf) {
      leaf = {
        building: record.building,
        group: record.group,
        floor: record.floor,
        article: record.article,
        positionId: record.positionId,
        articleSort: record.articleSort,
        volume: 0,
        elements: new Set(),
      };
      leafMap.set(key, leaf);
    }
    leaf.volume += record.volume;
    leaf.elements.add(elementKey(record.setId, record.guid));
  }

  // building → group → floor → leaves
  const byBuilding = new Map();
  for (const leaf of leafMap.values()) {
    if (!byBuilding.has(leaf.building)) byBuilding.set(leaf.building, new Map());
    const groups = byBuilding.get(leaf.building);
    if (!groups.has(leaf.group)) groups.set(leaf.group, { sort: leaf.articleSort, floors: new Map() });
    const group = groups.get(leaf.group);
    if (compareSort({ sort: leaf.articleSort }, { sort: group.sort }) < 0) group.sort = leaf.articleSort;
    if (!group.floors.has(leaf.floor)) group.floors.set(leaf.floor, []);
    group.floors.get(leaf.floor).push(leaf);
  }

  const buildings = [...byBuilding.keys()].sort((a, b) => order.compare(a, b));
  const roots = [];
  for (const building of buildings) {
    const groupsMap = byBuilding.get(building);
    const buildingNode = {
      level: 0, kind: 'building', label: building, children: [],
      rate: null, select: { building },
    };
    const groups = [...groupsMap.entries()].sort((a, b) => (
      compareSort({ sort: a[1].sort }, { sort: b[1].sort }) || a[0].localeCompare(b[0], 'ru')
    ));
    for (const [groupLabel, group] of groups) {
      const groupNode = {
        level: 1, kind: 'group', label: groupLabel, children: [],
        rate: null, select: { building, group: groupLabel },
      };
      const floors = [...group.floors.keys()].sort(compareFloorLabels);
      for (const floor of floors) {
        const floorNode = {
          level: 2, kind: 'floor', label: floor, children: [],
          rate: null, select: { building, group: groupLabel, floor },
        };
        const leaves = group.floors.get(floor).sort((a, b) => (
          compareSort({ sort: a.articleSort }, { sort: b.articleSort }) || a.article.localeCompare(b.article, 'ru')
        ));
        for (const leaf of leaves) {
          const rate = rateMap.get(leaf.positionId) ?? null;
          const armature = rate === null ? null : (leaf.volume / 1000) * rate;
          floorNode.children.push({
            level: 3,
            kind: 'article',
            label: leaf.article,
            rate,
            rawValues: { volume: leaf.volume, armature },
            children: [],
            select: { building, group: groupLabel, floor, article: leaf.article, positionId: leaf.positionId },
          });
        }
        groupNode.children.push(floorNode);
      }
      buildingNode.children.push(groupNode);
    }
    roots.push(buildingNode);
  }

  // Значения родителей: суммы по колонкам; armature не входит в сумму, если rate null.
  const assign = (node) => {
    if (node.children.length) {
      for (const child of node.children) assign(child);
      node.values = {
        volume: sumNullable(node.children.map((c) => c.values.volume)),
        armature: sumNullable(node.children.map((c) => c.values.armature)),
      };
      node.rate = null;
    } else {
      node.values = node.rawValues;
    }
  };
  for (const root of roots) assign(root);

  payload.rows = serializeTree(roots, ['volume', 'armature'], 'm');
  payload.buildings = buildings;
  payload.totals = {
    volume: roundNullable(sumNullable(roots.map((r) => r.values.volume))),
    armature: roundNullable(sumNullable(roots.map((r) => r.values.armature))),
    rate: null,
  };
  const uniqueElements = new Set(records.map((r) => elementKey(r.setId, r.guid))).size;
  payload.meta = {
    elements: uniqueElements,
    matches: records.length,
    positions: positions.length,
    articles: positions.length,
    rows: countLeaves(roots),
    buildings: buildings.length,
    generatedAt: new Date().toISOString(),
    elapsedMs: Date.now() - started,
  };
  log.info('страница «Монолит» собрана', {
    reportId, sets: sets.length, matches: records.length, rows: payload.meta.rows, elapsedMs: payload.meta.elapsedMs,
  });
  return payload;
}

function monolithElements({ reportId, sets, select }) {
  const positions = positionsForPage(reportId, 'monolith');
  if (!sets.length || !positions.length) return { items: [], total: 0, select };
  const records = collectMonolithRecords({ reportId, sets, positions });
  const fBuilding = selectValue(select, 'building');
  const fGroup = selectValue(select, 'group');
  const fFloor = selectValue(select, 'floor');
  const fArticle = selectValue(select, 'article');
  const fPosition = selectValue(select, 'positionId');
  const picked = new Map();
  for (const record of records) {
    if (fBuilding !== null && record.building !== fBuilding) continue;
    if (fGroup !== null && record.group !== fGroup) continue;
    if (fFloor !== null && record.floor !== floorKey(fFloor)) continue;
    if (fArticle !== null && record.article !== fArticle) continue;
    if (fPosition !== null && record.positionId !== fPosition) continue;
    const key = elementKey(record.setId, record.guid);
    if (!picked.has(key)) {
      picked.set(key, {
        setId: record.setId, modelVersionId: record.modelVersionId, elNum: record.elNum, guid: record.guid,
      });
    }
  }
  const items = sortElementItems(picked);
  return { items, total: items.length, select };
}

// ===========================================================================
// Facade
// ===========================================================================
const facadeIndexCache = new Map();
const FACADE_CACHE_TTL_MS = 5 * 60 * 1000;
const FACADE_CACHE_MAX = 4;

function jsonPath(key) {
  return '$.' + JSON.stringify(key);
}

function buildFacadeIndex(setIds, setStats) {
  const d = db.getDb();
  const ph = placeholders(setIds.length);
  const paths = FACADE_FIELD_KEYS.map(jsonPath);
  const selectFields = FACADE_FIELD_KEYS.map((_, i) => `json_extract(data_json, ?) AS f${i}`).join(', ');

  const mapping = getFacadeMapping();
  // NB: не фильтруем кандидатов в SQL по значению Opis: встроенный LOWER() SQLite
  // не знает кириллицу, а сравнение в DAX регистронезависимо. Тянем нужные поля
  // (json_extract) для элементов с element_guid и считаем lvl3 в JS — индекс
  // кэшируется, так что цена платится один раз на набор.
  const rows = d.prepare(`
    SELECT set_id, guid, el_num, model_version_id, building, element_guid, ${selectFields}
    FROM elements
    WHERE set_id IN (${ph})
      AND element_guid IS NOT NULL AND TRIM(element_guid) <> ''
  `).all(...paths, ...setIds);

  const records = [];
  let lvl3Count = 0;
  let unmappedCount = 0;
  for (const row of rows) {
    const f = {
      opis: row.f0, opisanie: row.f1, osnova: row.f2, komm: row.f3,
      shirina: row.f4, tipShirina: row.f5, top: row.f6, bottom: row.f7,
      dlina: row.f8, perim: row.f9, ploschad: row.f10,
    };
    const lvl3 = fasadLevel3(f);
    if (!lvl3) continue;
    lvl3Count += 1;
    const lvl2 = fasadLevel2(f, lvl3);
    const isNfs = fasadIsNfs(lvl2);
    const osn = fasadOsn(f, lvl3);
    const contribs = [];
    for (const mrow of fasadBaseRows(mapping, lvl3, lvl2, isNfs)) {
      contribs.push({ key: mrow.key, osn1: osn.osn1, osn2: osn.osn2, osn3: osn.osn3 });
    }
    const targetLevel2 = fasadInsulationTarget(f, lvl3);
    if (targetLevel2 !== null) {
      for (const mrow of fasadInsulationRows(mapping, targetLevel2)) {
        contribs.push({ key: mrow.key, osn1: osn.osn1, osn2: null, osn3: null });
      }
    }
    if (!contribs.length) {
      unmappedCount += 1;
      continue;
    }
    records.push({
      setId: row.set_id,
      guid: row.guid,
      elNum: row.el_num,
      modelVersionId: row.model_version_id,
      building: buildingLabel(row.building),
      contribs,
    });
  }
  return {
    records,
    lvl3Elements: lvl3Count,
    unmappedElements: unmappedCount,
    scanned: rows.length,
    setStats,
  };
}

function getFacadeIndex(ids) {
  const sorted = [...ids].sort((a, b) => a - b);
  if (!sorted.length) return { records: [], lvl3Elements: 0, unmappedElements: 0, scanned: 0, setStats: {} };
  const d = db.getDb();
  const ph = placeholders(sorted.length);
  const statsRows = d.prepare(`
    SELECT set_id, COUNT(*) AS c,
           SUM(CASE WHEN element_guid IS NOT NULL AND TRIM(element_guid) <> '' THEN 1 ELSE 0 END) AS eg
    FROM elements WHERE set_id IN (${ph}) GROUP BY set_id
  `).all(...sorted);
  const setStats = {};
  let fingerprint = sorted.join(',');
  for (const row of statsRows) {
    setStats[row.set_id] = { elements: row.c, withGuid: row.eg || 0 };
    fingerprint += `|${row.set_id}:${row.c}:${row.eg || 0}`;
  }
  const hit = facadeIndexCache.get(fingerprint);
  if (hit && Date.now() - hit.at < FACADE_CACHE_TTL_MS) return hit.data;
  const data = buildFacadeIndex(sorted, setStats);
  facadeIndexCache.set(fingerprint, { at: Date.now(), data });
  if (facadeIndexCache.size > FACADE_CACHE_MAX) {
    facadeIndexCache.delete(facadeIndexCache.keys().next().value);
  }
  log.info('индекс фасада построен', {
    sets: sorted.length, scanned: data.scanned, lvl3Elements: data.lvl3Elements, mapped: data.records.length,
  });
  return data;
}

/** For tests/dev: drop the facade index cache. */
export function resetFacadeIndexCache() {
  facadeIndexCache.clear();
}

function facadeSetWarnings(sets, index) {
  const warnings = [];
  const missingFields = new Set();
  for (const set of sets) {
    let fields = null;
    try {
      const parsed = JSON.parse(set.field_names_json || 'null');
      if (Array.isArray(parsed)) fields = parsed;
    } catch {
      fields = null;
    }
    if (fields) {
      const missing = FACADE_REQUIRED_FIELDS.filter((field) => !fields.includes(field));
      if (missing.length) {
        for (const field of missing) missingFields.add(field);
        warnings.push(`В наборе #${set.set_id} отсутствуют поля фасада: ${missing.join(', ')} — часть строк может быть не рассчитана`);
      }
    }
    const stats = index?.setStats?.[set.set_id];
    if (stats && stats.elements > 0 && stats.withGuid === 0) {
      warnings.push(`В наборе #${set.set_id} не заполнен element_guid — элементы набора не участвуют в расчёте фасада`);
    }
  }
  return { warnings, missingFields: [...missingFields] };
}

function buildFacadePage({ reportId, sets }) {
  const started = Date.now();
  const order = makeBuildingOrder();
  const mapping = getFacadeMapping();
  const warnings = [];
  let missingFields = [];
  const payload = {
    page: 'facade',
    title: PAGES.facade.title,
    subtitle: PAGES.facade.subtitle,
    activeSets: activeSetsPayload(sets),
    buildings: [],
    columns: FACADE_COLUMNS,
    rows: [],
    totals: { osn1: null, osn2: null, osn3: null },
    meta: {
      elements: 0, lvl3Elements: 0, unmappedElements: 0, scanned: 0, mappingRows: mapping.rows.length,
      rows: 0, keys: 0, buildings: 0, missingFields: [], generatedAt: new Date().toISOString(), elapsedMs: 0,
    },
    warnings,
  };
  if (!mapping.rows.length) warnings.push('Справочник facade-mapping.json не загружен — фасад не рассчитан');
  if (!sets.length) {
    warnings.push('Нет активных наборов');
    payload.meta.elapsedMs = Date.now() - started;
    return payload;
  }

  const index = getFacadeIndex(sets.map((set) => set.set_id));
  const setWarn = facadeSetWarnings(sets, index);
  warnings.push(...setWarn.warnings);
  missingFields = setWarn.missingFields;
  const records = index.records.filter(pageElementFilter(reportId, 'facade', sets));

  // Агрегация по (mapping row, building): суммы ОснПок1/2/3.
  const leafMap = new Map();
  for (const record of records) {
    for (const contrib of record.contribs) {
      const row = mapping.byKey.get(contrib.key);
      if (!row) continue;
      const key = `${record.building}\u0001${contrib.key}`;
      let agg = leafMap.get(key);
      if (!agg) {
        agg = {
          row, building: record.building,
          s1: 0, h1: false, s2: 0, h2: false, s3: 0, h3: false,
        };
        leafMap.set(key, agg);
      }
      if (typeof contrib.osn1 === 'number' && Number.isFinite(contrib.osn1)) { agg.s1 += contrib.osn1; agg.h1 = true; }
      if (typeof contrib.osn2 === 'number' && Number.isFinite(contrib.osn2)) { agg.s2 += contrib.osn2; agg.h2 = true; }
      if (typeof contrib.osn3 === 'number' && Number.isFinite(contrib.osn3)) { agg.s3 += contrib.osn3; agg.h3 = true; }
    }
  }
  // Строки с нулевыми/пустыми значениями по всем 3 колонкам не выводим.
  const leaves = new Map();
  for (const [key, agg] of leafMap) {
    const raw = {
      osn1: agg.h1 ? agg.s1 : null,
      osn2: agg.h2 ? agg.s2 : null,
      osn3: agg.h3 ? agg.s3 : null,
    };
    const zero = (raw.osn1 === null || raw.osn1 === 0)
      && (raw.osn2 === null || raw.osn2 === 0)
      && (raw.osn3 === null || raw.osn3 === 0);
    if (zero) continue;
    leaves.set(key, { row: agg.row, building: agg.building, rawValues: raw });
  }

  const buildings = [...new Set([...leaves.values()].map((leaf) => leaf.building))]
    .sort((a, b) => order.compare(a, b));

  const roots = [];
  const rootByBuilding = new Map();
  for (const building of buildings) {
    const node = {
      level: 0, kind: 'building', label: building, children: [], select: null,
      _groups: new Map(),
    };
    rootByBuilding.set(building, node);
    roots.push(node);
  }
  // Порядок — по строкам mapping (совпадает с иерархией/сортировкой отчёта).
  for (const row of mapping.rows) {
    for (const building of buildings) {
      const leaf = leaves.get(`${building}\u0001${row.key}`);
      if (!leaf) continue;
      const buildingNode = rootByBuilding.get(building);
      let groupNode = buildingNode._groups.get(row.article);
      if (!groupNode) {
        groupNode = { level: 1, kind: 'group', label: row.article, children: [], _facades: new Map() };
        buildingNode._groups.set(row.article, groupNode);
        buildingNode.children.push(groupNode);
      }
      const facadeKey = `${row.num}.${row.num2}`;
      let facadeNode = groupNode._facades.get(facadeKey);
      if (!facadeNode) {
        facadeNode = { level: 2, kind: 'facade', label: `№ ${row.num}.${row.num2}`, children: [], _lvl2: new Map() };
        groupNode._facades.set(facadeKey, facadeNode);
        groupNode.children.push(facadeNode);
      }
      let lvl2Node = facadeNode._lvl2.get(row.lvl2);
      if (!lvl2Node) {
        lvl2Node = { level: 3, kind: 'level2', label: row.lvl2, children: [] };
        facadeNode._lvl2.set(row.lvl2, lvl2Node);
        facadeNode.children.push(lvl2Node);
      }
      lvl2Node.children.push({
        level: 4, kind: 'article', label: row.lvl3, children: [], key: row.key, rawValues: leaf.rawValues,
      });
    }
  }
  // select = { building, keys: [KEY_FASADE листьев под узлом] }
  const setSelects = (node, building) => {
    if (node.kind === 'article') {
      node.select = { building, keys: [node.key] };
      return [node.key];
    }
    const keys = [];
    const seen = new Set();
    for (const child of node.children) {
      for (const key of setSelects(child, building)) {
        if (!seen.has(key)) { seen.add(key); keys.push(key); }
      }
    }
    node.select = { building, keys };
    return keys;
  };
  for (const root of roots) {
    setSelects(root, root.label);
    for (const node of root.children) delete node._facades;
    delete root._groups;
    const cleanup = (node) => { delete node._facades; delete node._lvl2; for (const child of node.children) cleanup(child); };
    cleanup(root);
  }

  assignTreeValues(roots, ['osn1', 'osn2', 'osn3']);
  payload.rows = serializeTree(roots, ['osn1', 'osn2', 'osn3'], 'f');
  payload.buildings = buildings;
  payload.totals = {
    osn1: roundNullable(sumNullable(roots.map((r) => r.values.osn1))),
    osn2: roundNullable(sumNullable(roots.map((r) => r.values.osn2))),
    osn3: roundNullable(sumNullable(roots.map((r) => r.values.osn3))),
  };
  const keys = new Set([...leaves.values()].map((leaf) => leaf.row.key));
  payload.meta = {
    elements: records.length,
    lvl3Elements: index.lvl3Elements,
    unmappedElements: index.unmappedElements,
    scanned: index.scanned,
    mappingRows: mapping.rows.length,
    rows: countLeaves(roots),
    keys: keys.size,
    buildings: buildings.length,
    missingFields,
    generatedAt: new Date().toISOString(),
    elapsedMs: Date.now() - started,
  };
  log.info('страница «Фасад» собрана', {
    reportId, sets: sets.length, mapped: records.length, rows: payload.meta.rows,
    osn1: payload.totals.osn1, elapsedMs: payload.meta.elapsedMs,
  });
  return payload;
}

function facadeElements({ reportId, sets, select }) {
  if (!sets.length) return { items: [], total: 0, select };
  let keysFilter = null;
  if (select.keys !== undefined && select.keys !== null) {
    if (!Array.isArray(select.keys)) throw badRequest('bad_select', 'select.keys должен быть массивом');
    if (select.keys.length) keysFilter = new Set(select.keys.map((key) => String(key)));
  }
  const fBuilding = selectValue(select, 'building');
  const index = getFacadeIndex(sets.map((set) => set.set_id));
  const picked = new Map();
  for (const record of index.records.filter(pageElementFilter(reportId, 'facade', sets))) {
    if (fBuilding !== null && record.building !== fBuilding) continue;
    if (keysFilter && !record.contribs.some((contrib) => keysFilter.has(contrib.key))) continue;
    const key = elementKey(record.setId, record.guid);
    if (!picked.has(key)) {
      picked.set(key, {
        setId: record.setId, modelVersionId: record.modelVersionId, elNum: record.elNum, guid: record.guid,
      });
    }
  }
  const items = sortElementItems(picked);
  return { items, total: items.length, select };
}

// ===========================================================================
// Doors
// ===========================================================================
function modelDoorDimensions(row) {
  const height = row.doorHeight === null || row.doorHeight === undefined || !Number.isFinite(row.doorHeight)
    ? ''
    : String(Math.round(row.doorHeight));
  const width = row.doorWidth === null || row.doorWidth === undefined || !Number.isFinite(row.doorWidth)
    ? ''
    : String(Math.round(row.doorWidth));
  if (!height && !width) return EMPTY_LABEL;
  return `${height}(h)х${width}`;
}

/** Габариты из Tangl (по атрибутам снимка): {h}(h)х{w}, пустая ширина → {h}(h)х. */
function tanglDoorDimensions(data) {
  const top = toNumberLoose(data['Boundings.Top']);
  const bottom = toNumberLoose(data['Boundings.Bottom']);
  const delta = (top ?? 0) - (bottom ?? 0);
  const width = toNumberLoose(data['Pars.Ширина']) ?? toNumberLoose(data['Pars.Тип.Pars.Ширина']);
  const heightText = delta > 0 ? String(Math.round(delta)) : '';
  const widthText = width !== null && width > 0 ? String(Math.round(width)) : '';
  if (!heightText && !widthText) return EMPTY_LABEL;
  if (heightText && widthText) return `${heightText}(h)х${widthText}`;
  if (heightText) return `${heightText}(h)х`;
  return `(h)х${widthText}`;
}

function collectDoorRecords({ reportId, sets, positions, modelData }) {
  const stats = { matches: 0, elements: 0 };
  const setIds = sets.map((set) => set.set_id);
  if (!setIds.length || !positions.length) return { records: [], stats };
  const posMap = positionLookup(positions);
  const posIds = [...new Set(positions.flatMap((p) => [p.id, p.typeId].filter(Boolean)).map(String))];
  const ph = placeholders(setIds.length);
  const pph = placeholders(posIds.length);
  const rows = db.getDb().prepare(`
    SELECT m.set_id, m.guid, m.position_id, m.type_id, m.building AS match_building,
           e.building AS element_building, e.floor, e.el_num, e.model_version_id, e.data_json
    FROM report_matches m
    JOIN elements e ON e.set_id = m.set_id AND e.guid = m.guid
    WHERE m.report_id = ? AND m.set_id IN (${ph})
      AND (m.position_id IN (${pph}) OR m.type_id IN (${pph}))
  `).all(Number(reportId), ...setIds, ...posIds, ...posIds);

  const records = [];
  for (const row of rows) {
    const position = posMap.get(String(row.position_id ?? '')) || posMap.get(String(row.type_id ?? ''));
    if (!position) continue;
    const data = parseData(row.data_json);
    const door = modelData.doorsByKey.get(JSON.stringify([row.set_id, row.el_num]));
    const floor = floorKey(door?.floor || row.floor);
    const dimensions = door ? modelDoorDimensions(door) : tanglDoorDimensions(data);
    records.push({
      setId: row.set_id,
      guid: row.guid,
      elNum: row.el_num,
      modelVersionId: row.model_version_id,
      building: buildingLabel(door?.building || row.element_building || row.match_building),
      group: trimText(position.path?.[2]) || EMPTY_LABEL,
      floor,
      dimensions,
      article: trimText(position.name) || EMPTY_LABEL,
      positionSort: position.sort || [],
    });
  }
  stats.matches = records.length;
  stats.elements = new Set(records.map((r) => elementKey(r.setId, r.guid))).size;
  return { records, stats };
}

/** Легенда плана: только использованные на плане назначения (в порядке room-colors). */
function planLegend(roomRows) {
  const ref = roomColorsList();
  const refOrder = new Map(ref.map((row, i) => [refKey(row?.purpose), i]));
  const refColors = roomColorMap();
  const used = new Map();
  for (const room of roomRows) {
    const dept = trimText(room.department) || EMPTY_LABEL;
    const key = refKey(dept);
    if (used.has(key)) continue;
    used.set(key, {
      purpose: dept,
      color: roomColor(dept, refColors),
    });
  }
  return [...used.values()].sort((a, b) => {
    const ia = refOrder.has(refKey(a.purpose)) ? refOrder.get(refKey(a.purpose)) : 10000;
    const ib = refOrder.has(refKey(b.purpose)) ? refOrder.get(refKey(b.purpose)) : 10000;
    if (ia !== ib) return ia - ib;
    return a.purpose.localeCompare(b.purpose, 'ru');
  });
}

function buildDoorsPage({ reportId, sets, modelData }) {
  const started = Date.now();
  const order = makeBuildingOrder();
  const positions = positionsForPage(reportId, 'doors');
  const warnings = [];
  const payload = {
    page: 'doors',
    title: PAGES.doors.title,
    subtitle: PAGES.doors.subtitle,
    activeSets: activeSetsPayload(sets),
    buildings: [],
    columns: DOORS_COLUMNS,
    rows: [],
    totals: { count: null },
    legend: planLegend(modelData.rooms),
    floors: modelPlanFloors(modelData, order.compare, compareFloorLabels),
    meta: {
      elements: 0, matches: 0, positions: positions.length, articles: positions.length, rows: 0,
        generatedAt: new Date().toISOString(), elapsedMs: 0,
    },
    warnings,
  };
  warnings.push(...modelData.warnings);
  if (!sets.length) {
    warnings.push('Нет активных наборов');
    payload.meta.elapsedMs = Date.now() - started;
    return payload;
  }
  if (!positions.length) {
    payload.meta.elapsedMs = Date.now() - started;
    return payload;
  }

  const { records, stats } = collectDoorRecords({ reportId, sets, positions, modelData });

  // Порядок групп — по position.sort (getPositions уже отсортирован).
  const groupSort = new Map();
  for (const position of positions) {
    const group = trimText(position.path?.[2]) || EMPTY_LABEL;
    if (!groupSort.has(group)) groupSort.set(group, position.sort || []);
  }

  const leafMap = new Map();
  for (const record of records) {
    const key = [record.building, record.group, record.floor, record.dimensions, record.article].join('\u0001');
    let leaf = leafMap.get(key);
    if (!leaf) {
      leaf = {
        building: record.building, group: record.group, floor: record.floor,
        dimensions: record.dimensions, article: record.article,
        positionSort: record.positionSort, count: 0, elements: [],
      };
      leafMap.set(key, leaf);
    }
    leaf.count += 1;
    leaf.elements.push(modelElementRef(record));
  }

  // building → group → floor → dimensions → leaves
  const byBuilding = new Map();
  for (const leaf of leafMap.values()) {
    if (!byBuilding.has(leaf.building)) byBuilding.set(leaf.building, new Map());
    const groups = byBuilding.get(leaf.building);
    if (!groups.has(leaf.group)) groups.set(leaf.group, new Map());
    const floors = groups.get(leaf.group);
    if (!floors.has(leaf.floor)) floors.set(leaf.floor, new Map());
    const dims = floors.get(leaf.floor);
    if (!dims.has(leaf.dimensions)) dims.set(leaf.dimensions, []);
    dims.get(leaf.dimensions).push(leaf);
  }

  const buildings = [...byBuilding.keys()].sort((a, b) => order.compare(a, b));
  const roots = [];
  for (const building of buildings) {
    const groups = byBuilding.get(building);
    const buildingNode = { level: 0, kind: 'building', label: building, children: [], select: { building } };
    const groupEntries = [...groups.entries()].sort((a, b) => (
      compareSort({ sort: groupSort.get(a[0]) || [] }, { sort: groupSort.get(b[0]) || [] })
      || a[0].localeCompare(b[0], 'ru')
    ));
    for (const [groupLabel, floors] of groupEntries) {
      const groupNode = {
        level: 1, kind: 'group', label: groupLabel, children: [],
        select: { building, group: groupLabel },
      };
      for (const floor of [...floors.keys()].sort(compareFloorLabels)) {
        const dims = floors.get(floor);
        const floorNode = {
          level: 2, kind: 'floor', label: floor, children: [],
          select: { building, group: groupLabel, floor },
        };
        const dimEntries = [...dims.entries()].sort((a, b) => a[0].localeCompare(b[0], 'ru', { numeric: true }));
        for (const [dimensions, leaves] of dimEntries) {
          const dimNode = {
            level: 3, kind: 'dimensions', label: dimensions, children: [],
            select: { building, group: groupLabel, floor, dimensions },
          };
          leaves.sort((a, b) => (
            compareSort({ sort: a.positionSort }, { sort: b.positionSort }) || a.article.localeCompare(b.article, 'ru')
          ));
          for (const leaf of leaves) {
            dimNode.children.push({
              level: 4, kind: 'article', label: leaf.article, children: [],
              rawValues: { count: leaf.count },
              elements: leaf.elements,
              select: { building, group: groupLabel, floor, dimensions, article: leaf.article },
            });
          }
          floorNode.children.push(dimNode);
        }
        groupNode.children.push(floorNode);
      }
      buildingNode.children.push(groupNode);
    }
    roots.push(buildingNode);
  }

  assignTreeValues(roots, ['count']);
  payload.rows = serializeTree(roots, ['count'], 'd');
  payload.buildings = buildings;
  const totalCount = sumNullable(roots.map((r) => r.values.count));
  payload.totals = { count: totalCount === null ? null : round3(totalCount) };
  payload.legend = planLegend(modelData.rooms);

  payload.meta = {
    elements: stats.elements,
    matches: stats.matches,
    positions: positions.length,
    articles: positions.length,
    rows: countLeaves(roots),
    generatedAt: new Date().toISOString(),
    elapsedMs: Date.now() - started,
  };
  log.info('страница «Двери» собрана', {
    reportId, sets: sets.length, matches: stats.matches, rows: payload.meta.rows,
  });
  return payload;
}

function doorsElements({ reportId, sets, select, modelData }) {
  const positions = positionsForPage(reportId, 'doors');
  if (!sets.length || !positions.length) return { items: [], total: 0, select };
  const { records } = collectDoorRecords({ reportId, sets, positions, modelData });
  const fBuilding = selectValue(select, 'building');
  const fGroup = selectValue(select, 'group');
  const fFloor = selectValue(select, 'floor');
  const fDimensions = selectValue(select, 'dimensions');
  const fArticle = selectValue(select, 'article');
  const picked = new Map();
  for (const record of records) {
    if (fBuilding !== null && record.building !== fBuilding) continue;
    if (fGroup !== null && record.group !== fGroup) continue;
    if (fFloor !== null && record.floor !== floorKey(fFloor)) continue;
    if (fDimensions !== null && record.dimensions !== fDimensions) continue;
    if (fArticle !== null && record.article !== fArticle) continue;
    const key = elementKey(record.setId, record.guid);
    if (!picked.has(key)) {
      picked.set(key, {
        setId: record.setId, modelVersionId: record.modelVersionId, elNum: record.elNum, guid: record.guid,
      });
    }
  }
  const items = sortElementItems(picked);
  return { items, total: items.length, select };
}

// ===========================================================================
// Premises
// ===========================================================================
function buildPremisesPage({ reportId, sets, modelData }) {
  const started = Date.now();
  const order = makeBuildingOrder();
  const warnings = [...modelData.warnings];
  const matchesPosition = pageElementFilter(reportId, 'premises', sets);
  const rooms = modelData.rooms.filter(matchesPosition);
  const legend = planLegend(rooms);
  const payload = {
    page: 'premises',
    title: PAGES.premises.title,
    subtitle: PAGES.premises.subtitle,
    activeSets: activeSetsPayload(sets),
    buildings: [],
    floors: [],
    columns: PREMISES_COLUMNS,
    rows: [],
    totals: { area: null },
    legend,
    meta: {
      rooms: 0, area: 0, buildings: 0, floors: 0,
      generatedAt: new Date().toISOString(), elapsedMs: 0,
    },
    warnings,
  };
  if (!sets.length) {
    warnings.push('Нет активных наборов');
    payload.meta.elapsedMs = Date.now() - started;
    return payload;
  }
  if (!modelData.available) {
    payload.meta.elapsedMs = Date.now() - started;
    return payload;
  }

  const colorMap = roomColorMap();
  const rows = [];
  const idSeen = new Set();
  for (const room of rooms) {
    const building = buildingLabel(room.building);
    const floor = room.floor === null || room.floor === undefined || room.floor === '' ? EMPTY_LABEL : room.floor;
    let id = `room:${room.elementId || [building, floor, room.number, room.name].join('|')}`;
    if (idSeen.has(id)) {
      let suffix = 2;
      while (idSeen.has(`${id}#${suffix}`)) suffix += 1;
      id = `${id}#${suffix}`;
    }
    idSeen.add(id);
    rows.push({
      id,
      building,
      floor,
      number: room.number,
      name: room.name,
      department: room.department,
      area: room.area,
      color: roomColor(room.department, colorMap),
      tanglGuid: room.tanglGuid ?? null,
      elementId: room.elementId || null,
      ...modelElementRef(room),
    });
  }
  rows.sort((a, b) => (
    order.compare(a.building, b.building)
    || compareFloorLabels(a.floor, b.floor)
    || compareNatural(a.number, b.number)
    || compareNatural(a.name, b.name)
  ));

  const totalArea = sumNullable(rows.map((row) => row.area));
  const planData = rooms.length === modelData.rooms.length ? modelData : indexPlanRows(
    modelData.rows.filter((row) => row.category !== 'Помещение' || matchesPosition(row)), warnings,
  );
  const floors = modelPlanFloors(planData, order.compare, compareFloorLabels);
  payload.rows = rows;
  payload.buildings = [...new Set(rows.map((row) => row.building))].sort((a, b) => order.compare(a, b));
  payload.floors = floors;
  payload.footprints = roomFootprints(rooms);
  payload.totals = { area: totalArea === null ? null : round3(totalArea) };
  payload.meta = {
    rooms: rows.length,
    area: totalArea === null ? 0 : round3(totalArea),
    buildings: payload.buildings.length,
    floors: floors.length,
    generatedAt: new Date().toISOString(),
    elapsedMs: Date.now() - started,
  };
  log.info('страница «Помещения» собрана', {
    reportId, rooms: rows.length, area: payload.meta.area, elapsedMs: payload.meta.elapsedMs,
  });
  return payload;
}

function premisesElements({ reportId, sets, select, modelData, page = 'premises' }) {
  if (!sets.length) return { items: [], total: 0, select };
  if (!modelData.available) return { items: [], total: 0, select };
  const fBuilding = selectValue(select, 'building');
  const fFloor = selectValue(select, 'floor');
  const fNumber = selectValue(select, 'number');
  const matchesPosition = page === 'premises' ? pageElementFilter(reportId, page, sets) : () => true;
  const items = modelData.rooms.filter((room) => (
    (fBuilding === null || room.building === fBuilding)
    && (fFloor === null || floorKey(room.floor) === floorKey(fFloor))
    && (fNumber === null || room.number === fNumber)
    && matchesPosition(room)
  )).map(modelElementRef);
  return { items, total: items.length, select };
}

// ===========================================================================
// Room comparison (Сопоставление помещений)
// ===========================================================================
function buildComparisonPage({ reportId, sets, modelData }) {
  const started = Date.now();
  const order = makeBuildingOrder();
  const products = getProductExplication({ path: getReportProductExplicationPath(reportId) });
  const warnings = [];
  for (const warning of [...(modelData.warnings || []), ...(products.warnings || [])]) {
    const textValue = trimText(warning);
    if (textValue && !warnings.includes(textValue)) warnings.push(textValue);
  }
  const legend = planLegend(modelData.rooms);
  const payload = {
    page: 'comparison',
    title: PAGES.comparison.title,
    subtitle: PAGES.comparison.subtitle,
    activeSets: activeSetsPayload(sets),
    buildings: [],
    floors: [],
    legend,
    columns: COMPARISON_COLUMNS,
    rows: [],
    summary: [],
    results: [],
    totals: { areaProduct: null, areaBim: null, deltaArea: null },
    meta: {
      products: 0, rooms: 0, rows: 0, matched1to1: 0, onlyProduct: 0, onlyBim: 0,
      modelAvailable: modelData.available, productAvailable: products.available,
      productSheet: products.sheetName ?? null,
      generatedAt: new Date().toISOString(), elapsedMs: 0,
    },
    warnings,
  };
  if (!sets.length) {
    warnings.push('Нет активных наборов');
    payload.meta.elapsedMs = Date.now() - started;
    return payload;
  }

  const rooms = modelData.available ? modelData.rooms : [];
  const comparison = buildRoomComparison({
    products: products.available ? products.rows : [],
    revitRooms: rooms,
  });
  const rows = comparison.rows.map((row) => ({
    ...row,
    select: row.buildingBim && row.floorBim !== null && row.floorBim !== undefined
      && row.numberBim !== null && row.numberBim !== undefined
      ? { building: row.buildingBim, floor: row.floorBim, number: row.numberBim }
      : null,
  }));
  const buildings = [...new Set(rooms.map((room) => buildingLabel(room.building)))]
    .sort((a, b) => order.compare(a, b));
  payload.buildings = buildings;
  payload.floors = modelPlanFloors(modelData, order.compare, compareFloorLabels);
  payload.rows = rows;
  payload.summary = comparison.summary;
  payload.footprints = roomFootprints(rooms);
  payload.results = comparison.results;
  payload.totals = comparison.totals;
  payload.meta = {
    ...comparison.meta,
    modelAvailable: modelData.available,
    productAvailable: products.available,
    productSheet: products.sheetName ?? null,
    generatedAt: new Date().toISOString(),
    elapsedMs: Date.now() - started,
  };
  log.info('страница «Сопоставление помещений» собрана', {
    reportId, rows: rows.length, products: comparison.meta.products, rooms: comparison.meta.rooms,
    elapsedMs: payload.meta.elapsedMs,
  });
  return payload;
}

// ===========================================================================
// Plan (premises / doors)
// ===========================================================================
const PLAN_PAGES = new Set(['premises', 'doors', 'comparison']);
const PLAN_STROKES = {
  Помещение: '#4b5563',
  Дверь: '#7c2d12',
  Стена: '#9ca3af',
  Окно: '#3b82f6',
  Колонна: '#6b7280',
};

function buildPlanPayload(entry, modelData) {
  const roomColorLookup = roomColorMap();
  const doorColorLookup = doorColorMap();
  const items = entry.items.map((row) => {
    const item = {
      category: row.category,
      path: row.path,
      labelPoint: row.labelPoint,
      fill: null,
      stroke: PLAN_STROKES[row.category] || '#9ca3af',
      label: null,
      number: null,
      name: null,
      department: null,
      area: null,
      doorType: null,
      doorHeight: null,
      doorWidth: null,
      tanglGuid: row.tanglGuid ?? null,
      ...modelElementRef(row),
      ...(row.open ? { open: true } : {}),
    };
    if (row.category === 'Помещение') {
      item.fill = roomColor(row.department, roomColorLookup);
      item.label = row.number || row.name || '';
      item.number = row.number || null;
      item.name = row.name || null;
      item.department = row.department || null;
      item.area = row.area;
    } else if (row.category === 'Дверь') {
      item.fill = doorColor(row.doorType, doorColorLookup);
      item.label = row.doorType || null;
      item.doorType = row.doorType || null;
      item.doorRoomType = row.doorRoomType || null;
      item.doorHeight = row.doorHeight;
      item.doorWidth = row.doorWidth;
      item.doorLength = row.doorLength;
    } else if (row.category === 'Стена') {
      item.wallCode = row.wallCode || null;
      item.wallDescription = row.wallDescription || null;
      item.wallHeight = row.wallHeight;
      item.wallWidth = row.wallWidth;
    }
    return item;
  });
  const legend = planLegend(entry.items.filter((row) => row.category === 'Помещение'));
  return {
    building: entry.building,
    floor: entry.floor,
    width: entry.width ?? 0,
    height: entry.height ?? 0,
    items,
    axes: entry.axes || [],
    legend,
    warnings: [...(entry.warnings || modelData.warnings || [])],
  };
}

function getPlan({ page, building, floor, reportId, setIds, source }) {
  const pageId = requirePageId(page);
  if (!PLAN_PAGES.has(pageId)) {
    throw notFound('plan_not_available', `План недоступен для страницы «${pageId}»: только premises, doors и comparison`);
  }
  const buildingRaw = trimText(building);
  const floorRaw = trimText(floor);
  if (!buildingRaw || !floorRaw) {
    throw badRequest('bad_request', 'Параметры building и floor обязательны');
  }
  const buildingKey = buildingLabel(buildingRaw);
  const floorValue = floorKey(floorRaw);
  if (source === 'bimcontour') {
    const sets = getActiveSets(reportId, setIds, source);
    return getBimContourPlanData(sets).then(async (modelData) => {
      const entry = planLookup(modelData, buildingKey, floorValue);
      if (entry) return buildPlanPayload(await buildBimContourSection(modelData, entry), modelData);
      return {
        building: buildingKey, floor: floorValue, width: 0, height: 0, items: [], legend: [],
        warnings: [...modelData.warnings, `Нет данных BimContour для корпуса «${buildingKey}» и этажа «${floorValue}»`],
      };
    });
  }
  return { building: buildingKey, floor: floorValue, width: 0, height: 0, items: [], legend: [], warnings: [] };
}

// ===========================================================================
// Public API
// ===========================================================================
function withPlanData({ reportId, sets, source }, compute) {
  if (source === 'bimcontour') {
    return getBimContourPlanData(sets).then((modelData) => compute({ reportId, sets, modelData }));
  }
  return getSnapshotPlanData(sets).then((modelData) => compute({ reportId, sets, modelData }));
}

export function getSemanticPage({ reportId, page, setIds, source = db.metaGet('active_source', 'tangl') } = {}) {
  const id = Number(reportId);
  const report = requireReport(id);
  const pageId = requirePageId(page);
  const sets = getActiveSets(id, setIds, source);
  if (pageId === 'monolith') return buildMonolithPage({ reportId: id, sets, rebarRates: report.settings.rebarRates });
  if (pageId === 'facade') return buildFacadePage({ reportId: id, sets });
  const compute = pageId === 'doors' ? buildDoorsPage : pageId === 'comparison' ? buildComparisonPage : buildPremisesPage;
  return withPlanData({ reportId: id, sets, source }, compute);
}

export function getSemanticPageElements({ reportId, page, setIds, select, source = db.metaGet('active_source', 'tangl') } = {}) {
  const id = Number(reportId);
  requireReport(id);
  const pageId = requirePageId(page);
  const parsedSelect = parseSelect(select);
  const sets = getActiveSets(id, setIds, source);
  if (pageId === 'monolith') return monolithElements({ reportId: id, sets, select: parsedSelect });
  if (pageId === 'facade') return facadeElements({ reportId: id, sets, select: parsedSelect });
  const compute = pageId === 'doors' ? doorsElements : premisesElements;
  return withPlanData({ reportId: id, sets, source }, (params) => compute({ ...params, page: pageId, select: parsedSelect }));
}

export function getSemanticPagePlan({ reportId, page, building, floor, setIds, source = db.metaGet('active_source', 'tangl') } = {}) {
  if (reportId !== undefined && reportId !== null) {
    const id = Number(reportId);
    requireReport(id);
  }
  return getPlan({ page, building, floor, reportId, setIds, source });
}

export async function getTanglPlanElements({ reportId, setIds }) {
  const sets = getActiveSets(reportId, setIds, 'tangl').filter((set) => set.source === 'tangl');
  const data = await getSnapshotPlanData(sets);
  const rooms = roomColorMap();
  const doors = doorColorMap();
  return { models: data.models.map((model) => ({
    ...model,
    items: model.items.map((row) => ({
      ...row,
      stroke: PLAN_STROKES[row.category],
      fill: row.category === 'Помещение' ? roomColor(row.department, rooms)
        : row.category === 'Дверь' ? doorColor(row.doorType, doors) : null,
    })),
  })) };
}

function modelElementRef(row) {
  return {
    setId: row.setId, modelVersionId: row.modelVersionId || row.versionId,
    elNum: row.elNum, guid: row.guid, building: row.building, floor: row.floor,
  };
}

function roomFootprints(rooms) {
  return rooms.filter((row) => row.roomBoundary && Number.isFinite(row.elevation) && Number.isInteger(row.elNum))
    .map((row) => ({
      ...modelElementRef(row), category: row.category, name: row.name,
      boundary: row.roomBoundary, elevation: row.elevation,
    }));
}

export const __testing = {
  parseSelect, selectValue, compareNatural, compareFloorLabels, floorKey, toNumberLoose,
  tanglDoorDimensions, modelDoorDimensions, facadeSetWarnings,
};
