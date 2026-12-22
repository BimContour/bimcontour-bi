// Расчёт листа «Сопоставление помещений».
//
// Соединяет экспликацию продукта (Excel) и помещения BIM-моделей по ключу
// «корпус | этаж | номер». Корпуса и назначения задаются нейтральным
// демонстрационным справочником; для своих данных замените seed/semantic. Результат:
//   - rows: построчная сверка (статус, дельта площади, результат проверки);
//   - summary: сводка площадей по каноническим назначениям;
//   - results: список значений «Результат проверки» для срезa;
//   - totals/meta: итоги и диагностика.
import { buildingsList } from './reference.mjs';

const EMPTY_LABEL = '—';

/** Демонстрационное сопоставление назначений: «Назначение (экспликация)» → «Назначение (Revit)». */
export const PURPOSE_MAPPING = Object.freeze([
  ['Демо: офис', 'Демо: офис'],
  ['Демо: технические помещения', 'Демо: технические помещения'],
  ['Демо: МОП', 'Демо: МОП'],
  ['Демо: паркинг', 'Демо: паркинг'],
]);

/** Канонический список демонстрационных назначений Revit. */
export const CANONICAL_PURPOSES = Object.freeze([
  'Демо: офис',
  'Демо: технические помещения',
  'Демо: МОП',
  'Демо: паркинг',
]);

/** Порядок вариантов «Результат проверки» для среза/сортировки. */
export const RESULT_ORDER = Object.freeze([
  'Отклонение в пределах 8%',
  'Отклонение более 8%',
  'Нет данных для сравнения',
  '1 к 1',
  '1 продукт -> несколько BIM',
  'Несколько продуктов -> 1 BIM',
  'Многие ко многим',
  'Только продукт',
  'Только BIM',
]);

const TRANSLIT = {
  А: 'A', В: 'B', Е: 'E', К: 'K', М: 'M', Н: 'H', О: 'O', Р: 'R', С: 'C', Т: 'T', У: 'Y', Х: 'X',
  а: 'a', в: 'b', е: 'e', к: 'k', м: 'm', н: 'h', о: 'o', р: 'r', с: 'c', т: 't', у: 'y', х: 'x',
};

function trimText(value) {
  if (value === null || value === undefined) return '';
  return String(value).trim();
}

function translit(value) {
  return String(value ?? '').replace(/[АВЕКМНОРСТУХавекмнорстух]/g, (char) => TRANSLIT[char] || char);
}

function numberOrNull(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const text = String(value).replace(/\u00a0/g, ' ').trim();
  if (!text) return null;
  const normalized = text.replace(/\s+/g, '').replace(',', '.');
  if (!/^[-+]?(?:\d+\.?\d*|\.\d+)$/.test(normalized)) return null;
  const num = Number(normalized);
  return Number.isFinite(num) ? num : null;
}

function numberText(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (Number.isInteger(value)) return String(value);
    return String(Number(value.toFixed(10)));
  }
  return String(value).trim();
}

/** Нормализация части ключа: верхний регистр + trim (число этажа — без «.0»). */
function normalizeKeyPart(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return numberText(value).toUpperCase();
  return String(value).trim().toUpperCase();
}

/** Нормализация номера: транслит, запятая → точка, число из первой и второй части. */
export function numberKeyPart(value) {
  if (value === null || value === undefined) return '';
  const trimmed = String(value).trim();
  const t = translit(trimmed);
  const norm = t.replace(/,/g, '.');
  const parts = norm.split('.');
  const parsePart = (part) => {
    if (part === undefined || part === '') return null;
    if (!/^[-+]?(?:\d+\.?\d*|\.\d+)$/.test(part)) return null;
    const num = Number(part);
    return Number.isFinite(num) ? num : null;
  };
  const a = parsePart(parts[0]);
  const b = parts.length > 1 ? parsePart(parts[1]) : null;
  if (a === null) return t.toUpperCase();
  if (b === null) return numberText(a);
  return `${numberText(a)}.${numberText(b)}`;
}

/** Корпус для сверки: в демо-версии названия корпусов продукта и BIM совпадают. */
export function buildingForCompare(building, floor) {
  if (building === null || building === undefined) return null;
  void floor;
  const value = String(building).trim();
  return value || null;
}

function betweenDelimiters(text, start, end) {
  const startIndex = text.indexOf(start);
  if (startIndex < 0) return '';
  const rest = text.slice(startIndex + start.length);
  const endIndex = rest.indexOf(end);
  return endIndex < 0 ? rest : rest.slice(0, endIndex);
}

/** Нормализация этажа: Level → номер этажа, если KSlvlnum пуст. */
export function floorFromLevel(level) {
  if (level === null || level === undefined) return null;
  const t = String(level);
  if (t.startsWith('АНТР-')) {
    const base = numberOrNull(betweenDelimiters(t, '-', ' '));
    return base === null ? null : base + 0.1;
  }
  if (t.startsWith('ЭТАЖ-')) return numberOrNull(betweenDelimiters(t, '-', ' '));
  if (t.startsWith('КРОВ-')) return 99;
  if (t.startsWith('L')) return numberOrNull(betweenDelimiters(t, 'L', '_').replace(',', '.'));
  return null;
}

function matchKey(building, floor, number, side, rowId) {
  const normalizedBuilding = normalizeKeyPart(building);
  const normalizedLevel = normalizeKeyPart(floor);
  const normalizedNumber = numberKeyPart(number);
  if (normalizedBuilding && normalizedLevel && normalizedNumber) {
    return `${normalizedBuilding}|${normalizedLevel}|${normalizedNumber}`;
  }
  return `__${side}__${rowId}`;
}

/** JoinText из TMDL: null'ы убираются, значения trim+distinct, склейка « | ». */
function joinText(values) {
  const clean = [];
  const seen = new Set();
  for (const value of values || []) {
    if (value === null || value === undefined) continue;
    const text = String(value).trim();
    if (seen.has(text)) continue;
    seen.add(text);
    clean.push(text);
  }
  if (!clean.length) return null;
  return clean.join(' | ');
}

function sumAreas(values) {
  let sum = 0;
  for (const value of values || []) {
    if (typeof value === 'number' && Number.isFinite(value)) sum += value;
  }
  return sum;
}

function round3(value) {
  return Math.round(value * 1000) / 1000;
}

function round6(value) {
  return Math.round(value * 1e6) / 1e6;
}

function compareNatural(a, b) {
  const sa = String(a ?? '');
  const sb = String(b ?? '');
  if (sa === sb) return 0;
  const re = /(\d+)|(\D+)/g;
  const tokenize = (s) => {
    const out = [];
    let m;
    while ((m = re.exec(s)) !== null) {
      out.push(m[1] !== undefined ? { num: Number(m[1]), digits: m[1] } : { text: m[2] });
    }
    return out;
  };
  const ta = tokenize(sa);
  const tb = tokenize(sb);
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

function makeBuildingRank() {
  const list = buildingsList();
  const rank = new Map(list.map((name, index) => [name, index]));
  return (name) => {
    const key = String(name ?? '').trim();
    if (rank.has(key)) return rank.get(key);
    if (key === EMPTY_LABEL) return 10000;
    return 5000;
  };
}

function resultFor(status, deltaPercent) {
  if (status !== '1 к 1') return status;
  if (deltaPercent === null || deltaPercent === undefined) return 'Нет данных для сравнения';
  if (Math.abs(deltaPercent) > 0.08) return 'Отклонение более 8%';
  return 'Отклонение в пределах 8%';
}

function statusFor(productCount, bimCount) {
  if (productCount === null) return 'Только BIM';
  if (bimCount === null) return 'Только продукт';
  if (productCount === 1 && bimCount === 1) return '1 к 1';
  if (productCount === 1 && bimCount > 1) return '1 продукт -> несколько BIM';
  if (productCount > 1 && bimCount === 1) return 'Несколько продуктов -> 1 BIM';
  return 'Многие ко многим';
}

function buildProductGroups(products) {
  const groups = new Map();
  let index = 0;
  for (const product of products || []) {
    if (!product) continue;
    const floor = typeof product.floor === 'number' && Number.isFinite(product.floor)
      ? product.floor
      : numberOrNull(product.floor);
    const number = product.number === null || product.number === undefined ? null : product.number;
    if (floor === null || number === null) continue;
    index += 1;
    const mappedBuilding = buildingForCompare(product.building, floor);
    const key = matchKey(mappedBuilding, floor, number, 'PRODUCT', index);
    let group = groups.get(key);
    if (!group) {
      group = {
        key,
        buildingKey: mappedBuilding,
        count: 0,
        building: null,
        floor: null,
        number: null,
        names: [],
        purposes: [],
        areas: [],
      };
      groups.set(key, group);
    }
    group.count += 1;
    if (group.building === null && product.building !== null && product.building !== undefined) group.building = product.building;
    if (group.floor === null && floor !== null) group.floor = floor;
    if (group.number === null && number !== null) group.number = number;
    group.names.push(product.name);
    group.purposes.push(product.purpose);
    group.areas.push(product.area);
  }
  for (const group of groups.values()) {
    group.name = joinText(group.names);
    group.purpose = joinText(group.purposes);
    group.area = sumAreas(group.areas);
  }
  return groups;
}

function buildBimGroups(revitRooms) {
  const groups = new Map();
  let index = 0;
  for (const room of revitRooms || []) {
    if (!room) continue;
    index += 1;
    const floor = numberOrNull(room.floor) ?? floorFromLevel(room.level || room.floor);
    const mappedBuilding = buildingForCompare(room.building, floor);
    const key = matchKey(mappedBuilding, floor, room.number, 'BIM', index);
    let group = groups.get(key);
    if (!group) {
      group = {
        key,
        buildingKey: mappedBuilding,
        count: 0,
        building: null,
        floor: null,
        number: null,
        names: [],
        departments: [],
        areas: [],
        elementIds: [],
        tanglGuids: [],
        elements: [],
        categories: [],
        sourceFiles: [],
      };
      groups.set(key, group);
    }
    group.count += 1;
    if (group.building === null && room.building !== null && room.building !== undefined && String(room.building).trim() !== '') group.building = room.building;
    if (group.floor === null && floor !== null && floor !== undefined) group.floor = floor;
    if (group.number === null && room.number !== null && room.number !== undefined && String(room.number).trim() !== '') group.number = room.number;
    group.names.push(room.name);
    group.departments.push(room.department);
    group.areas.push(room.area);
    group.elementIds.push(room.elementId);
    group.tanglGuids.push(room.tanglGuid);
    group.elements.push({
      modelVersionId: room.versionId, setId: room.setId, elNum: room.elNum,
      guid: room.guid, building: room.building, floor: room.floor,
    });
    group.categories.push(room.category);
    group.sourceFiles.push(room.sourceFile);
  }
  for (const group of groups.values()) {
    group.name = joinText(group.names);
    group.department = joinText(group.departments);
    group.area = sumAreas(group.areas);
    group.elementId = joinText(group.elementIds);
    group.tanglGuid = joinText(group.tanglGuids);
    group.category = joinText(group.categories);
    group.sourceFile = joinText(group.sourceFiles);
    group.tanglGuidList = [...new Set(group.tanglGuids.map((g) => String(g ?? '').trim().toLowerCase()).filter(Boolean))];
    group.elementIdList = [...new Set(group.elementIds.map((id) => String(id ?? '').trim()).filter(Boolean))];
  }
  return groups;
}

function buildSummary(products, revitRooms) {
  const mapping = new Map(PURPOSE_MAPPING.map(([from, to]) => [String(from).trim(), String(to).trim()]));
  const productAreas = new Map(CANONICAL_PURPOSES.map((purpose) => [purpose, 0]));
  const productSeen = new Set();
  for (const product of products || []) {
    if (!product) continue;
    const purpose = trimText(product.purpose);
    if (!purpose) continue;
    const canonical = mapping.get(purpose);
    if (!canonical) continue;
    const area = typeof product.area === 'number' && Number.isFinite(product.area) ? product.area : 0;
    productAreas.set(canonical, (productAreas.get(canonical) || 0) + area);
    productSeen.add(canonical);
  }
  const bimAreas = new Map(CANONICAL_PURPOSES.map((purpose) => [purpose, 0]));
  const bimSeen = new Set();
  for (const room of revitRooms || []) {
    if (!room) continue;
    const department = trimText(room.department);
    if (!bimAreas.has(department)) continue;
    const area = typeof room.area === 'number' && Number.isFinite(room.area) ? room.area : 0;
    bimAreas.set(department, (bimAreas.get(department) || 0) + area);
    bimSeen.add(department);
  }
  return CANONICAL_PURPOSES.map((purpose, index) => {
    const areaProduct = productSeen.has(purpose) ? productAreas.get(purpose) || 0 : null;
    const areaBim = bimSeen.has(purpose) ? bimAreas.get(purpose) || 0 : null;
    const deltaArea = areaProduct !== null && areaBim !== null ? areaBim - areaProduct : null;
    return {
      id: `purpose-${index + 1}`,
      order: index + 1,
      purpose,
      areaProduct: areaProduct === null ? null : round3(areaProduct),
      areaBim: areaBim === null ? null : round3(areaBim),
      deltaArea: deltaArea === null ? null : round3(deltaArea),
    };
  });
}

function buildResults(rows) {
  const counts = new Map();
  for (const row of rows) {
    const value = row.result;
    if (!value) continue;
    counts.set(value, (counts.get(value) || 0) + 1);
  }
  const order = new Map(RESULT_ORDER.map((value, index) => [value, index]));
  return [...counts.entries()]
    .sort((a, b) => {
      const ia = order.has(a[0]) ? order.get(a[0]) : 1000;
      const ib = order.has(b[0]) ? order.get(b[0]) : 1000;
      if (ia !== ib) return ia - ib;
      return a[0].localeCompare(b[0], 'ru');
    })
    .map(([value, count]) => ({ value, count }));
}

function compareRows(a, b) {
  const aDelta = a.deltaArea;
  const bDelta = b.deltaArea;
  if (aDelta !== null && aDelta !== undefined && bDelta !== null && bDelta !== undefined && aDelta !== bDelta) {
    return aDelta - bDelta;
  }
  if ((aDelta === null || aDelta === undefined) !== (bDelta === null || bDelta === undefined)) {
    return aDelta === null || aDelta === undefined ? 1 : -1;
  }
  const rankA = a._buildingRank;
  const rankB = b._buildingRank;
  if (rankA !== rankB) return rankA - rankB;
  const floorA = a.floorProduct ?? a.floorBim;
  const floorB = b.floorProduct ?? b.floorBim;
  if (floorA !== null && floorB !== null && floorA !== floorB) return floorA - floorB;
  return compareNatural(a.numberProduct ?? a.numberBim, b.numberProduct ?? b.numberBim)
    || compareNatural(a.nameProduct ?? a.nameBim, b.nameProduct ?? b.nameBim);
}

/**
 * Построить сверку помещений.
 * @param {{ products?: object[], revitRooms?: object[] }} params
 */
export function buildRoomComparison({ products = [], revitRooms = [] } = {}) {
  const productGroups = buildProductGroups(products);
  const bimGroups = buildBimGroups(revitRooms);
  const buildingRank = makeBuildingRank();

  const rows = [];
  const seenBim = new Set();
  const makeRow = (key, productGroup, bimGroup) => {
    const productCount = productGroup ? productGroup.count : null;
    const bimCount = bimGroup ? bimGroup.count : null;
    const status = statusFor(productCount, bimCount);
    const areaProductRaw = productGroup ? productGroup.area : null;
    const areaBimRaw = bimGroup ? bimGroup.area : null;
    const hasBoth = areaProductRaw !== null && areaBimRaw !== null;
    const deltaRaw = hasBoth ? areaBimRaw - areaProductRaw : null;
    const percentRaw = hasBoth && areaProductRaw !== 0 ? deltaRaw / areaProductRaw : null;
    const result = resultFor(status, percentRaw);
    const buildingKey = productGroup?.buildingKey ?? bimGroup?.buildingKey ?? null;
    return {
      id: `cmp:${key}`,
      key,
      status,
      result,
      buildingProduct: productGroup ? productGroup.building : null,
      floorProduct: productGroup ? productGroup.floor : null,
      numberProduct: productGroup ? productGroup.number : null,
      nameProduct: productGroup ? productGroup.name : null,
      purposeProduct: productGroup ? productGroup.purpose : null,
      areaProduct: areaProductRaw === null ? null : round3(areaProductRaw),
      countProduct: productCount,
      buildingBim: bimGroup ? bimGroup.building : null,
      floorBim: bimGroup ? bimGroup.floor : null,
      numberBim: bimGroup ? bimGroup.number : null,
      nameBim: bimGroup ? bimGroup.name : null,
      purposeBim: bimGroup ? bimGroup.department : null,
      areaBim: areaBimRaw === null ? null : round3(areaBimRaw),
      countBim: bimCount,
      categoryBim: bimGroup ? bimGroup.category : null,
      elementId: bimGroup ? bimGroup.elementId : null,
      tanglGuid: bimGroup ? bimGroup.tanglGuid : null,
      sourceFile: bimGroup ? bimGroup.sourceFile : null,
      buildingKey,
      deltaArea: deltaRaw === null ? null : round3(deltaRaw),
      deltaPercent: percentRaw === null ? null : round6(percentRaw),
      _buildingRank: buildingRank(buildingKey),
      tanglGuidList: bimGroup ? bimGroup.tanglGuidList : [],
      elementIdList: bimGroup ? bimGroup.elementIdList : [],
      elements: bimGroup ? bimGroup.elements : [],
    };
  };

  for (const [key, productGroup] of productGroups) {
    const bimGroup = bimGroups.get(key) || null;
    if (bimGroup) seenBim.add(key);
    rows.push(makeRow(key, productGroup, bimGroup));
  }
  for (const [key, bimGroup] of bimGroups) {
    if (seenBim.has(key)) continue;
    rows.push(makeRow(key, null, bimGroup));
  }
  rows.sort(compareRows);

  const summary = buildSummary(products, revitRooms);
  const results = buildResults(rows);
  const totals = {
    areaProduct: round3(sumAreas(rows.map((row) => row.areaProduct))),
    areaBim: round3(sumAreas(rows.map((row) => row.areaBim))),
    deltaArea: round3(sumAreas(rows.map((row) => row.deltaArea))),
  };
  const meta = {
    products: (products || []).length,
    rooms: (revitRooms || []).length,
    rows: rows.length,
    matched1to1: rows.filter((row) => row.status === '1 к 1').length,
    onlyProduct: rows.filter((row) => row.status === 'Только продукт').length,
    onlyBim: rows.filter((row) => row.status === 'Только BIM').length,
    results: Object.fromEntries(results.map((item) => [item.value, item.count])),
  };
  return {
    rows: rows.map(({ _buildingRank, ...row }) => row),
    summary,
    results,
    totals,
    meta,
  };
}
