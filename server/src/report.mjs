// Report aggregation: general matrix (key-based leaves, 4 levels) + synthetic rows
// ("Элементы без статьи" / "Не хватает параметров классификации") + element lists.
import * as db from './db.mjs';
import { getTypes, loadSeedMeta, columnsForTypes } from './seeds.mjs';
import { getPositions } from './positions.mjs';
import { getReportDovnos, TEP_SHEET_ID } from './reports.mjs';
import { ApiError } from './errors.mjs';
import { createLogger } from './log.mjs';
import {
  FILL_STATUS_VALUES,
  fillStatusOf,
  missingFillFields,
  partialElementSql,
} from './domain/fill-status.mjs';
import { formulaFields } from './domain/formula.mjs';
import {
  CLASSIFICATION_GAP_COLUMN_KEY,
  CLASSIFICATION_GAP_COLUMN_LABEL,
  CLASSIFICATION_GAP_HINT,
  CLASSIFICATION_GAP_LABEL,
  CLASSIFICATION_GAP_PATH_ID,
  classificationGapText,
} from './domain/classification-gaps.mjs';

const log = createLogger('report');

/**
 * Синтетическая «статья» матрицы: элементы выгруженных наборов, не попавшие ни в одну позицию.
 * Не является позицией справочника, поэтому ей нельзя нажать «условия/формула», но по ней можно
 * открыть список элементов и подсветить их во вьюере (pathId — маркер, а не ключ КЛ_Ключ).
 * Вторая синтетическая строка (CLASSIFICATION_GAP_PATH_ID) — подмножество этих элементов,
 * которым не хватает параметра классификации; в «Элементах без статьи» их уже нет.
 */
export const UNMATCHED_PATH_ID = '__unmatched__';
export const UNMATCHED_LABEL = 'Элементы без статьи';
export const UNMATCHED_HINT =
  'Элементы из выгруженных моделей, которые не попали ни в одну статью (позицию отчёта)';

/** Режимы списка элементов без типа: «без статьи» и «не хватает параметров классификации». */
const ELEMENT_LIST_MODE = {
  unmatched: 'unmatched',
  classificationGap: 'classificationGap',
};

export function round3(n) {
  if (n === null || n === undefined) return null;
  const x = Number(n);
  if (!Number.isFinite(x)) return null;
  return Math.round(x * 1000) / 1000;
}

function placeholders(n) {
  return Array.from({ length: n }, () => '?').join(',');
}

export function parseSetIds(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  const list = String(raw).split(',').map((s) => Number(String(s).trim())).filter((n) => Number.isInteger(n) && n > 0);
  return list.length ? [...new Set(list)] : null;
}

export function parseIdList(raw) {
  if (raw === undefined || raw === null || raw === '') return [];
  const src = Array.isArray(raw) ? raw : String(raw).split(',');
  return [...new Set(src.map((s) => String(s).trim()).filter(Boolean))];
}

/** Сложить карты значений `{ [scope]: { [code]: number } }` в новую карту. */
function mergeScopedValues(target, source) {
  const result = target || {};
  for (const [rawScope, values] of Object.entries(source || {})) {
    if (!values || typeof values !== 'object' || Array.isArray(values)) continue;
    const scope = String(rawScope ?? '').trim();
    for (const [rawCode, rawValue] of Object.entries(values)) {
      const code = String(rawCode ?? '').trim();
      const value = Number(rawValue);
      if (!code || !Number.isFinite(value) || !value) continue;
      if (!result[scope]) result[scope] = {};
      result[scope][code] = round3((Number(result[scope][code]) || 0) + value);
    }
  }
  return result;
}

/** Сумма значений по всем корпусам: `{ [scope]: { [code]: number } }` → `{ [code]: number }`. */
function sumScopedValues(source) {
  const result = {};
  for (const values of Object.values(source || {})) {
    if (!values || typeof values !== 'object' || Array.isArray(values)) continue;
    for (const [rawCode, rawValue] of Object.entries(values)) {
      const code = String(rawCode ?? '').trim();
      const value = Number(rawValue);
      if (!code || !Number.isFinite(value) || !value) continue;
      result[code] = round3((Number(result[code]) || 0) + value);
    }
  }
  return result;
}

/** Sort types the same way the seed does: [l1..l5, articleKey]. */
export function compareSort(a, b) {
  const sa = a.sort || [];
  const sb = b.sort || [];
  for (let i = 0; i < 5; i++) {
    const va = Number(sa[i] ?? 0);
    const vb = Number(sb[i] ?? 0);
    if (va !== vb) return va - vb;
  }
  return String(sa[5] ?? '').localeCompare(String(sb[5] ?? ''), 'ru');
}

function orderedTypes(types) {
  return [...types].sort(compareSort);
}

/** Типы-статьи выбранного листа: только статьи позиций этого листа. Без листа — все типы. */
function typesForSheet(reportId, sheetId) {
  const types = getTypes(reportId);
  if (!sheetId) return types;
  const positions = getPositions(reportId).filter(
    (position) => (position.sheet || 'general') === sheetId,
  );
  if (!positions.length) return [];
  const codes = new Set(
    positions.map((position) => String(position.code ?? '').trim()).filter(Boolean),
  );
  const positionIds = new Set(
    positions.map((position) => String(position.id ?? '').trim()).filter(Boolean),
  );
  return types.filter(
    (type) =>
      (type.positionId && positionIds.has(String(type.positionId))) ||
      codes.has(String(type.pathId || type.key || type.id)),
  );
}

/** Build leaf descriptors (unique pathId = hierarchy key / type key) in matrix order. */
export function buildLeaves(types) {
  const map = new Map();
  for (const t of orderedTypes(types)) {
    const pathId = t.pathId || t.key || t.id;
    let leaf = map.get(pathId);
    if (!leaf) {
      leaf = {
        pathId,
        key: t.key || pathId,
        path: Array.isArray(t.path) && t.path.length >= 4 ? t.path.slice(0, 4) : [t.group || '', '', '', t.name],
        typeIds: [],
        unit: t.unit || null,
        units: new Set(),
        sort: t.sort,
        group: t.group,
        formula: t.formula || null,
        measure: t.measure || null,
      };
      map.set(pathId, leaf);
    }
    leaf.typeIds.push(t.id);
    if (t.unit) {
      leaf.units.add(t.unit);
      if (!leaf.unit) leaf.unit = t.unit;
    }
  }
  const leaves = [...map.values()];
  for (const leaf of leaves) {
    leaf.units = [...leaf.units];
    leaf.mixedUnit = leaf.units.length > 1;
  }
  return leaves;
}

function getActiveSets(reportId, setIdsParam) {
  const id = Number(reportId);
  if (!Number.isInteger(id) || id <= 0) return [];
  const all = db.getDb().prepare(`
    SELECT s.* FROM report_sets rs
    JOIN sync_sets s ON s.set_id = rs.set_id
    WHERE rs.report_id = ?
    ORDER BY s.set_id
  `).all(id);
  const wanted = parseSetIds(setIdsParam);
  if (!wanted) return all;
  return all.filter((s) => wanted.includes(s.set_id));
}

function setIdsOf(sets) {
  return sets.map((s) => s.set_id);
}

function activeSetsPayload(sets) {
  return sets.map((s) => ({
    setId: s.set_id,
    source: s.source,
    modelName: s.model_name,
    versionId: s.version_id,
    versionIndex: s.version_index,
    versionDate: s.version_date,
    elements: s.elements,
  }));
}

// ---------------------------------------------------------------------------
// /api/report/general
// ---------------------------------------------------------------------------
export function getGeneralReport({
  reportId,
  setIds,
  building,
  includeEmpty = false,
  sheet = null,
  externalDovnos = null,
} = {}) {
  const started = Date.now();
  const id = Number(reportId);
  const sheetId = sheet ? String(sheet).trim() : null;
  // «ТЭП» — лист ручных метрик: позиции не отбирают элементы Tangl, поэтому
  // синтетические строки «Элементы без статьи» / срез классификации здесь не нужны.
  const manualSheet = sheetId === TEP_SHEET_ID;
  const externalActive = Boolean(externalDovnos);
  const types = typesForSheet(id, sheetId).filter((t) => t.enabled !== false);
  const typeIds = types.map((t) => t.id);
  const leaves = buildLeaves(types);
  // Ручные корректировки BIM по статьям: итог = BIM модели + довнос (может быть отрицательным).
  const externalDovnosScopes = externalActive ? mergeScopedValues({}, externalDovnos.dovnos) : null;
  const externalTepScopes = externalActive
    ? mergeScopedValues(mergeScopedValues({}, externalDovnosScopes), externalDovnos.tep)
    : null;
  const dovnosByScope = externalActive ? externalDovnosScopes : getReportDovnos(id);
  const sets = getActiveSets(id, setIds);
  const ids = setIdsOf(sets);
  const d = db.getDb();
  const buildingValue = building ? String(building).trim() : null;

  // Leaf aggregates. Позиции применяются по принципу «все подошедшие», поэтому строк matches
  // на элемент может быть больше одной: сумму BIM считаем по строкам без частичных, количество —
  // DISTINCT guid (с частичными: «Кол-во» и статус показывают все элементы статьи).
  const leafAgg = new Map();
  let totalElements = 0;
  let unmatchedElements = 0;
  let classificationGapElements = 0;
  let buildings = [];
  if (ids.length) {
    const where = [`report_id = ?`, `set_id IN (${placeholders(ids.length)})`];
    const params = [id, ...ids];
    if (buildingValue) { where.push('building = ?'); params.push(buildingValue); }
    if (sheetId) {
      if (typeIds.length) {
        where.push(`type_id IN (${placeholders(typeIds.length)})`);
        params.push(...typeIds);
      } else {
        where.push('1 = 0');
      }
    }
    const whereSql = `WHERE ${where.join(' AND ')}`;
    // Статус заполнения статьи: «частичные» — элементы без рассчитанного объёма
    // (мера 0 или пусто) или без обязательного параметра («Номер корпуса»).
    // Считаем сразу в группировке по path_id, без второго прохода по matches.
    // Частичные элементы не входят в объём: SUM(measure) берёт только не-частичные строки
    // (тот же предикат partialElementSql). Если частичны все элементы статьи, BIM = 0
    // (а не NULL), чтобы строка с элементами оставалась в матрице; elements/partialElements
    // и статус по-прежнему учитывают все элементы.
    const partialExpr = partialElementSql({ measureExpr: 'measure', buildingExpr: 'building' }).sql;
    const rows = d.prepare(`SELECT path_id,
        SUM(CASE WHEN ${partialExpr} THEN 0 ELSE measure END) AS bim,
        COUNT(DISTINCT guid) AS elements,
        COUNT(DISTINCT CASE WHEN ${partialExpr} THEN guid END) AS partial_elements
      FROM report_matches ${whereSql} GROUP BY path_id`).all(...params);
    for (const r of rows) {
      leafAgg.set(r.path_id, {
        bim: r.bim,
        elements: r.elements,
        partialElements: r.partial_elements,
      });
    }

    const eWhere = [`set_id IN (${placeholders(ids.length)})`];
    const eParams = [...ids];
    if (buildingValue) { eWhere.push('building = ?'); eParams.push(buildingValue); }
    totalElements = manualSheet
      ? 0
      : d.prepare(`SELECT COUNT(*) AS n FROM elements WHERE ${eWhere.join(' AND ')}`).get(...eParams)?.n ?? 0;

    // «Элементы без статьи»: есть в наборе, но ни одна позиция/статья их не выбрала.
    // Считаем по elements (а не по matches), поэтому учитываются все выгруженные элементы.
    // На листе — только позиции этого листа; пустой лист не показывает «без статьи».
    if (!manualSheet && (!sheetId || typeIds.length)) {
      const uWhere = [`e.set_id IN (${placeholders(ids.length)})`];
      const uParams = [...ids];
      if (buildingValue) { uWhere.push('e.building = ?'); uParams.push(buildingValue); }
      uParams.push(id);
      let typeClause = '';
      if (sheetId) {
        typeClause = ` AND m.type_id IN (${placeholders(typeIds.length)})`;
        uParams.push(...typeIds);
      }
      unmatchedElements = d.prepare(`SELECT COUNT(*) AS n FROM elements e WHERE ${uWhere.join(' AND ')}
        AND NOT EXISTS (SELECT 1 FROM report_matches m WHERE m.report_id = ? AND m.set_id = e.set_id AND m.guid = e.guid${typeClause})`).get(...uParams)?.n ?? 0;

      // «Не хватает параметров классификации»: подмножество элементов без статьи,
      // у которых заполнено описание по классификатору, но пуст другой параметр.
      const gWhere = [`report_id = ?`, `set_id IN (${placeholders(ids.length)})`];
      const gParams = [id, ...ids];
      if (buildingValue) { gWhere.push('building = ?'); gParams.push(buildingValue); }
      if (sheetId) { gWhere.push('sheet = ?'); gParams.push(sheetId); }
      classificationGapElements = d.prepare(`SELECT COUNT(*) AS n FROM (
        SELECT DISTINCT set_id, guid FROM report_classification_gaps
        WHERE ${gWhere.join(' AND ')})`).get(...gParams)?.n ?? 0;
    }

    const bRows = d.prepare(`SELECT DISTINCT building FROM elements
      WHERE set_id IN (${placeholders(ids.length)}) AND building IS NOT NULL AND building <> '' ORDER BY building`).all(...ids);
    buildings = bRows.map((r) => r.building);
  }
  if (externalActive) {
    const extraBuildings = [
      ...Object.keys(externalDovnos.dovnos || {}),
      ...Object.keys(externalDovnos.tep || {}),
    ];
    for (const name of extraBuildings) {
      if (name && !buildings.includes(name)) buildings.push(name);
    }
  }

  // Довнос привязан к корпусу, в котором введён. В срезе одного корпуса — только его
  // значения и они редактируемы; на «Все корпусы» — сумма по корпусам, без редактирования.
  // Исключения: ТЭП и отчёт без корпусов — единая общая карта без корпуса (редактируемая).
  let scopeDovnos = {};
  let dovEditable = false;
  let dovScope = null;
  if (manualSheet) {
    if (externalActive) {
      if (buildingValue) {
        scopeDovnos = { ...(externalTepScopes[''] || {}), ...(externalTepScopes[buildingValue] || {}) };
      } else {
        scopeDovnos = sumScopedValues(externalTepScopes);
      }
      dovEditable = false;
      dovScope = null;
    } else {
      scopeDovnos = { ...(dovnosByScope[''] || {}) };
      dovEditable = true;
      dovScope = '';
    }
  } else if (externalActive) {
    if (buildingValue) {
      scopeDovnos = { ...(dovnosByScope[''] || {}), ...(dovnosByScope[buildingValue] || {}) };
    } else {
      scopeDovnos = sumScopedValues(dovnosByScope);
    }
    dovEditable = false;
    dovScope = null;
  } else if (buildingValue) {
    // Старые общие довносы (без корпуса) показываем как значение по умолчанию
    // в срезе корпуса; первое изменение в корпусе перенесёт их в этот корпус.
    scopeDovnos = {
      ...(dovnosByScope[''] || {}),
      ...(dovnosByScope[buildingValue] || {}),
    };
    dovEditable = true;
    dovScope = buildingValue;
  } else if (!buildings.length) {
    scopeDovnos = { ...(dovnosByScope[''] || {}) };
    dovEditable = true;
    dovScope = '';
  } else {
    for (const scopeMap of Object.values(dovnosByScope)) {
      for (const [pathId, value] of Object.entries(scopeMap || {})) {
        scopeDovnos[pathId] = round3((Number(scopeDovnos[pathId]) || 0) + (Number(value) || 0));
      }
    }
    dovEditable = false;
    dovScope = null;
  }

  // Build 4-level tree: group -> path[1] -> path[2] -> leaf(pathId)
  const roots = new Map();
  for (const leaf of leaves) {
    const agg = leafAgg.get(leaf.pathId);
    const baseBim = agg ? round3(agg.bim) : null;
    const leafDovnos = Number(scopeDovnos[leaf.pathId]) || 0;
    const leafBim = baseBim === null
      ? (leafDovnos ? round3(leafDovnos) : null)
      : round3(baseBim + leafDovnos);
    const leafElements = agg ? agg.elements : 0;
    const leafPartial = agg ? (agg.partialElements || 0) : 0;
    const [g, p1, p2, label] = leaf.path;
    const nodeKey0 = g || 'Без группы';
    let node0 = roots.get(nodeKey0);
    if (!node0) {
      node0 = { level: 0, label: nodeKey0, path: [nodeKey0], pathId: null, unit: null, typeIds: [], childrenMap: new Map(), children: [], bim: null, elements: 0 };
      roots.set(nodeKey0, node0);
    }
    let node1 = node0.childrenMap.get(p1 || '');
    if (!node1) {
      node1 = { level: 1, label: p1 || '—', path: [nodeKey0, p1 || '—'], pathId: null, unit: null, typeIds: [], childrenMap: new Map(), children: [], bim: null, elements: 0 };
      node0.childrenMap.set(p1 || '', node1);
    }
    let node2 = node1.childrenMap.get(p2 || '');
    if (!node2) {
      node2 = { level: 2, label: p2 || '—', path: [...node1.path, p2 || '—'], pathId: null, unit: null, typeIds: [], childrenMap: new Map(), children: [], bim: null, elements: 0 };
      node1.childrenMap.set(p2 || '', node2);
    }
    node2.children.push({
      level: 3,
      label: label || leaf.pathId,
      path: [...node2.path, label || leaf.pathId],
      pathId: leaf.pathId,
      unit: leaf.unit,
      ...(leaf.mixedUnit ? { mixedUnit: true } : {}),
      typeIds: leaf.typeIds,
      childrenMap: null,
      children: [],
      bim: leafBim,
      bimBase: baseBim,
      dovnos: leafDovnos,
      elements: leafElements,
      partialElements: leafPartial,
      fillStatus: fillStatusOf({ partial: leafPartial > 0, elements: leafElements }),
    });
  }

  // Materialize childrenMap -> children. NB: node2 has an empty childrenMap while its leaves live
  // in node.children (pushed directly), so only replace when the map actually has entries.
  function materialize(node) {
    if (node.childrenMap && node.childrenMap.size) {
      node.children = [...node.childrenMap.values()];
    }
    for (const child of node.children) materialize(child);
    return node;
  }
  for (const node0 of roots.values()) materialize(node0);

  // Prune / recompute internal sums (elements = sum of leaves; one element -> one key)
  function finalize(node) {
    const kept = [];
    let bimSum = 0;
    let hasBim = false;
    let baseSum = 0;
    let hasBase = false;
    let dovnosSum = 0;
    let elements = 0;
    let partialElements = 0;
    for (const child of node.children) {
      let c;
      if (child.level === 3) {
        // empty leaf: no matches for this hierarchy key
        if (!includeEmpty && !(child.elements > 0) && (child.bim === null || child.bim === undefined)) continue;
        c = child;
      } else {
        c = finalize(child);
      }
      if (!c) continue;
      kept.push(c);
      elements += c.elements || 0;
      partialElements += Number(c.partialElements) || 0;
      dovnosSum += Number(c.dovnos) || 0;
      if (c.bim !== null && c.bim !== undefined) { bimSum += c.bim; hasBim = true; }
      if (c.bimBase !== null && c.bimBase !== undefined) { baseSum += c.bimBase; hasBase = true; }
    }
    node.children = kept;
    node.elements = elements;
    node.partialElements = partialElements;
    node.fillStatus = fillStatusOf({ partial: partialElements > 0, elements });
    node.bim = hasBim ? round3(bimSum) : null;
    node.bimBase = hasBase ? round3(baseSum) : null;
    node.dovnos = round3(dovnosSum);
    if (!includeEmpty && kept.length === 0) return null;
    return node;
  }

  const keptRoots = [];
  for (const node0 of roots.values()) {
    const done = finalize(node0);
    if (done) keptRoots.push(done);
  }

  // Остаток вне статей: синтетические строки в конце матрицы (не позиции справочника).
  // «Не хватает параметров классификации» — подмножество: его элементы описаны в
  // отдельной строке и в «Элементах без статьи» уже не учитываются.
  const unmatchedResidual = Math.max(0, unmatchedElements - classificationGapElements);
  if (classificationGapElements > 0) {
    keptRoots.push({
      level: 3,
      label: CLASSIFICATION_GAP_LABEL,
      path: [CLASSIFICATION_GAP_LABEL],
      pathId: CLASSIFICATION_GAP_PATH_ID,
      unit: null,
      typeIds: [],
      childrenMap: null,
      children: [],
      bim: null,
      bimBase: null,
      dovnos: 0,
      elements: classificationGapElements,
      partialElements: 0,
      fillStatus: null,
      synthetic: true,
      hint: CLASSIFICATION_GAP_HINT,
    });
  }
  if (unmatchedResidual > 0) {
    keptRoots.push({
      level: 3,
      label: UNMATCHED_LABEL,
      path: [UNMATCHED_LABEL],
      pathId: UNMATCHED_PATH_ID,
      unit: null,
      typeIds: [],
      childrenMap: null,
      children: [],
      bim: null,
      bimBase: null,
      dovnos: 0,
      elements: unmatchedResidual,
      partialElements: 0,
      fillStatus: null,
      synthetic: true,
      hint: UNMATCHED_HINT,
    });
  }

  // Assign stable ids + serialize
  let seq = 0;
  function serialize(node) {
    const out = {
      id: `node-${seq++}`,
      level: node.level,
      label: node.label,
      path: node.path,
      pathId: node.pathId,
      unit: node.unit,
      bim: node.bim,
      bimBase: node.bimBase ?? null,
      dovnos: Number(node.dovnos) || 0,
      elements: node.elements,
      partialElements: Number(node.partialElements) || 0,
      fillStatus: node.fillStatus ?? null,
      typeIds: node.typeIds,
      children: [],
    };
    if (node.mixedUnit) out.mixedUnit = true;
    if (node.synthetic) out.synthetic = true;
    if (node.hint) out.hint = node.hint;
    for (const child of node.children) out.children.push(serialize(child));
    return out;
  }
  const rows = keptRoots.map(serialize);

  // flat traversal
  const flat = [];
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
      ...(node.mixedUnit ? { mixedUnit: true } : {}),
      ...(node.synthetic ? { synthetic: true } : {}),
      ...(node.hint ? { hint: node.hint } : {}),
    });
    for (const child of node.children) walk(child);
  };
  for (const node of rows) walk(node);

  const leafRows = flat.filter((r) => r.level === 3);
  let volume = 0;
  let area = 0;
  for (const row of leafRows) {
    if (row.bim === null) continue;
    if (row.unit === 'м3') volume += row.bim;
    if (row.unit === 'м2') area += row.bim;
  }
  const units = [];
  for (const leaf of leaves) {
    if (leaf.unit && !units.includes(leaf.unit)) units.push(leaf.unit);
  }

  const elapsedMs = Date.now() - started;
  log.info('общий отчёт собран', {
    reportId: id, sets: ids.length, leaves: leaves.length, rows: rows.length, flat: flat.length,
    elements: totalElements, leavesWithData: leafRows.filter((r) => r.elements > 0 && !r.synthetic).length,
    unmatchedElements, classificationGapElements,
    volume: round3(volume), area: round3(area), elapsedMs,
  });

  return {
    sheet: sheetId,
    kpi: {
      elements: totalElements,
      typesWithData: leafRows.filter((r) => r.elements > 0 && !r.synthetic).length,
      volume: round3(volume),
      area: round3(area),
    },
    units,
    buildings,
    scope: buildingValue,
    dovnosSource: externalActive ? 'external' : 'service',
    dovnosEditable: dovEditable,
    dovnosScope: dovScope,
    ...(externalActive
      ? {
          externalDovnos: {
            calculationId: externalDovnos.calculationId || '',
            version: externalDovnos.version ?? null,
            project: externalDovnos.project || '',
            date: externalDovnos.date || '',
          },
        }
      : {}),
    meta: {
      sheet: sheetId,
      positions: leaves.length,
      levels: 4,
      unmatchedElements,
      classificationGapElements,
      generatedAt: new Date().toISOString(),
      elapsedMs,
      includeEmpty: Boolean(includeEmpty),
    },
    rows,
    flat,
    activeSets: activeSetsPayload(sets),
  };
}

// ---------------------------------------------------------------------------
// Element reports
// ---------------------------------------------------------------------------
function resolveTypes(reportId, { typeId, typeIds, pathId, articleKey }, sheet = null) {
  let all = sheet ? typesForSheet(reportId, sheet) : getTypes(reportId);
  const tokens = typeIds && typeIds.length ? typeIds : (typeId ? [typeId] : []);
  if (tokens.length) {
    return all.filter((t) => tokens.includes(t.id) || tokens.includes(t.key) || tokens.includes(t.pathId) || tokens.includes(t.articleKey));
  }
  if (pathId) return all.filter((t) => t.pathId === pathId || t.key === pathId || t.articleKey === pathId);
  if (articleKey) return all.filter((t) => t.articleKey === articleKey || t.key === articleKey);
  return all;
}

function buildMatchFilter(reportId, { setIds, types, pathId, articleKey, building }) {
  const sets = getActiveSets(reportId, setIds);
  const ids = setIdsOf(sets);
  if (!ids.length) return null;
  const where = [`m.report_id = ?`, `m.set_id IN (${placeholders(ids.length)})`];
  const params = [Number(reportId), ...ids];

  const typeIdList = types.map((t) => t.id);
  if (typeIdList.length) {
    where.push(`m.type_id IN (${placeholders(typeIdList.length)})`);
    params.push(...typeIdList);
  }
  if (building) { where.push('e.building = ?'); params.push(String(building).trim()); }
  return { sets, where, params };
}

function matchWhereSql(where) {
  return where.length ? `WHERE ${where.join(' AND ')}` : '';
}

// ---------------------------------------------------------------------------
// Column filters for /api/report/elements (task-9)
// ---------------------------------------------------------------------------
const FILTER_TEXT_FIELDS = [
  ['name', 'e.name'],
  ['category', 'e.category'],
  ['building', 'e.building'],
  ['floor', 'e.floor'],
  ['type', 'e.type'],
];

function escapeLike(value) {
  return String(value).replace(/[\\%_]/g, (m) => '\\' + m);
}

function likeContains(value) {
  return '%' + escapeLike(value) + '%';
}

function filterNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(String(value).replace(',', '.').trim());
  return Number.isFinite(n) ? n : null;
}

/**
 * Parse filters query param (JSON string or object) into normalized object + SQL conditions.
 * fields{} keys are restricted to the selected type columns (whitelist), unknown keys are ignored.
 * Throws 400 bad_filters on invalid JSON / wrong shape.
 */
export function parseColumnFilters(raw, columnKeys, { skipMeasure = false, allowStatus = true } = {}) {
  if (raw === undefined || raw === null || raw === '') return { normalized: {}, where: [], params: [], status: null };
  let obj = raw;
  if (typeof raw === 'string') {
    const text = raw.trim();
    if (!text) return { normalized: {}, where: [], params: [], status: null };
    try {
      obj = JSON.parse(text);
    } catch (e) {
      throw new ApiError(400, 'bad_filters', 'filters: невалидный JSON — ' + e.message);
    }
  }
  if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) {
    throw new ApiError(400, 'bad_filters', 'filters должен быть JSON-объектом');
  }

  const normalized = {};
  const where = [];
  const params = [];
  let status = null;

  for (const [key, column] of FILTER_TEXT_FIELDS) {
    const v = obj[key];
    if (v === null || v === undefined) continue;
    const s = String(v).trim();
    if (!s) continue;
    where.push('COALESCE(CAST(' + column + " AS TEXT), '') LIKE ? ESCAPE '\\'");
    params.push(likeContains(s));
    normalized[key] = s;
  }

  if (obj.modelVersionId !== null && obj.modelVersionId !== undefined && String(obj.modelVersionId).trim() !== '') {
    const s = String(obj.modelVersionId).trim();
    where.push('e.model_version_id = ?');
    params.push(s);
    normalized.modelVersionId = s;
  }

  if (obj.elNum !== null && obj.elNum !== undefined && String(obj.elNum).trim() !== '') {
    const s = String(obj.elNum).trim();
    const n = Number(s);
    if (Number.isFinite(n)) {
      where.push('e.el_num = ?');
      params.push(n);
    } else {
      where.push("CAST(e.el_num AS TEXT) LIKE ? ESCAPE '\\'");
      params.push(likeContains(s));
    }
    normalized.elNum = s;
  }

  if (obj.revitId !== null && obj.revitId !== undefined && String(obj.revitId).trim() !== '') {
    const s = String(obj.revitId).trim();
    if (/^\d+$/.test(s)) {
      where.push('CAST(e.revit_id AS INTEGER) = ?');
      params.push(Number(s));
    } else {
      where.push("COALESCE(e.revit_id, '') LIKE ? ESCAPE '\\'");
      params.push(likeContains(s));
    }
    normalized.revitId = s;
  }

  const bimMin = skipMeasure ? null : filterNumber(obj.bimMin);
  if (bimMin !== null) {
    where.push('m.measure >= ?');
    params.push(bimMin);
    normalized.bimMin = bimMin;
  }
  const bimMax = skipMeasure ? null : filterNumber(obj.bimMax);
  if (bimMax !== null) {
    where.push('m.measure <= ?');
    params.push(bimMax);
    normalized.bimMax = bimMax;
  }

  if (obj.fields !== null && obj.fields !== undefined) {
    if (typeof obj.fields !== 'object' || Array.isArray(obj.fields)) {
      throw new ApiError(400, 'bad_filters', 'filters.fields должен быть объектом {fieldKey: value}');
    }
    const fieldsOut = {};
    for (const [key, value] of Object.entries(obj.fields)) {
      if (!columnKeys.has(key)) continue; // whitelist only: keys from columnsForTypes(types)
      if (value === null || value === undefined) continue;
      const s = String(value);
      if (!s.trim()) continue;
      const jsonPath = '$.' + JSON.stringify(key);
      where.push("CAST(json_extract(e.data_json, ?) AS TEXT) LIKE ? ESCAPE '\\'");
      params.push(jsonPath, likeContains(s));
      fieldsOut[key] = s;
    }
    if (Object.keys(fieldsOut).length) normalized.fields = fieldsOut;
  }

  if (obj.fieldRanges !== null && obj.fieldRanges !== undefined) {
    if (typeof obj.fieldRanges !== 'object' || Array.isArray(obj.fieldRanges)) {
      throw new ApiError(400, 'bad_filters', 'filters.fieldRanges должен быть объектом {fieldKey: {min, max}}');
    }
    const rangesOut = {};
    for (const [key, rawRange] of Object.entries(obj.fieldRanges)) {
      if (!columnKeys.has(key)) continue; // whitelist only, как у fields
      if (!rawRange || typeof rawRange !== 'object' || Array.isArray(rawRange)) continue;
      const min = filterNumber(rawRange.min);
      const max = filterNumber(rawRange.max);
      if (min === null && max === null) continue;
      const jsonPath = '$.' + JSON.stringify(key);
      const outRange = {};
      if (min !== null) {
        where.push("CAST(json_extract(e.data_json, ?) AS REAL) >= ?");
        params.push(jsonPath, min);
        outRange.min = min;
      }
      if (max !== null) {
        where.push("CAST(json_extract(e.data_json, ?) AS REAL) <= ?");
        params.push(jsonPath, max);
        outRange.max = max;
      }
      rangesOut[key] = outRange;
    }
    if (Object.keys(rangesOut).length) normalized.fieldRanges = rangesOut;
  }

  if (allowStatus && obj.status !== null && obj.status !== undefined) {
    const s = String(obj.status).trim().toLowerCase();
    if (s) {
      if (!FILL_STATUS_VALUES.has(s)) {
        throw new ApiError(400, 'bad_filters', 'filters.status должен быть filled или partial');
      }
      status = s;
      normalized.status = s;
    }
  }

  return { normalized, where, params, status };
}

// ---------------------------------------------------------------------------
// Sorting for /api/report/elements (task-11)
// ---------------------------------------------------------------------------
const ELEMENT_SORT_COLUMNS = {
  elNum: { expr: 'e.el_num', type: 'num' },
  revitId: { expr: 'e.revit_id', type: 'num' },
  name: { expr: 'e.name', type: 'text' },
  model: { expr: 'e.model_version_id', type: 'text' },
  category: { expr: 'e.category', type: 'text' },
  building: { expr: 'e.building', type: 'text' },
  floor: { expr: 'e.floor', type: 'text' },
  measure: { expr: 'm.measure', type: 'num' },
};

function parseElementSort({ sort, dir, sortType, columnKeys, columns, unmatched = false, statusSpec = null }) {
  const rawSort = sort === null || sort === undefined ? '' : String(sort).trim();
  const rawDir = dir === null || dir === undefined ? '' : String(dir).trim().toLowerCase();
  const rawType = sortType === null || sortType === undefined ? '' : String(sortType).trim().toLowerCase();
  if (!rawSort) return { sql: '', params: [], echo: { sort: null, dir: null, sortType: null } };
  if (rawDir && !['asc', 'desc'].includes(rawDir)) {
    throw new ApiError(400, 'bad_dir', 'dir должен быть asc или desc');
  }
  if (rawType && !['num', 'text'].includes(rawType)) {
    throw new ApiError(400, 'bad_sort_type', 'sortType должен быть num или text');
  }
  const direction = rawDir === 'desc' ? 'DESC' : 'ASC';
  let expr;
  let effectiveType;
  let orderParam = null;
  let orderParams = [];

  if (rawSort === 'status') {
    if (!statusSpec) {
      throw new ApiError(400, 'bad_sort', 'Сортировка по статусу доступна только для элементов статьи');
    }
    effectiveType = 'num';
    expr = `CASE WHEN ${statusSpec.sql} THEN 1 ELSE 0 END`;
    orderParams = statusSpec.params;
  } else if (rawSort.startsWith('field:')) {
    const key = rawSort.slice('field:'.length);
    if (!key || !columnKeys.has(key)) {
      throw new ApiError(400, 'bad_sort', 'Неизвестное поле для сортировки: field:' + key);
    }
    const column = columns.find((c) => c.key === key) || null;
    effectiveType = rawType || (column && column.unit ? 'num' : 'text');
    orderParam = '$.' + JSON.stringify(key);
    expr = effectiveType === 'num'
      ? 'CAST(json_extract(e.data_json, ?) AS REAL)'
      : 'json_extract(e.data_json, ?) COLLATE NOCASE';
  } else {
    const def = ELEMENT_SORT_COLUMNS[rawSort];
    if (!def) {
      throw new ApiError(400, 'bad_sort', 'Неизвестная сортировка «' + rawSort + '»; допустимо: elNum|revitId|name|model|category|building|floor|measure|status|field:<key>');
    }
    effectiveType = rawType || def.type;
    if (rawSort === 'measure' && unmatched) expr = 'NULL'; // у элемента без статьи меры нет
    else if (rawSort === 'revitId') expr = effectiveType === 'num'
      ? "CASE WHEN e.revit_id IS NULL OR TRIM(e.revit_id) = '' THEN NULL ELSE CAST(e.revit_id AS INTEGER) END"
      : 'e.revit_id COLLATE NOCASE';
    else if (rawSort === 'floor' && effectiveType === 'num') expr = 'CAST(e.floor AS REAL)';
    else if (def.type === 'text') expr = def.expr + ' COLLATE NOCASE';
    else expr = def.expr;
  }

  // У «Элементов без статьи» нет строки в element_matches — вторичный ключ m.type_id недоступен.
  const secondary = unmatched ? 'e.el_num ASC' : 'e.el_num ASC, m.type_id ASC';
  return {
    sql: ' ORDER BY ' + expr + ' ' + direction + ', ' + secondary,
    params: orderParams.length ? orderParams : (orderParam ? [orderParam] : []),
    echo: { sort: rawSort, dir: rawDir || 'asc', sortType: effectiveType },
  };
}

/** Режим списка элементов без типа: «без статьи» / «не хватает параметров классификации». */
function elementListMode({ pathId, unmatched }) {
  if (unmatched || pathId === UNMATCHED_PATH_ID) return ELEMENT_LIST_MODE.unmatched;
  if (pathId === CLASSIFICATION_GAP_PATH_ID) return ELEMENT_LIST_MODE.classificationGap;
  return null;
}

/**
 * SQL-условие по таблице срезов классификации: `classificationGap` — только элементы
 * со срезом, `unmatched` — только без среза. Лист ограничивает срезы своими позициями.
 */
function classificationGapClause({ mode, sheetId = null }) {
  const sheetClause = sheetId ? ' AND g.sheet = ?' : '';
  const exists = `EXISTS (SELECT 1 FROM report_classification_gaps g
    WHERE g.report_id = ? AND g.set_id = e.set_id AND g.guid = e.guid${sheetClause})`;
  return {
    sql: mode === ELEMENT_LIST_MODE.classificationGap ? exists : `NOT ${exists}`,
    params: sheetId ? [sheetId] : [],
  };
}

/** Текст колонки «Не хватает» для страницы элементов: объединяем параметры по элементу. */
function classificationGapTextsFor(d, reportId, sheetId, rows) {
  const pageSetIds = [...new Set(rows.map((r) => r.set_id))];
  const pageGuids = [...new Set(rows.map((r) => r.guid))];
  const texts = new Map();
  if (!pageSetIds.length || !pageGuids.length) return texts;
  const where = [
    'report_id = ?',
    `set_id IN (${placeholders(pageSetIds.length)})`,
    `guid IN (${placeholders(pageGuids.length)})`,
  ];
  const params = [reportId, ...pageSetIds, ...pageGuids];
  if (sheetId) { where.push('sheet = ?'); params.push(sheetId); }
  const fieldsByElement = new Map();
  const gapRows = d.prepare(`SELECT set_id, guid, missing_json FROM report_classification_gaps
    WHERE ${where.join(' AND ')}`).all(...params);
  for (const row of gapRows) {
    const key = `${row.set_id}|${row.guid}`;
    let fields = fieldsByElement.get(key);
    if (!fields) { fields = new Set(); fieldsByElement.set(key, fields); }
    let parsed = [];
    try { parsed = JSON.parse(row.missing_json || '[]'); } catch { parsed = []; }
    for (const field of parsed) fields.add(field);
  }
  for (const [key, fields] of fieldsByElement) texts.set(key, classificationGapText([...fields]));
  return texts;
}

function sheetTypes(reportId, sheet) {
  if (!sheet) return null;
  return typesForSheet(reportId, sheet);
}

/**
 * Поля формул позиций по типам: для колонки «Не заполнено» нужно знать,
 * какие параметры формулы пусты у частичного элемента. Тип ссылается на позицию
 * через positionId; запасной вариант — совпадение кода позиции с pathId/key типа.
 */
function formulaFieldsByType(reportId, types) {
  const positions = getPositions(reportId);
  const byId = new Map(positions.map((position) => [position.id, position]));
  const byCode = new Map();
  for (const position of positions) {
    if (position.code && !byCode.has(String(position.code))) byCode.set(String(position.code), position);
  }
  const result = new Map();
  for (const type of types || []) {
    const position = (type.positionId && byId.get(type.positionId))
      || byCode.get(String(type.pathId || type.key || type.articleKey || ''))
      || null;
    let fields = [];
    if (position) {
      try { fields = formulaFields(position.formula); } catch { fields = []; }
    }
    result.set(type.id, fields);
  }
  return result;
}

export function getElementsReport({
  reportId, setIds, typeId, typeIds, pathId, articleKey, building,
  limit = 500, offset = 0, search = '', filters = null,
  sort = null, dir = null, sortType = null, unmatched = false, sheet = null,
} = {}) {
  const rid = Number(reportId);
  const sheetId = sheet ? String(sheet).trim() : null;
  const mode = elementListMode({ pathId, unmatched });
  // Списки без типа («без статьи» и «не хватает параметров классификации»): меры нет,
  // полей типа/колонок нет; у среза классификации — одна виртуальная колонка «Не хватает».
  const withoutType = Boolean(mode);
  const onlyClassificationGap = mode === ELEMENT_LIST_MODE.classificationGap;
  const allowedTypes = sheetTypes(rid, sheetId);
  const allowedTypeIds = (allowedTypes || []).map((type) => type.id);
  const types = withoutType ? [] : resolveTypes(rid, { typeId, typeIds, pathId, articleKey }, sheetId);
  const meta = loadSeedMeta();
  const columns = onlyClassificationGap
    ? [{
        key: CLASSIFICATION_GAP_COLUMN_KEY,
        label: CLASSIFICATION_GAP_COLUMN_LABEL,
        unit: null,
        readonly: true,
      }]
    : withoutType ? [] : columnsForTypes(types, meta);
  const columnKeys = new Set(columns.filter((column) => !column.readonly).map((column) => column.key));
  // Статус заполнения: элемент без рассчитанного объёма (мера 0/пусто) или без
  // обязательного параметра («Номер корпуса») — «Частично заполнен».
  // У строк без статьи и среза классификации статуса нет.
  const statusSpec = withoutType ? null : partialElementSql();
  const columnFilter = parseColumnFilters(filters, columnKeys, {
    skipMeasure: withoutType,
    allowStatus: !withoutType,
  });
  const sortSpec = parseElementSort({
    sort, dir, sortType, columnKeys, columns, unmatched: withoutType, statusSpec,
  });
  const sets = getActiveSets(rid, setIds);
  const ids = setIdsOf(sets);
  const lim = Math.min(Math.max(Number(limit) || 500, 1), 5000);
  const off = Math.max(Number(offset) || 0, 0);
  const empty = () => ({
    total: 0,
    totalAll: 0,
    limit: lim,
    offset: off,
    columns,
    items: [],
    activeSets: [],
    filters: columnFilter.normalized,
    sort: sortSpec.echo.sort,
    dir: sortSpec.echo.dir,
    sortType: sortSpec.echo.sortType,
    sheet: sheetId,
  });
  if (!ids.length) return empty();
  if (sheetId && (!allowedTypes || !allowedTypes.length)) return empty();
  if (!withoutType && sheetId && !types.length) return empty();

  const d = db.getDb();
  const buildingValue = building ? String(building).trim() : null;
  const baseWhere = [];
  const baseParams = [];
  if (withoutType) {
    baseWhere.push(`e.set_id IN (${placeholders(ids.length)})`);
    baseParams.push(...ids);
    if (buildingValue) { baseWhere.push('e.building = ?'); baseParams.push(buildingValue); }
    if (onlyClassificationGap) {
      const clause = classificationGapClause({ mode, sheetId });
      baseWhere.push(clause.sql);
      baseParams.push(rid, ...clause.params);
    } else {
      let typeClause = '';
      if (sheetId) {
        typeClause = ` AND m2.type_id IN (${placeholders(allowedTypeIds.length)})`;
      }
      baseWhere.push(`NOT EXISTS (SELECT 1 FROM report_matches m2 WHERE m2.report_id = ? AND m2.set_id = e.set_id AND m2.guid = e.guid${typeClause})`);
      baseParams.push(rid);
      if (sheetId) baseParams.push(...allowedTypeIds);
      // Элементы, у которых на этом листе не хватает параметров классификации,
      // показываются отдельной строкой и в «Элементы без статьи» не дублируются.
      const clause = classificationGapClause({ mode: ELEMENT_LIST_MODE.unmatched, sheetId });
      baseWhere.push(clause.sql);
      baseParams.push(rid, ...clause.params);
    }
  } else {
    if (!types.length) return empty();
    const filter = buildMatchFilter(rid, { setIds, types, pathId, articleKey, building });
    if (!filter) return empty();
    baseWhere.push(...filter.where);
    baseParams.push(...filter.params);
  }

  const searchText = String(search || '').trim();
  if (searchText) {
    const like = likeContains(searchText);
    const numSearch = Number(searchText);
    if (Number.isFinite(numSearch)) {
      baseWhere.push("(e.name LIKE ? ESCAPE '\\' OR e.type LIKE ? ESCAPE '\\' OR e.el_num = ?)");
      baseParams.push(like, like, numSearch);
    } else {
      baseWhere.push("(e.name LIKE ? ESCAPE '\\' OR e.type LIKE ? ESCAPE '\\')");
      baseParams.push(like, like);
    }
  }

  const where = [...baseWhere, ...columnFilter.where];
  const params = [...baseParams, ...columnFilter.params];
  if (columnFilter.status) {
    where.push(`CASE WHEN ${statusSpec.sql} THEN 1 ELSE 0 END = ?`);
    params.push(columnFilter.status === 'partial' ? 1 : 0);
  }
  const fromBase = withoutType
    ? 'FROM elements e '
    : 'FROM report_matches m JOIN elements e ON e.set_id = m.set_id AND e.guid = m.guid ';
  const fromSql = fromBase + matchWhereSql(where);
  const fromSqlAll = fromBase + matchWhereSql(baseWhere);

  const total = d.prepare('SELECT COUNT(*) AS n ' + fromSql).get(...params)?.n ?? 0;
  const totalAll = columnFilter.where.length || columnFilter.status
    ? (d.prepare('SELECT COUNT(*) AS n ' + fromSqlAll).get(...baseParams)?.n ?? 0)
    : total;
  const orderSql = sortSpec.sql || (withoutType ? ' ORDER BY e.el_num' : ' ORDER BY e.el_num, m.type_id');
  const typeFormulaFields = statusSpec ? formulaFieldsByType(rid, types) : null;
  const statusSelect = statusSpec
    ? `, CASE WHEN ${statusSpec.sql} THEN 'partial' ELSE 'filled' END AS fill_status `
    : ', NULL AS fill_status ';
  const selectSql = withoutType
    ? 'SELECT e.set_id, e.guid, e.revit_id, e.el_num, e.name, e.type, e.category, e.model_version_id, ' +
      'e.building, e.floor, e.data_json, NULL AS type_id, NULL AS path_id, NULL AS measure, NULL AS unit'
    : 'SELECT e.set_id, e.guid, e.revit_id, e.el_num, e.name, e.type, e.category, e.model_version_id, ' +
      'e.building, e.floor, e.data_json, m.type_id, m.path_id, m.measure, m.unit, m.building AS match_building';
  const rows = d.prepare(selectSql + statusSelect + fromSql + orderSql + ' LIMIT ? OFFSET ?')
    .all(...params, ...sortSpec.params, lim, off);

  const gapTexts = onlyClassificationGap && rows.length
    ? classificationGapTextsFor(d, rid, sheetId, rows)
    : null;

  const items = rows.map((r) => {
    let data = {};
    try { data = r.data_json ? JSON.parse(r.data_json) : {}; } catch { data = {}; }
    const fields = {};
    for (const [k, v] of Object.entries(data)) if (columnKeys.has(k)) fields[k] = v;
    if (onlyClassificationGap) {
      const text = gapTexts?.get(`${r.set_id}|${r.guid}`);
      fields[CLASSIFICATION_GAP_COLUMN_KEY] = text || '';
    }
    const missingFields = statusSpec && r.fill_status === 'partial'
      ? missingFillFields({
          building: withoutType ? r.building : r.match_building,
          measure: r.measure,
          data: {
            ...data,
            Guid: r.guid,
            ElNum: r.el_num,
            Name: r.name,
            Category: r.category,
            Type: r.type,
          },
          formulaFields: typeFormulaFields?.get(r.type_id) || [],
        })
      : [];
    return {
      setId: r.set_id,
      guid: r.guid,
      elNum: r.el_num,
      revitId: r.revit_id ?? null,
      name: r.name,
      type: r.type,
      category: r.category,
      modelVersionId: r.model_version_id,
      building: r.building,
      floor: r.floor,
      typeId: r.type_id ?? null,
      pathId: r.path_id ?? null,
      measure: round3(r.measure),
      unit: r.unit ?? null,
      fillStatus: r.fill_status ?? null,
      missingFields,
      fields,
    };
  });

  return {
    total,
    totalAll,
    limit: lim,
    offset: off,
    columns,
    items,
    activeSets: activeSetsPayload(sets),
    filters: columnFilter.normalized,
    sort: sortSpec.echo.sort,
    dir: sortSpec.echo.dir,
    sortType: sortSpec.echo.sortType,
    sheet: sheetId,
  };
}

export function getElementIds({
  reportId, setIds, typeId, typeIds, pathId, articleKey, building,
  limit = 5000, offset = 0, unmatched = false, sheet = null, volumeOnly = false,
} = {}) {
  const rid = Number(reportId);
  const sheetId = sheet ? String(sheet).trim() : null;
  const mode = elementListMode({ pathId, unmatched });
  const lim = Math.min(Math.max(Number(limit) || 5000, 1), 50000);
  const off = Math.max(Number(offset) || 0, 0);
  const d = db.getDb();
  const allowedTypes = sheetTypes(rid, sheetId);
  const allowedTypeIds = (allowedTypes || []).map((type) => type.id);
  if (sheetId && (!allowedTypes || !allowedTypes.length)) {
    return { items: [], total: 0, limit: lim, offset: off, sheet: sheetId };
  }

  if (mode) {
    const sets = getActiveSets(rid, setIds);
    const ids = setIdsOf(sets);
    if (!ids.length) return { items: [], total: 0, limit: lim, offset: off, sheet: sheetId };
    const where = [`e.set_id IN (${placeholders(ids.length)})`];
    const params = [...ids];
    const buildingValue = building ? String(building).trim() : null;
    if (buildingValue) { where.push('e.building = ?'); params.push(buildingValue); }
    if (mode === ELEMENT_LIST_MODE.classificationGap) {
      const clause = classificationGapClause({ mode, sheetId });
      where.push(clause.sql);
      params.push(rid, ...clause.params);
    } else {
      let typeClause = '';
      if (sheetId) {
        typeClause = ` AND m2.type_id IN (${placeholders(allowedTypeIds.length)})`;
      }
      where.push(`NOT EXISTS (SELECT 1 FROM report_matches m2 WHERE m2.report_id = ? AND m2.set_id = e.set_id AND m2.guid = e.guid${typeClause})`);
      params.push(rid);
      if (sheetId) params.push(...allowedTypeIds);
      const clause = classificationGapClause({ mode, sheetId });
      where.push(clause.sql);
      params.push(rid, ...clause.params);
    }
    const whereSql = matchWhereSql(where);
    const total = d.prepare(`SELECT COUNT(*) AS n FROM elements e ${whereSql}`).get(...params)?.n ?? 0;
    const rows = d.prepare(`SELECT e.set_id, e.el_num, e.model_version_id FROM elements e
      ${whereSql} ORDER BY e.el_num, e.set_id LIMIT ? OFFSET ?`).all(...params, lim, off);
    return {
      items: rows.map((r) => ({ elNum: r.el_num, modelVersionId: r.model_version_id, setId: r.set_id })),
      total,
      limit: lim,
      offset: off,
      sheet: sheetId,
    };
  }

  const types = resolveTypes(rid, { typeId, typeIds, pathId, articleKey }, sheetId);
  if (!types.length) return { items: [], total: 0, limit: lim, offset: off, sheet: sheetId };
  const filter = buildMatchFilter(rid, { setIds, types, pathId, articleKey, building });
  if (!filter) return { items: [], total: 0, limit: lim, offset: off, sheet: sheetId };
  // volumeOnly — только элементы, входящие в объём (BIM): та же строка совпадения,
  // что не считается частичной в /report/general (мера > 0 и заполнен корпус).
  // Синтетические режимы (без статьи / срез классификации) сюда не доходят — их
  // элементы не входят в объём, и volumeOnly для них игнорируется.
  if (volumeOnly) {
    const partial = partialElementSql();
    filter.where.push(`NOT ${partial.sql}`);
    filter.params.push(...partial.params);
  }

  const fromSql = `FROM report_matches m JOIN elements e ON e.set_id = m.set_id AND e.guid = m.guid ${matchWhereSql(filter.where)}`;
  const total = d.prepare(`SELECT COUNT(*) AS n FROM (SELECT DISTINCT e.set_id, e.el_num ${fromSql})`).get(...filter.params)?.n ?? 0;
  const rows = d.prepare(`SELECT DISTINCT e.set_id, e.el_num, e.model_version_id
    ${fromSql} ORDER BY e.el_num, e.set_id LIMIT ? OFFSET ?`).all(...filter.params, lim, off);
  return {
    items: rows.map((r) => ({ elNum: r.el_num, modelVersionId: r.model_version_id, setId: r.set_id })),
    total,
    limit: lim,
    offset: off,
    sheet: sheetId,
  };
}

/**
 * Все элементы активных наборов отчёта в выбранном корпусе — для фильтра видимости 3D.
 * В отличие от getElementIds не зависит от позиций и листа: возвращает сырой состав
 * элементов набора, сгруппированный по версии модели (ElNum — нумерация Tangl getTable).
 */
export function getBuildingElementIds({ reportId, setIds, building } = {}) {
  const rid = Number(reportId);
  const buildingValue = building ? String(building).trim() : null;
  const d = db.getDb();
  const sets = getActiveSets(rid, setIds);
  const ids = setIdsOf(sets);
  if (!ids.length || !buildingValue) {
    return {
      building: buildingValue,
      items: [],
      total: 0,
      activeSets: activeSetsPayload(sets),
    };
  }
  const rows = d.prepare(`
    SELECT DISTINCT model_version_id, el_num
    FROM elements
    WHERE set_id IN (${placeholders(ids.length)})
      AND building = ?
    ORDER BY model_version_id, el_num
  `).all(...ids, buildingValue);
  const byVersion = new Map();
  let total = 0;
  for (const row of rows) {
    const versionId = String(row.model_version_id || '');
    if (!versionId) continue;
    let group = byVersion.get(versionId);
    if (!group) {
      group = { modelVersionId: versionId, elNums: [] };
      byVersion.set(versionId, group);
    }
    group.elNums.push(row.el_num);
    total += 1;
  }
  return {
    building: buildingValue,
    items: [...byVersion.values()],
    total,
    activeSets: activeSetsPayload(sets),
  };
}

/**
 * Индекс статей «клик в 3D → строка матрицы»: один запрос вместо ~59 запросов
 * /report/elements/ids. items — плоский список элементов с pathId строки матрицы:
 *   1) matched: совпадения report_matches, сгруппированные по path_id
 *      (DISTINCT set_id, el_num, model_version_id, path_id; один элемент может
 *      встретиться в нескольких строках при нескольких совпадениях);
 *   2) classificationGap: элементы со срезом классификации по листу
 *      (pathId = CLASSIFICATION_GAP_PATH_ID);
 *   3) unmatched: остаток «Элементы без статьи» — нет совпадений (с типами листа)
 *      и нет среза листа (pathId = UNMATCHED_PATH_ID).
 * Сначала matched (ORDER BY el_num, set_id), затем срез, затем остаток.
 * Лист: типы листа (sheetTypes); если лист задан и типов нет — индекс пуст.
 * building фильтруется по e.building (как getElementIds/buildMatchFilter).
 * dataVersion/cached в meta добавляет HTTP-слой (routes.mjs) через withReportCache.
 */
export function getSelectionIndex({ reportId, setIds, building, sheet } = {}) {
  const started = Date.now();
  const rid = Number(reportId);
  const sheetId = sheet ? String(sheet).trim() : null;
  const buildingValue = building ? String(building).trim() : null;

  const buildResult = (matchedItems, gapItems, unmatchedItems, setsCount) => {
    const items = [...matchedItems, ...gapItems, ...unmatchedItems];
    const elapsedMs = Date.now() - started;
    const meta = {
      generatedAt: new Date().toISOString(),
      elapsedMs,
      matched: matchedItems.length,
      unmatched: unmatchedItems.length,
      classificationGap: gapItems.length,
    };
    log.info('индекс статей собран', {
      reportId: rid,
      sheet: sheetId,
      building: buildingValue,
      sets: setsCount,
      items: items.length,
      matched: meta.matched,
      unmatched: meta.unmatched,
      classificationGap: meta.classificationGap,
      elapsedMs,
    });
    return { sheet: sheetId, building: buildingValue, items, total: items.length, meta };
  };

  const d = db.getDb();
  const sets = getActiveSets(rid, setIds);
  const ids = setIdsOf(sets);
  const allowedTypes = sheetTypes(rid, sheetId);
  const allowedTypeIds = (allowedTypes || []).map((type) => type.id);
  // Нет наборов в снимке или у листа нет типов-статей — индекс пуст.
  if (!ids.length || (sheetId && (!allowedTypes || !allowedTypes.length))) {
    return buildResult([], [], [], ids.length);
  }

  // 1) Совпадения со статьями, сгруппированные по path_id.
  const mWhere = [`m.report_id = ?`, `m.set_id IN (${placeholders(ids.length)})`];
  const mParams = [rid, ...ids];
  if (buildingValue) { mWhere.push('e.building = ?'); mParams.push(buildingValue); }
  if (sheetId) {
    mWhere.push(`m.type_id IN (${placeholders(allowedTypeIds.length)})`);
    mParams.push(...allowedTypeIds);
  }
  const matchedRows = d.prepare(`
    SELECT DISTINCT e.set_id, e.el_num, e.model_version_id, m.path_id
    FROM report_matches m
    JOIN elements e ON e.set_id = m.set_id AND e.guid = m.guid
    WHERE ${mWhere.join(' AND ')}
    ORDER BY e.el_num, e.set_id, m.path_id
  `).all(...mParams);

  // Общие условия для элементов (без статьи / срез): наборы снимка и корпус.
  const eWhere = [`e.set_id IN (${placeholders(ids.length)})`];
  const eParams = [...ids];
  if (buildingValue) { eWhere.push('e.building = ?'); eParams.push(buildingValue); }
  const eWhereSql = eWhere.join(' AND ');

  // 2) Срез «Не хватает параметров классификации» — та же логика, что getElementIds
  //    в режиме classificationGap: set_id IN, e.building, classificationGapClause по листу.
  const gapClause = classificationGapClause({ mode: ELEMENT_LIST_MODE.classificationGap, sheetId });
  const gapRows = d.prepare(`
    SELECT e.set_id, e.el_num, e.model_version_id
    FROM elements e
    WHERE ${eWhereSql} AND ${gapClause.sql}
    ORDER BY e.el_num, e.set_id
  `).all(...eParams, rid, ...gapClause.params);

  // 3) Остаток «Элементы без статьи»: нет совпадений (для листа — только с типами листа)
  //    и нет среза классификации по листу.
  let typeClause = '';
  const unmatchedMatchParams = [rid];
  if (sheetId) {
    typeClause = ` AND m2.type_id IN (${placeholders(allowedTypeIds.length)})`;
    unmatchedMatchParams.push(...allowedTypeIds);
  }
  const gapNotClause = classificationGapClause({ mode: ELEMENT_LIST_MODE.unmatched, sheetId });
  const unmatchedRows = d.prepare(`
    SELECT e.set_id, e.el_num, e.model_version_id
    FROM elements e
    WHERE ${eWhereSql}
      AND NOT EXISTS (SELECT 1 FROM report_matches m2
        WHERE m2.report_id = ? AND m2.set_id = e.set_id AND m2.guid = e.guid${typeClause})
      AND ${gapNotClause.sql}
    ORDER BY e.el_num, e.set_id
  `).all(...eParams, ...unmatchedMatchParams, rid, ...gapNotClause.params);

  const matchedItems = matchedRows.map((r) => ({
    elNum: r.el_num,
    modelVersionId: r.model_version_id,
    setId: r.set_id,
    pathId: r.path_id,
  }));
  const gapItems = gapRows.map((r) => ({
    elNum: r.el_num,
    modelVersionId: r.model_version_id,
    setId: r.set_id,
    pathId: CLASSIFICATION_GAP_PATH_ID,
  }));
  const unmatchedItems = unmatchedRows.map((r) => ({
    elNum: r.el_num,
    modelVersionId: r.model_version_id,
    setId: r.set_id,
    pathId: UNMATCHED_PATH_ID,
  }));
  return buildResult(matchedItems, gapItems, unmatchedItems, ids.length);
}

/** Per-type stats for the types constructor (GET /api/reports/:id/types?withStats=1). */
export function getTypeStats(reportId, { modelVersionId } = {}) {
  const d = db.getDb();
  const id = Number(reportId);
  const sets = getActiveSets(id).filter((s) => !modelVersionId || s.version_id === modelVersionId);
  const ids = setIdsOf(sets);
  const stats = new Map();
  if (!ids.length) return { stats, modelVersionId: modelVersionId || null };
  const rows = d.prepare(`SELECT type_id, COUNT(DISTINCT guid) AS matched, SUM(measure) AS sum
    FROM report_matches WHERE report_id = ? AND set_id IN (${placeholders(ids.length)}) GROUP BY type_id`).all(id, ...ids);
  for (const r of rows) {
    stats.set(r.type_id, { matchedElements: r.matched, measureSum: round3(r.sum), modelVersionId: modelVersionId || null });
  }
  return { stats, modelVersionId: modelVersionId || null };
}
