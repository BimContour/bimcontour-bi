// Legacy matching helpers and numeric/text coercion shared with synchronization.
import { createLogger } from './log.mjs';

const log = createLogger('matcher');

/** Parse a Tangl value (string/number/null) into a finite number or null. */
export function toNumber(raw) {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (typeof raw === 'boolean') return raw ? 1 : 0;
  if (typeof raw !== 'string') return null;
  let s = raw.trim();
  if (!s) return null;
  s = s.replace(/\u00a0/g, '').replace(/\s+/g, '');
  // Tangl returns decimal numbers as strings, may use comma as decimal separator.
  if (s.includes(',') && !s.includes('.')) s = s.replace(',', '.');
  else s = s.replace(/,/g, '');
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** Normalize a Tangl value to a trimmed string or null. */
export function toText(raw) {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'object') return null;
  const s = String(raw).trim();
  return s === '' ? null : s;
}

function normalizeExpected(v) {
  const num = toNumber(v);
  const text = toText(v);
  return { num, text: text === null ? null : text.toLowerCase() };
}

/**
 * Pre-compile types for fast per-element matching.
 * Returns { compiled, matchFields } where compiled = [{ type, makeContext }…] style
 * and matchFields = unique Tangl field names used by match rules.
 */
export function compileTypes(types, meta) {
  const compiled = [];
  const matchFields = new Set();
  for (const type of types) {
    if (type.enabled === false) continue;
    if (!meta.measureFields?.[type.measure]) {
      log.warn(`тип ${type.id}: неизвестный measure «${type.measure}», пропущен`);
      continue;
    }
    const matchPairs = [];
    for (const [key, expected] of Object.entries(type.match || {})) {
      const field = meta.matchFields?.[key];
      if (!field) continue;
      const norm = normalizeExpected(expected);
      matchPairs.push({ field, isNum: norm.num !== null, num: norm.num, text: norm.text });
      matchFields.add(field);
    }
    compiled.push({ type, measureType: type.measure, matchPairs });
  }
  return { compiled, matchFields: [...matchFields] };
}

/** Precompute normalized match values for one row (cheap: a few fields per row). */
export function buildRowContext(row, matchFields) {
  const ctx = Object.create(null);
  for (const field of matchFields) {
    const raw = row[field];
    ctx[field] = { num: toNumber(raw), text: toText(raw) };
  }
  return ctx;
}

/** Match one element (pre-normalized context) against one compiled type. */
export function matches(compiledType, ctx) {
  for (const pair of compiledType.matchPairs) {
    const val = ctx[pair.field];
    if (!val) return false;
    if (pair.isNum) {
      if (val.num === null || val.num !== pair.num) return false;
    } else {
      if (val.text === null || val.text.toLowerCase() !== pair.text) return false;
    }
  }
  return true;
}

/** Compute the measure of an element for a type (DESIGN.md formulas). */
export function computeMeasure(type, row) {
  switch (type.measure) {
    case 'Площадь':
      return toNumber(row['Pars.Площадь']);
    case 'Объем':
      return toNumber(row['Pars.Объем']);
    case 'Длина':
      return toNumber(row['Pars.Длина']);
    case 'Объем стены в 1 вен.': {
      const thickness = toNumber(row['Pars.Тип.Pars.Толщина']);
      const length = toNumber(row['Pars.Длина']);
      if (thickness === null || length === null) return null;
      return (thickness * length * 0.3) / 1e6;
    }
    case 'Объем лестниц':
      return toNumber(row['Materials.0.Volume']);
    case 'Вес МК': {
      const length = toNumber(row['Pars.Длина']);
      const mass = toNumber(row["Pars.Тип.Pars['KS_Масса погонного метра']"]);
      if (length === null || mass === null) return null;
      return (length * mass) / 1e6 * 1.2;
    }
    case 'Количество':
      return 1;
    case 'Площадь развертки': {
      const length = toNumber(row['Pars.Длина']);
      const perimeter = toNumber(row["Pars.Тип.Pars.Профиль.Pars.KS_Периметр"]);
      if (length === null || perimeter === null) return null;
      return (length * perimeter) / 1e6;
    }
    case 'Площадь ограждения': {
      const length = toNumber(row['Pars.Длина']);
      const top = toNumber(row['Boundings.Top']);
      const bottom = toNumber(row['Boundings.Bottom']);
      if (length === null || top === null || bottom === null) return null;
      return (length * (top - bottom)) / 1e6;
    }
    case 'Площадь окон': {
      const top = toNumber(row['Boundings.Top']);
      const bottom = toNumber(row['Boundings.Bottom']);
      const width = toNumber(row['Pars.Ширина']);
      if (top === null || bottom === null || width === null) return null;
      return ((top - bottom) * width) / 1e6;
    }
    case 'Метрика':
      return null;
    default:
      return null;
  }
}

/**
 * Derive matches for all elements, streaming match rows in batches.
 * emit(batch) is called for each batch of match rows (plain objects).
 * Returns { matchRows, matchedElements }.
 */
export function deriveMatches(elements, compiled, {
  matchFields,
  batchSize = 2000,
  onProgress,
  emit,
} = {}) {
  let matchedElements = 0;
  let matchRows = 0;
  let batch = [];
  let lastProgress = 0;
  const total = elements.length;
  const buildingField = "Pars['KS_Номер корпуса']";

  for (let i = 0; i < total; i++) {
    const row = elements[i];
    const ctx = buildRowContext(row, matchFields);
    for (const ct of compiled) {
      if (!matches(ct, ctx)) continue;
      const measure = computeMeasure(ct.type, row);
      matchedElements++;
      matchRows++;
      batch.push({
        guid: row.Guid,
        typeId: ct.type.id,
        articleKey: ct.type.articleKey,
        pathId: ct.type.pathId,
        measure,
        unit: ct.type.unit,
        groupLabel: ct.type.group,
        p1: ct.type.path?.[1] ?? null,
        p2: ct.type.path?.[2] ?? null,
        leafLabel: ct.type.path?.[3] ?? ct.type.name,
        building: toText(row[buildingField]),
      });
      if (batch.length >= batchSize) {
        emit(batch);
        batch = [];
      }
    }
    if (onProgress && (i + 1 - lastProgress >= 5000 || i + 1 === total)) {
      lastProgress = i + 1;
      onProgress({ done: i + 1, total, matchedElements, matchRows });
    }
  }
  if (batch.length) emit(batch);
  return { matchRows, matchedElements };
}
