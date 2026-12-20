// Metadata/type helpers for report positions, field union and validation.
import fs from 'node:fs';
import path from 'node:path';
import { SEED_DIR, BASE_COLUMN_SET, EXTRA_SHOW_FIELDS, HTTP, BUILDING_FIELD, FLOOR_FIELD } from './config.mjs';
import { getDb } from './db.mjs';
import { createLogger } from './log.mjs';

const log = createLogger('seeds');

export function loadSeedMeta() {
  return JSON.parse(fs.readFileSync(path.join(SEED_DIR, 'seed.meta.json'), 'utf8'));
}

// ---- paths / labels ------------------------------------------------------

const TRANSLIT = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i',
  й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't',
  у: 'u', ф: 'f', х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '',
  э: 'e', ю: 'yu', я: 'ya',
};

export function slugify(str) {
  const s = String(str ?? '')
    .toLowerCase()
    .split('')
    .map((ch) => TRANSLIT[ch] ?? ch)
    .join('')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return s.slice(0, 64) || 'x';
}

/** Split a Tangl property path like `Pars.Тип.Pars['Код по классификатору']` into segments:
 *  ['Pars', 'Тип', 'Pars', 'Код по классификатору']. */
export function splitFieldPath(field) {
  const s = String(field ?? '');
  const out = [];
  let cur = '';
  let i = 0;
  const flush = () => {
    const t = cur.trim();
    if (t !== '') out.push(t);
    cur = '';
  };
  while (i < s.length) {
    const ch = s[i];
    if (ch === '.') { flush(); i++; continue; }
    if (ch === '[') {
      flush();
      let j = i + 1;
      let inner = '';
      let quote = null;
      for (; j < s.length; j++) {
        const c = s[j];
        if (quote) {
          if (c === quote) quote = null;
          else inner += c;
          continue;
        }
        if (c === "'" || c === '"') { quote = c; continue; }
        if (c === ']') break;
        inner += c;
      }
      const t = inner.trim();
      if (t !== '') out.push(t);
      i = j + 1;
      continue;
    }
    cur += ch;
    i++;
  }
  flush();
  return out.length ? out : [String(field ?? '')];
}

export function fieldLabel(field) {
  const parts = splitFieldPath(String(field));
  const last = parts[parts.length - 1] ?? String(field);
  return last.replace(/^\[['"]?/, '').replace(/['"]?\]$/, '').trim();
}

/** Field units used by the element table (показываем в шапке колонки). */
const FIELD_UNITS = {
  'Pars.Объем': 'м3',
  'Pars.Площадь': 'м2',
  'Pars.Длина': 'м',
  "Pars['KS_Длина элемента']": 'мм',
  'Boundings.Top': 'мм',
  'Boundings.Bottom': 'мм',
  'Pars.Ширина': 'мм',
  'Pars.Тип.Pars.Толщина': 'мм',
  "Pars.Тип.Pars['KS_Масса погонного метра']": 'кг/м',
  "Pars['KS_Масса погонного метра']": 'т/м',
  'Pars.Тип.Pars.Профиль.Pars.KS_Периметр': 'мм',
  'Pars.KS_Периметр': 'мм',
  'Pars.ADSK_Количество': 'шт',
};

export function fieldInfo(field) {
  const pathArr = splitFieldPath(String(field));
  const first = pathArr[0] || '';
  let kind = 'instance';
  if (first === 'Materials') kind = 'material';
  else if (first === 'Boundings') kind = 'bounding';
  else if (pathArr.includes('Тип')) kind = 'type';
  else if (BASE_COLUMN_SET.has(field)) kind = 'other';
  else kind = 'other';
  return {
    key: field,
    label: fieldLabel(field),
    depth: Math.max(0, pathArr.length - 1),
    kind,
    path: pathArr,
  };
}

// ---- normalization (accept v3 key-based and v2/v1 legacy objects) -------

const KNOWN_MEASURES = new Set([
  'Площадь', 'Объем', 'Длина', 'Вес МК', 'Количество', 'Объем стены в 1 вен.',
  'Объем лестниц', 'Площадь развертки', 'Площадь ограждения', 'Площадь окон', 'Метрика',
]);

function normalizeLevel(v, numFallback = 0) {
  if (v && typeof v === 'object') return { num: v.num ?? numFallback, label: v.label ?? null };
  return { num: typeof v === 'number' ? v : numFallback, label: null };
}

export function normalizeType(t, meta) {
  if (!t || typeof t !== 'object') throw new Error('тип должен быть объектом');
  const id = String(t.id ?? '').trim();
  if (!id) throw new Error('id обязателен');
  const name = String(t.name ?? '').trim();
  if (!name) throw new Error(`name обязателен (id=${id})`);
  const measure = String(t.measure ?? '').trim();
  if (!measure) throw new Error(`measure обязателен (id=${id})`);
  const unit = t.unit == null ? '' : String(t.unit);
  if (typeof unit !== 'string') throw new Error(`unit должен быть строкой (id=${id})`);

  const fieldsIn = Array.isArray(t.fields) ? t.fields : [];
  const fields = [];
  for (const f of fieldsIn) {
    const s = String(f ?? '').trim();
    if (!s || BASE_COLUMN_SET.has(s)) continue;
    if (!fields.includes(s)) fields.push(s);
  }

  const levelsRaw = t.levels && typeof t.levels === 'object' ? t.levels : {};
  const numeric = t.levelsNumeric && typeof t.levelsNumeric === 'object' ? t.levelsNumeric : {};
  const levels = {
    level1: normalizeLevel(levelsRaw.level1, numeric.level1 ?? t.groupNumeric ?? 0),
    level2: normalizeLevel(levelsRaw.level2, numeric.level2 ?? 0),
    level3: normalizeLevel(levelsRaw.level3, numeric.level3 ?? 0),
    level4: normalizeLevel(levelsRaw.level4, numeric.level4 ?? 0),
    level5: normalizeLevel(levelsRaw.level5, numeric.level5 ?? 0),
  };

  let pathArr = [];
  if (Array.isArray(t.path) && t.path.length >= 4) pathArr = t.path.slice(0, 4).map((x) => String(x ?? ''));
  else {
    const labels = ['level1', 'level2', 'level3', 'level4'].map((k) => levels[k].label);
    pathArr = [
      labels[0] || String(t.group ?? t.groupArticle ?? ''),
      labels[1] || String(t.article1c ?? ''),
      labels[2] || String(t.articleTabula ?? ''),
      labels[3] || name,
    ];
  }
  const group = String(t.group ?? pathArr[0] ?? '').trim() || 'Без группы';
  pathArr = pathArr.map((x, i) => (String(x).trim() ? String(x).trim() : i === 0 ? group : i === 3 ? name : ''));

  const key = String(t.key ?? t.pathId ?? t.articleKey ?? '').trim();
  const pathId = String(t.pathId ?? key ?? '').trim();
  const articleKey = String(t.articleKey ?? key ?? '').trim();
  const article = String(t.article ?? t.articleBim ?? name).trim();
  const formula = String(t.formula ?? '').trim();

  let match = null;
  if (t.match && typeof t.match === 'object' && !Array.isArray(t.match)) {
    match = {};
    for (const [k, v] of Object.entries(t.match)) {
      if (v === null || v === undefined || v === '') continue;
      if (meta.matchFields && !meta.matchFields[k]) continue;
      if (typeof v === 'object') throw new Error(`match.${k} должен быть строкой/числом (id=${id})`);
      match[k] = v;
    }
  }

  const sortArr = Array.isArray(t.sort) && t.sort.length >= 6
    ? t.sort.slice(0, 6)
    : [
        levels.level1.num ?? 0, levels.level2.num ?? 0, levels.level3.num ?? 0,
        levels.level4.num ?? 0, levels.level5.num ?? 0, articleKey || '',
      ];

  return {
    id,
    key: key || pathId || articleKey || id,
    pathId: pathId || key || articleKey || id,
    name,
    group,
    groupNumeric: Number(t.groupNumeric ?? levels.level1.num ?? 0) || 0,
    sheet: String(t.sheet ?? 'general'),
    path: pathArr,
    articleKey: articleKey || null,
    article,
    measure,
    formula,
    unit,
    fields,
    ...(match ? { match } : {}),
    enabled: t.enabled !== false,
    levels,
    levelsNumeric: {
      level1: Number(levels.level1.num ?? 0) || 0,
      level2: Number(levels.level2.num ?? 0) || 0,
      level3: Number(levels.level3.num ?? 0) || 0,
      level4: Number(levels.level4.num ?? 0) || 0,
      level5: Number(levels.level5.num ?? 0) || 0,
    },
    sort: sortArr,
    ...(t.positionId ? { positionId: String(t.positionId) } : {}),
    ...(t.managedByPositions ? { managedByPositions: true } : {}),
    ...(t.sourceRows != null ? { sourceRows: t.sourceRows } : {}),
  };
}

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

export function validateTypes(types, meta) {
  const errors = [];
  if (!Array.isArray(types)) return [{ path: '', message: 'types должен быть массивом' }];
  if (!types.length) return [{ path: '', message: 'types пуст' }];
  const seen = new Set();
  const seenKeys = new Set();
  types.forEach((t, i) => {
    const p = `types[${i}]`;
    let norm;
    try {
      norm = normalizeType(t, meta);
    } catch (e) {
      errors.push({ path: p, message: e.message });
      return;
    }
    if (!ID_RE.test(norm.id)) errors.push({ path: `${p}.id`, message: `id должен быть slug (a-z0-9_-): ${norm.id}` });
    if (seen.has(norm.id)) errors.push({ path: `${p}.id`, message: `дубликат id: ${norm.id}` });
    seen.add(norm.id);
    if (seenKeys.has(norm.key)) errors.push({ path: `${p}.key`, message: `дубликат key: ${norm.key}` });
    seenKeys.add(norm.key);
    if (t.fields !== undefined && !Array.isArray(t.fields)) errors.push({ path: `${p}.fields`, message: 'fields должен быть массивом строк' });
    if (norm.unit && typeof norm.unit !== 'string') errors.push({ path: `${p}.unit`, message: 'unit должен быть строкой' });
    if (!KNOWN_MEASURES.has(norm.measure) && !meta.measureTypes) {
      // allow custom measures but report as warning-like validation error only for empty (already covered)
    }
  });
  return errors;
}

// ---- types store ---------------------------------------------------------

function rowToType(row) {
  try { return JSON.parse(row.data_json); } catch { return null; }
}

export function getTypes(reportId) {
  const id = Number(reportId);
  if (!Number.isInteger(id) || id <= 0) return [];
  return getDb().prepare('SELECT * FROM report_types WHERE report_id = ? ORDER BY id').all(id)
    .map(rowToType)
    .filter(Boolean)
    .map((type) => ({ ...type, sheet: type.sheet || 'general' }));
}

export function getTypesMeta(reportId) {
  const id = Number(reportId);
  if (!Number.isInteger(id) || id <= 0) return { updatedAt: null, seedVersion: 0, source: 'positions' };
  const row = getDb().prepare('SELECT MAX(updated_at) AS updated_at FROM report_types WHERE report_id = ?').get(id);
  return {
    updatedAt: row?.updated_at || null,
    seedVersion: 0,
    source: 'positions',
  };
}

export function saveTypes(reportId, types, { source = 'api' } = {}) {
  const id = Number(reportId);
  if (!Number.isInteger(id) || id <= 0) throw new Error('reportId обязателен для типов');
  const db = getDb();
  const now = new Date().toISOString();
  const ins = db.prepare('INSERT INTO report_types(report_id, id, data_json, updated_at) VALUES (?, ?, ?, ?)');
  const tx = db.transaction((items) => {
    db.prepare('DELETE FROM report_types WHERE report_id = ?').run(id);
    for (const t of items) ins.run(id, t.id, JSON.stringify(t), now);
  });
  tx(types);
  log.info('типы отчёта сохранены', { reportId: id, count: types.length, source });
  return { updatedAt: now, count: types.length };
}

// ---- field union / batches ----------------------------------------------

/**
 * Объединение полей для getTable: coreFields + поля включённых типов + поля позиций.
 * `extraFields` — поля условий и формул позиций (их считает positions.mjs, чтобы не было цикла импортов).
 */
export function computeFieldUnion(types, meta, extraFields = []) {
  const set = new Set();
  const add = (f) => {
    if (!f) return;
    const s = String(f).trim();
    if (!s || BASE_COLUMN_SET.has(s)) return;
    set.add(s);
  };

  if (Array.isArray(meta.coreFields) && meta.coreFields.length) {
    for (const f of meta.coreFields) add(f);
  } else {
    for (const f of meta.showFields || []) add(f);
    if (meta.showFields) for (const f of EXTRA_SHOW_FIELDS) add(f);
  }
  if (Array.isArray(meta.classificationFields)) for (const f of meta.classificationFields) add(f);
  if (Array.isArray(meta.quantityFields)) for (const f of meta.quantityFields) add(f);
  if (Array.isArray(meta.contextFields)) for (const f of meta.contextFields) add(f);
  for (const f of extraFields || []) add(f);

  const enabled = types.filter((t) => t.enabled !== false);
  for (const t of enabled) {
    for (const f of t.fields || []) add(f);
    for (const key of Object.keys(t.match || {})) add(meta.matchFields?.[key]);
    for (const f of meta.measureFields?.[t.measure] || []) add(f);
  }

  const fields = [...set];
  const batches = [];
  for (let i = 0; i < fields.length; i += HTTP.batchSize) batches.push(fields.slice(i, i + HTTP.batchSize));
  return { fields, batches };
}

/** Context fields are displayed as separate element columns (building/floor), not as type params. */
const CONTEXT_SKIP = new Set([BUILDING_FIELD, FLOOR_FIELD, 'Pars.KS_Описание', "Pars['KS_Подземная часть (0 или 1)']"]);

/** Columns shown in /api/report/elements: only fields of the selected types (+ labels). */
export function columnsForTypes(types, meta) {
  const cols = new Map();
  for (const t of types) {
    for (const f of t.fields || []) {
      if (CONTEXT_SKIP.has(f)) continue;
      if (!cols.has(f)) cols.set(f, { key: f, label: fieldLabel(f), unit: FIELD_UNITS[f] || '' });
    }
  }
  return [...cols.values()];
}

export function typesSummary(types) {
  const enabled = types.filter((t) => t.enabled !== false);
  const paths = new Set(types.map((t) => t.pathId));
  const groups = new Map();
  for (const t of types) {
    const g = groups.get(t.group) || { id: t.group, label: t.group, typeCount: 0, groupNumeric: t.groupNumeric };
    g.typeCount += 1;
    groups.set(t.group, g);
  }
  const orderedGroups = [...groups.values()].sort((a, b) => (a.groupNumeric ?? 0) - (b.groupNumeric ?? 0) || String(a.label).localeCompare(String(b.label), 'ru'));
  return { count: types.length, enabled: enabled.length, paths: paths.size, groups: orderedGroups };
}
