// Справочник позиций отчёта (конструктор «Позиции отчёта»).
//
// Позиция = 1 строка матрицы отчёта (лист, ключ КЛ_Ключ). Она описывает:
//   - условия отбора элементов по полям Tangl (дерево И/ИЛИ/НЕ);
//   - формулу количества КЛ_Объем (Excel-подобное выражение);
//   - место в матрице (path/levels/sort), ед.изм., включение.
//
// Связь с типами: тип — внутренняя проекция строки матрицы (key/path/name/unit/levels/sort/enabled/fields
// синхронизируются из позиции). Поля Tangl тоже принадлежат позиции — тип нужен матрице и element_matches.
//
// Совпадения: элемент попадает во ВСЕ подошедшие позиции (по решению заказчика),
// поэтому element_matches больше не «одна строка на элемент» — в ключ добавлен position_id.
import fs from 'node:fs';
import path from 'node:path';

import { SEED_DIR, BUILDING_FIELD, BASE_COLUMN_SET } from './config.mjs';
import * as db from './db.mjs';
import { createLogger } from './log.mjs';
import { getTypes, saveTypes, loadSeedMeta, normalizeType, slugify } from './seeds.mjs';
import {
  getReport,
  getActiveReportSets,
  getReportSets,
  markNeedsRecalc,
  requireReport,
} from './reports.mjs';
import { compileFormula, formulaError, formulaFields, formulaMeasure } from './domain/formula.mjs';
import {
  compileConditionTree,
  conditionFields,
  normalizeConditionTree,
  validateConditionTree,
} from './domain/conditions.mjs';
import { classificationGapsOf, descriptionValuesOf } from './domain/classification-gaps.mjs';

const log = createLogger('positions');

const POSITIONS_SEED_FILE = path.join(SEED_DIR, 'positions.seed.json');
const POSITIONS_TEP_SEED_FILE = path.join(SEED_DIR, 'positions-tep.seed.json');
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

// ---------------------------------------------------------------------------
// Загрузка сида и чтение из БД
// ---------------------------------------------------------------------------

function readSeedFile(file) {
  if (!fs.existsSync(file)) return [];
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  return Array.isArray(raw) ? raw : [];
}

/** Позиции листа «ТЭП» (метрики примера Power BI, не рассчитываемые из Tangl). */
export function loadSeedTepPositions() {
  return readSeedFile(POSITIONS_TEP_SEED_FILE);
}

export function loadSeedPositions() {
  return [...readSeedFile(POSITIONS_SEED_FILE), ...loadSeedTepPositions()];
}

function parseRow(row) {
  try {
    return JSON.parse(row.data_json);
  } catch {
    return null;
  }
}

/** Сортировка как у матрицы: [level1..level4, level5, code]. */
export function compareSort(a, b) {
  const sa = Array.isArray(a.sort) ? a.sort : [];
  const sb = Array.isArray(b.sort) ? b.sort : [];
  for (let i = 0; i < 6; i += 1) {
    const va = sa[i];
    const vb = sb[i];
    if (va === vb) continue;
    if (typeof va === 'number' && typeof vb === 'number') return va - vb;
    return String(va ?? '').localeCompare(String(vb ?? ''), 'ru', { numeric: true });
  }
  return String(a.name || '').localeCompare(String(b.name || ''), 'ru');
}

export function getPositions(reportId) {
  const id = Number(reportId);
  if (!Number.isInteger(id) || id <= 0) return [];
  const rows = db.getDb().prepare('SELECT * FROM report_positions WHERE report_id = ?').all(id);
  return rows
    .map(parseRow)
    .filter(Boolean)
    .map((position) => ({ ...position, sheet: position.sheet || 'general' }))
    .sort(compareSort);
}

export function getPositionsMeta(reportId) {
  const report = getReport(reportId);
  return {
    updatedAt: report?.positionsUpdatedAt || null,
    source: report?.positionsSource || 'seed',
    seedVersion: report?.positionsSeedVersion || 0,
  };
}

// ---------------------------------------------------------------------------
// Нормализация / валидация
// ---------------------------------------------------------------------------

function normalizeLevel(rawLevel, fallbackNum, fallbackLabel) {
  if (rawLevel && typeof rawLevel === 'object') {
    return {
      num: Number.isFinite(Number(rawLevel.num)) ? Number(rawLevel.num) : fallbackNum,
      label: rawLevel.label == null ? fallbackLabel : String(rawLevel.label),
    };
  }
  return { num: fallbackNum, label: fallbackLabel };
}

export function normalizePosition(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('позиция должна быть объектом');
  }
  const name = String(raw.name ?? '').trim();
  const code = String(raw.code ?? raw.key ?? raw.pathId ?? '').trim();
  const idRaw = String(raw.id ?? '').trim();
  const id = idRaw || slugify(`${name || code}-${code || ''}`.replace(/-+$/, ''));
  const group = String(raw.group ?? (Array.isArray(raw.path) ? raw.path[0] : '') ?? '').trim();
  const sheet = String(raw.sheet ?? raw.sheetId ?? 'general').trim() || 'general';

  const pathArr = Array.isArray(raw.path) ? raw.path.slice(0, 4).map((x) => String(x ?? '').trim()) : [];
  while (pathArr.length < 4) pathArr.push('');
  if (!pathArr[0]) pathArr[0] = group;
  if (!pathArr[3]) pathArr[3] = name;

  const levelsRaw = raw.levels && typeof raw.levels === 'object' ? raw.levels : {};
  const sortRaw = Array.isArray(raw.sort) ? raw.sort : [];
  const levels = {
    level1: normalizeLevel(levelsRaw.level1, Number(sortRaw[0]) || 0, pathArr[0]),
    level2: normalizeLevel(levelsRaw.level2, Number(sortRaw[1]) || 0, pathArr[1]),
    level3: normalizeLevel(levelsRaw.level3, Number(sortRaw[2]) || 0, pathArr[2]),
    level4: normalizeLevel(levelsRaw.level4, Number(sortRaw[3]) || 0, pathArr[3]),
    level5: normalizeLevel(levelsRaw.level5, Number(sortRaw[4]) || 0, null),
  };
  const nums = [levels.level1.num, levels.level2.num, levels.level3.num, levels.level4.num, levels.level5.num]
    .map((n) => Number(n) || 0);

  let conditions;
  try {
    conditions = normalizeConditionTree(raw.conditions);
  } catch (error) {
    throw new Error(`условия: ${error.message}`);
  }

  // Свои поля Tangl строки: какие свойства запрашивать/показывать в «Элементах статьи».
  const fieldsIn = Array.isArray(raw.fields) ? raw.fields : [];
  const fields = [];
  for (const item of fieldsIn) {
    const field = String(item ?? '').trim();
    if (!field || BASE_COLUMN_SET.has(field) || fields.includes(field)) continue;
    fields.push(field);
  }

  return {
    id,
    code,
    name,
    group,
    sheet,
    path: pathArr,
    levels,
    sort: [...nums, code],
    unit: raw.unit == null ? '' : String(raw.unit),
    measure: raw.measure == null ? '' : String(raw.measure),
    formula: String(raw.formula ?? '').trim(),
    fields,
    conditions,
    typeId: raw.typeId ? String(raw.typeId) : null,
    enabled: raw.enabled !== false,
    source: raw.source === 'seed' ? 'seed' : 'api',
  };
}

export function validatePositions(list, { sheetIds = null } = {}) {
  if (!Array.isArray(list)) return [{ path: 'positions', message: 'positions должен быть массивом' }];
  const errors = [];
  const ids = new Set();
  const codes = new Set();
  const sheets = sheetIds ? new Set([...sheetIds].map((id) => String(id))) : null;
  list.forEach((raw, index) => {
    const p = `positions[${index}]`;
    let position;
    try {
      position = normalizePosition(raw);
    } catch (error) {
      errors.push({ path: p, message: error.message });
      return;
    }
    if (!ID_RE.test(position.id)) {
      errors.push({ path: `${p}.id`, message: `id должен быть slug (a-z0-9_-): ${position.id}` });
    }
    if (ids.has(position.id)) errors.push({ path: `${p}.id`, message: `дубликат id: ${position.id}` });
    ids.add(position.id);
    if (!position.code) errors.push({ path: `${p}.code`, message: 'код/ключ позиции обязателен' });
    if (codes.has(position.code)) errors.push({ path: `${p}.code`, message: `дубликат кода: ${position.code}` });
    codes.add(position.code);
    if (!position.name) errors.push({ path: `${p}.name`, message: 'название позиции обязательно' });
    if (!position.unit) errors.push({ path: `${p}.unit`, message: 'ед. изм. обязательна' });
    if (!ID_RE.test(position.sheet)) {
      errors.push({ path: `${p}.sheet`, message: `лист должен быть slug (a-z0-9_-): ${position.sheet}` });
    } else if (sheets && !sheets.has(position.sheet)) {
      errors.push({ path: `${p}.sheet`, message: `неизвестный лист отчёта: ${position.sheet}` });
    }

    if (position.formula) {
      const error = formulaError(position.formula);
      if (error) errors.push({ path: `${p}.formula`, message: error });
    }
    if (raw.fields !== undefined && !Array.isArray(raw.fields)) {
      errors.push({ path: `${p}.fields`, message: 'fields должен быть массивом строк' });
    }
    for (const item of validateConditionTree(position.conditions)) {
      errors.push({ path: `${p}.${item.path}`, message: item.message });
    }
  });
  return errors;
}

// ---------------------------------------------------------------------------
// Сохранение / сид / сброс
// ---------------------------------------------------------------------------

export function savePositions(reportId, positions, { source = 'api' } = {}) {
  const id = Number(reportId);
  requireReport(id);
  const d = db.getDb();
  const now = new Date().toISOString();
  const insert = d.prepare('INSERT INTO report_positions(report_id, id, data_json, updated_at) VALUES (?, ?, ?, ?)');
  const tx = d.transaction((items) => {
    d.prepare('DELETE FROM report_positions WHERE report_id = ?').run(id);
    for (const item of items) insert.run(id, item.id, JSON.stringify(item), now);
  });
  tx(positions);
  d.prepare(`UPDATE reports SET positions_updated_at = ?, positions_source = ?, updated_at = ?,
    needs_recalc = 1 WHERE report_id = ?`).run(now, source, now, id);
  log.info('позиции отчёта сохранены', { reportId: id, count: positions.length, source });
  return { updatedAt: now, count: positions.length };
}

export function ensureReportPositionsSeeded(reportId) {
  const id = Number(reportId);
  const count = db.getDb().prepare('SELECT COUNT(*) AS n FROM report_positions WHERE report_id = ?').get(id)?.n ?? 0;
  if (count > 0) return { seeded: false, count };
  const { positions } = resetPositionsFromSeed(id);
  if (getReportSets(id).length) markNeedsRecalc(id, true);
  log.info('позиции отчёта загружены из сида', { reportId: id, count: positions.length });
  return { seeded: true, count: positions.length };
}

export function resetPositionsFromSeed(reportId) {
  const id = Number(reportId);
  const seed = loadSeedPositions();
  const positions = seed.map(normalizePosition);
  savePositions(id, positions, { source: 'seed' });
  db.getDb().prepare('UPDATE reports SET positions_seed_version = 1 WHERE report_id = ?').run(id);
  const linkage = syncTypesFromPositions(id, positions);
  log.info('позиции отчёта сброшены из сида', { reportId: id, count: positions.length, ...linkage });
  return { positions, linkage };
}

/**
 * Перенести позиции с одного листа на другой. Совпадения не пересчитываются:
 * условия/формулы не меняются, но проекция типов получает новый лист.
 */
export function moveSheetPositions(reportId, fromSheet, toSheet) {
  const id = Number(reportId);
  requireReport(id);
  const source = String(fromSheet ?? '').trim();
  const target = String(toSheet ?? '').trim();
  if (!source || !target || source === target) return { moved: 0 };
  const d = db.getDb();
  const rows = d.prepare('SELECT id, data_json FROM report_positions WHERE report_id = ?').all(id);
  const update = d.prepare('UPDATE report_positions SET data_json = ? WHERE report_id = ? AND id = ?');
  let moved = 0;
  const tx = d.transaction(() => {
    for (const row of rows) {
      let data;
      try {
        data = JSON.parse(row.data_json);
      } catch {
        continue;
      }
      if ((data.sheet || 'general') !== source) continue;
      data.sheet = target;
      update.run(JSON.stringify(data), id, row.id);
      moved += 1;
    }
  });
  tx();
  if (moved) {
    syncTypesFromPositions(id);
    d.prepare('UPDATE reports SET updated_at = ? WHERE report_id = ?').run(new Date().toISOString(), id);
    log.info('позиции перенесены на другой лист', { reportId: id, from: source, to: target, moved });
  }
  return { moved };
}

// ---------------------------------------------------------------------------
// Связь «тип → позиция»
// ---------------------------------------------------------------------------

function uniqueTypeId(base, usedIds) {
  let candidate = base;
  let n = 2;
  while (usedIds.has(candidate)) {
    candidate = `${base}-${n}`;
    n += 1;
  }
  return candidate;
}

/**
 * Синхронизирует матричные поля типов из позиций:
 * создаёт типы для новых позиций и обновляет key/path/name/unit/levels/sort,
 * проставляет positionId. Типы без позиции отключаются (не участвуют в матрице).
 */
export function syncTypesFromPositions(reportId, positions = null) {
  const id = Number(reportId);
  const meta = loadSeedMeta();
  const list = Array.isArray(positions) ? positions : getPositions(id);
  const types = getTypes(id);
  const byId = new Map(types.map((t) => [t.id, t]));
  const byKey = new Map();
  for (const t of types) {
    const key = t.key || t.pathId;
    if (key && !byKey.has(key)) byKey.set(key, t);
  }
  const usedTypeIds = new Set();
  const next = [];
  let created = 0;
  let updated = 0;

  for (const position of list) {
    let type = (position.typeId && byId.get(position.typeId)) || byKey.get(position.code) || null;
    if (type && usedTypeIds.has(type.id)) type = null;
    if (!type) {
      const id = uniqueTypeId(position.id, new Set([...byId.keys(), ...usedTypeIds]));
      type = {
        id,
        key: position.code,
        pathId: position.code,
        name: position.name,
        group: position.group,
        sheet: position.sheet || 'general',
        path: position.path,
        articleKey: position.code,
        article: position.name,
        measure: position.measure || 'Метрика',
        formula: '',
        unit: position.unit,
        fields: [],
        enabled: position.enabled !== false,
        levels: position.levels,
        sort: position.sort,
        managedByPositions: true,
      };
      created += 1;
    } else {
      updated += 1;
    }
    type.positionId = position.id;
    type.key = position.code;
    type.pathId = position.code;
    type.name = position.name;
    type.article = position.name;
    type.articleKey = position.code;
    type.group = position.group;
    type.sheet = position.sheet || 'general';
    type.path = position.path;
    type.levels = position.levels;
    type.sort = position.sort;
    type.unit = position.unit;
    if (position.measure) type.measure = position.measure;
    // поля Tangl теперь принадлежат позиции: тип — только внутренняя проекция строки матрицы
    type.fields = Array.isArray(position.fields) ? [...position.fields] : [];
    type.enabled = position.enabled !== false;
    usedTypeIds.add(type.id);
    next.push(type);
  }

  let orphaned = 0;
  let removed = 0;
  for (const type of types) {
    if (usedTypeIds.has(type.id)) continue;
    // типы, созданные конструктором позиций и не набравшие полей, удаляем вместе с позицией
    if (type.managedByPositions && !(type.fields || []).length) {
      removed += 1;
      continue;
    }
    orphaned += 1;
    type.positionId = null;
    type.enabled = false;
    next.push(type);
  }

  next.sort((a, b) => String(a.id).localeCompare(String(b.id)));
  const normalized = next.map((item) => normalizeType(item, meta));
  saveTypes(id, normalized, { source: 'positions' });
  return { created, updated, orphaned, removed, total: normalized.length };
}

/** Проставляет позициям актуальный typeId (по positionId типа или по совпадению кода). */
export function resolvePositionTypes(reportId, positions) {
  const types = getTypes(reportId);
  const byPosition = new Map();
  for (const type of types) {
    if (type.positionId && !byPosition.has(type.positionId)) byPosition.set(type.positionId, type);
  }
  const byCode = new Map();
  for (const type of types) {
    const key = type.key || type.pathId;
    if (key && !byCode.has(key)) byCode.set(key, type);
  }
  return positions.map((position) => {
    const type = byPosition.get(position.id) || byCode.get(position.code) || null;
    return { ...position, typeId: type?.id || position.typeId || null };
  });
}

/**
 * Одноразовая миграция: поля Tangl переехали из типа в позицию.
 * Позициям без ключа `fields` копируем поля связанного типа (по typeId или по коду).
 * Идемпотентна: позиции, у которых `fields` уже есть (даже пустой), не трогаем.
 */
export function migratePositionFieldsFromTypes(reportId) {
  const id = Number(reportId);
  const positions = getPositions(id);
  const pending = positions.filter((position) => !Array.isArray(position.fields));
  if (!pending.length) return { migrated: 0, total: positions.length };

  const types = getTypes(id);
  const byId = new Map(types.map((type) => [type.id, type]));
  const byKey = new Map();
  for (const type of types) {
    const key = type.key || type.pathId;
    if (key && !byKey.has(key)) byKey.set(key, type);
  }

  const next = positions.map((position) => {
    if (Array.isArray(position.fields)) return position;
    const type = (position.typeId && byId.get(position.typeId)) || byKey.get(position.code) || null;
    return {
      ...position,
      fields: type && Array.isArray(type.fields) ? [...type.fields] : [],
    };
  });

  const meta = getPositionsMeta(id);
  savePositions(id, next, { source: meta.source || 'api' });
  log.info('поля Tangl перенесены из типов в позиции', { migrated: pending.length, total: next.length });
  return { migrated: pending.length, total: next.length };
}

// ---------------------------------------------------------------------------
// Движок классификации: элемент → все подошедшие позиции
// ---------------------------------------------------------------------------

export function compilePositions(positions) {
  return positions.map((position) => {
    const condition = compileConditionTree(position.conditions);
    const formula = compileFormula(position.formula);
    const fields = [...new Set([...condition.fields, ...formula.fields, ...(position.fields || [])])];
    return {
      position,
      test: condition.test,
      configured: condition.configured,
      fields,
      // Для «не хватает параметров классификации»: дерево, лист и значения описания.
      tree: condition.tree,
      sheet: position.sheet || 'general',
      descriptionValues: descriptionValuesOf(condition.tree),
      measureOf: (row) => formulaMeasure(formula, row),
    };
  });
}

/** Поля, которые нужны условиям, формулам и колонкам включённых позиций (для union getTable). */
export function positionsFieldUnion(positions = []) {
  const set = new Set();
  for (const position of positions) {
    if (position.enabled === false) continue;
    for (const field of position.fields || []) {
      const value = String(field ?? '').trim();
      if (value && !BASE_COLUMN_SET.has(value)) set.add(value);
    }
    try {
      for (const field of conditionFields(normalizeConditionTree(position.conditions))) set.add(field);
    } catch {
      /* повреждённые условия пропускаем */
    }
    for (const field of formulaFields(position.formula)) set.add(field);
  }
  return [...set];
}

/** Поля всех отчётов: синхронизация версии должна выгрузить данные для любого отчёта. */
export function allPositionsFieldUnion() {
  const rows = db.getDb().prepare('SELECT data_json FROM report_positions').all();
  const all = rows.map(parseRow).filter(Boolean);
  return positionsFieldUnion(all);
}

function buildElementRow(el) {
  let data = {};
  try {
    data = el.data_json ? JSON.parse(el.data_json) : {};
  } catch {
    data = {};
  }
  return {
    ...data,
    Guid: el.guid,
    ElNum: el.el_num,
    Name: el.name,
    Category: el.category,
    Type: el.type,
  };
}

/** Пересчёт report_matches одного набора отчёта из сохранённых elements (без getTable). */
function applyToSet(reportId, setId, compiled, typeById, typeByCode) {
  const d = db.getDb();
  const insert = d.prepare(`INSERT OR REPLACE INTO report_matches
    (report_id, set_id, guid, type_id, position_id, article_key, path_id, measure, unit, group_label, p1, p2, leaf_label, building)
    VALUES (@report_id, @set_id, @guid, @type_id, @position_id, @article_key, @path_id, @measure, @unit, @group_label, @p1, @p2, @leaf_label, @building)`);
  const insertBatch = d.transaction((rows) => { for (const row of rows) insert.run(row); });
  const insertGap = d.prepare(`INSERT INTO report_classification_gaps
    (report_id, set_id, guid, sheet, missing_json, building) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(report_id, set_id, guid, sheet) DO UPDATE SET
      missing_json = excluded.missing_json, building = excluded.building`);

  d.prepare('DELETE FROM report_matches WHERE report_id = ? AND set_id = ?').run(reportId, setId);
  d.prepare('DELETE FROM report_classification_gaps WHERE report_id = ? AND set_id = ?').run(reportId, setId);

  // Позиции для проверки «не хватает параметров классификации» (только у элементов без статьи).
  const gapPositions = compiled.map((item) => ({
    sheet: item.sheet || 'general',
    tree: item.tree,
    descriptionValues: item.descriptionValues,
  }));
  const gapStats = { elements: 0, rows: 0 };

  if (!compiled.length) {
    const elements = d.prepare('SELECT COUNT(*) AS n FROM elements WHERE set_id = ?').get(setId)?.n ?? 0;
    return {
      setId,
      elements,
      matchedElements: 0,
      matches: 0,
      positionsWithData: 0,
      overlapElements: 0,
      maxHits: 0,
      missingTypes: 0,
      gapElements: 0,
      gapRows: 0,
    };
  }

  let elements = 0;
  let matchedElements = 0;
  let matches = 0;
  let overlapElements = 0;
  let maxHits = 0;
  let missingTypes = 0;
  const positionsWithData = new Set();
  let batch = [];

  const stmt = d.prepare(`SELECT rowid AS rid, guid, el_num, name, category, type, data_json
    FROM elements WHERE set_id = ? AND rowid > ? ORDER BY rowid LIMIT ?`);
  const PAGE = 2000;
  let lastRowid = 0;
  for (;;) {
    // читаем страницу целиком (не iterate): внутри страницы пишем report_matches
    const page = stmt.all(setId, lastRowid, PAGE);
    if (!page.length) break;
    lastRowid = page[page.length - 1].rid;
    for (const el of page) {
      elements += 1;
      const row = buildElementRow(el);
      const building = row[BUILDING_FIELD] == null ? null : String(row[BUILDING_FIELD]).trim() || null;
      let hits = 0;
      for (const item of compiled) {
        if (!item.test(row)) continue;
        const position = item.position;
        const type = typeById.get(position.typeId) || typeById.get(position.id) || typeByCode.get(position.code);
        if (!type) {
          missingTypes += 1;
          continue;
        }
        hits += 1;
        matches += 1;
        positionsWithData.add(position.id);
        batch.push({
          report_id: reportId,
          set_id: setId,
          guid: String(el.guid).trim(),
          type_id: type.id,
          position_id: position.id,
          article_key: position.code || null,
          path_id: position.code || null,
          measure: item.measureOf(row),
          unit: position.unit || null,
          group_label: position.group || null,
          p1: position.path?.[1] ?? null,
          p2: position.path?.[2] ?? null,
          leaf_label: position.path?.[3] || position.name || null,
          building,
        });
        if (batch.length >= 2000) {
          insertBatch(batch);
          batch = [];
        }
      }
      if (hits > 0) {
        matchedElements += 1;
        if (hits > 1) overlapElements += 1;
        if (hits > maxHits) maxHits = hits;
      } else {
        // Элемент не попал ни в одну статью: возможно, ему не хватает параметра
        // классификации — запоминаем, каких именно, по листам отчёта.
        const gaps = classificationGapsOf(row, gapPositions);
        if (gaps.size) {
          gapStats.elements += 1;
          const guid = String(el.guid).trim();
          for (const [sheet, fields] of gaps) {
            insertGap.run(reportId, setId, guid, sheet, JSON.stringify([...fields]), building);
            gapStats.rows += 1;
          }
        }
      }
    }
  }
  if (batch.length) insertBatch(batch);

  return {
    setId,
    elements,
    matchedElements,
    matches,
    positionsWithData: positionsWithData.size,
    overlapElements,
    maxHits,
    missingTypes,
    gapElements: gapStats.elements,
    gapRows: gapStats.rows,
  };
}

/**
 * Пересчитать совпадения отчёта по его снимку наборов. Вызывается при открытии
 * отчёта с needs_recalc, сохранении позиций, смене моделей и «Обновить отчёт».
 */
export function recalculateReport(reportId, { setIds = null } = {}) {
  const id = Number(reportId);
  requireReport(id);
  const positions = getPositions(id).filter((p) => p.enabled !== false);
  const compiled = compilePositions(positions);
  const types = getTypes(id);
  const typeById = new Map(types.map((t) => [t.id, t]));
  const typeByCode = new Map();
  for (const type of types) {
    const key = type.key || type.pathId;
    if (key && !typeByCode.has(key)) typeByCode.set(key, type);
  }

  const sets = getReportSets(id).filter((set) => !setIds || setIds.includes(set.set_id));
  const results = sets.map((set) => {
    const started = Date.now();
    const result = applyToSet(id, set.set_id, compiled, typeById, typeByCode);
    result.elapsedMs = Date.now() - started;
    log.info('позиции отчёта применены к набору', { reportId: id, ...result });
    return result;
  });

  const now = new Date().toISOString();
  db.getDb().prepare(`UPDATE reports SET needs_recalc = 0, recalculated_at = ?, updated_at = ?
    WHERE report_id = ?`).run(now, now, id);

  return {
    reportId: id,
    positions: positions.length,
    configured: compiled.filter((item) => item.configured).length,
    sets: results,
    matchesTotal: results.reduce((sum, item) => sum + item.matches, 0),
    matchedElementsTotal: results.reduce((sum, item) => sum + item.matchedElements, 0),
    overlapElementsTotal: results.reduce((sum, item) => sum + item.overlapElements, 0),
    gapElementsTotal: results.reduce((sum, item) => sum + (item.gapElements || 0), 0),
    recalculatedAt: now,
  };
}

/** Статистика по позициям отчёта из сохранённых report_matches. */
export function getPositionsStats(reportId, { modelVersionId } = {}) {
  const id = Number(reportId);
  const sets = getActiveReportSets(id).filter((set) => !modelVersionId || set.version_id === modelVersionId);
  if (!sets.length) return { stats: new Map(), sets: [] };
  const ids = sets.map((set) => set.set_id);
  const placeholders = ids.map(() => '?').join(',');
  const rows = db.getDb()
    .prepare(`SELECT position_id, COUNT(DISTINCT guid) AS elements, SUM(measure) AS measure
      FROM report_matches WHERE report_id = ? AND set_id IN (${placeholders}) GROUP BY position_id`)
    .all(id, ...ids);
  const stats = new Map();
  for (const row of rows) {
    if (!row.position_id) continue;
    stats.set(row.position_id, { elements: row.elements || 0, measure: row.measure ?? null });
  }
  return { stats, sets };
}

// ---------------------------------------------------------------------------
// Предпросмотр (без записи в БД)
// ---------------------------------------------------------------------------

export function previewPositions(reportId, { modelVersionId, positions = null } = {}) {
  const id = Number(reportId);
  const list = positions || getPositions(id);
  const compiled = compilePositions(list.filter((p) => p.enabled !== false));
  const sets = getActiveReportSets(id);
  const set = modelVersionId
    ? sets.find((item) => item.version_id === modelVersionId) || null
    : sets[0] || null;
  if (!set) return { reportId: id, modelVersionId: modelVersionId || null, setId: null, items: [], summary: null };

  const acc = new Map(compiled.map((item) => [item.position.id, {
    id: item.position.id,
    code: item.position.code,
    name: item.position.name,
    unit: item.position.unit,
    configured: item.configured,
    matched: 0,
    measureSum: 0,
    zeroMeasure: 0,
    sample: [],
  }]));

  let elements = 0;
  let matchedElements = 0;
  let overlapElements = 0;
  let maxHits = 0;
  let unconfigured = 0;
  const d = db.getDb();
  const stmt = d.prepare('SELECT guid, el_num, name, category, type, data_json FROM elements WHERE set_id = ?');
  for (const el of stmt.iterate(set.set_id)) {
    elements += 1;
    const row = buildElementRow(el);
    let hits = 0;
    for (const item of compiled) {
      if (!item.test(row)) continue;
      hits += 1;
      const entry = acc.get(item.position.id);
      entry.matched += 1;
      const measure = item.measureOf(row);
      entry.measureSum += measure;
      if (measure === 0) entry.zeroMeasure += 1;
      if (entry.sample.length < 5) {
        entry.sample.push({ guid: el.guid, elNum: el.el_num, name: el.name, category: el.category, measure });
      }
    }
    if (hits > 0) {
      matchedElements += 1;
      if (hits > 1) overlapElements += 1;
      if (hits > maxHits) maxHits = hits;
    }
  }

  const items = [...acc.values()].map((item) => ({
    ...item,
    measureSum: Math.round(item.measureSum * 1000) / 1000,
  }));
  unconfigured = compiled.filter((item) => !item.configured).length;

  // поля условий/формул, которых нет в сохранённых элементах версии
  const savedFields = new Set();
  try {
    const parsed = set.field_names_json ? JSON.parse(set.field_names_json) : [];
    for (const field of parsed) savedFields.add(field);
  } catch {
    /* ignore */
  }
  const missingFields = new Set();
  for (const item of compiled) {
    for (const field of item.fields) {
      if (BASE_COLUMN_SET.has(field)) continue; // базовые колонки есть всегда
      if (!savedFields.has(field)) missingFields.add(field);
    }
  }

  return {
    reportId: id,
    modelVersionId: set.version_id,
    setId: set.set_id,
    items,
    summary: {
      elements,
      matchedElements,
      overlapElements,
      maxHits,
      unconfigured,
      positions: compiled.length,
      matchedPositions: items.filter((item) => item.matched > 0).length,
      missingFields: [...missingFields],
      savedFields: [...savedFields],
    },
  };
}
