// Lazy cache of static semantic reference JSONs (server/seed/semantic/*.json).
// Files are read once per process; the shapes are described in .tmp/detail-pages-contract.md.
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, SEMANTIC_DIR } from '../config.mjs';
import { createLogger } from '../log.mjs';

const log = createLogger('semantic-ref');
const cache = new Map();

/** Load a reference JSON lazily (cached). Returns null on failure. */
export function getRef(name, localPath = null) {
  if (cache.has(name)) return cache.get(name);
  let data = null;
  try {
    let text;
    if (localPath) {
      try {
        text = fs.readFileSync(localPath, 'utf8');
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
    data = JSON.parse(text ?? fs.readFileSync(path.join(SEMANTIC_DIR, name), 'utf8'));
  } catch (error) {
    log.warn('справочник не загружен', { name, dir: SEMANTIC_DIR, error: error.message });
    data = null;
  }
  cache.set(name, data);
  return data;
}

/** For tests/dev: drop cached reference JSONs so the next call rereads files. */
export function resetReferenceCache() {
  cache.clear();
}

/** Список корпусов в порядке Справочник_Корпусы (пустой массив, если файла нет). */
export function buildingsList() {
  const data = getRef('buildings.json');
  return Array.isArray(data?.rows) ? data.rows.map((row) => String(row)) : [];
}

/** Строки «Расход арматуры_шаблон»: [{ article, color, rate }]. */
export function rebarRatesList() {
  const data = getRef('rebar-rates.json');
  return Array.isArray(data?.rows) ? data.rows : [];
}

/** Строки «Цвет_Помещения»: [{ purpose, color }]. */
export function roomColorsList() {
  const data = getRef('room-colors.json');
  return Array.isArray(data?.rows) ? data.rows : [];
}

/** Строки «Цвет_Двери»: [{ type, color }]. */
export function doorColorsList() {
  const data = getRef('door-colors.json');
  return Array.isArray(data?.rows) ? data.rows : [];
}

/** Строки «Легенда»: [{ masonry, color, room }]. */
export function legendList() {
  const data = getRef('legend.json');
  return Array.isArray(data?.rows) ? data.rows : [];
}

/** Таблица Меппинг_Фасады_Табула (как в Excel): { columns, rows }. */
export function facadeMappingRaw() {
  const name = 'facade-mapping.json';
  const data = getRef(name, path.join(DATA_DIR, 'ref', name));
  return {
    columns: Array.isArray(data?.columns) ? data.columns : [],
    rows: Array.isArray(data?.rows) ? data.rows : [],
  };
}

export const ROOM_COLOR_DEFAULT = '#D9D9D9';

/** Нормализация ключа назначения/типа (trim + lower), как в TMDL SVG_Цвет. */
export function refKey(value) {
  return value === null || value === undefined ? '' : String(value).trim().toLowerCase();
}

export function roomColorMap() {
  const map = new Map();
  for (const row of roomColorsList()) {
    const key = refKey(row?.purpose);
    const color = String(row?.color ?? '').trim();
    if (key && color && !map.has(key)) map.set(key, color);
  }
  return map;
}

export function doorColorMap() {
  const map = new Map();
  for (const row of doorColorsList()) {
    const key = refKey(row?.type);
    if (key && !map.has(key)) map.set(key, String(row?.color ?? '').trim() || null);
  }
  return map;
}

/** Цвет по назначению. Для новых названий возвращаем одинаковый цвет во всех отчётах. */
export function roomColor(department, colors = null) {
  const map = colors || roomColorMap();
  const key = refKey(department);
  if (!key || key === '—' || key === '-') return ROOM_COLOR_DEFAULT;
  if (map.has(key)) return map.get(key);
  let hash = 2166136261;
  for (const char of key) hash = Math.imul(hash ^ char.codePointAt(0), 16777619) >>> 0;
  return `hsl(${hash % 360}, ${55 + (hash >>> 10) % 18}%, ${40 + (hash >>> 18) % 12}%)`;
}

/** Цвет двери по door type: по словарю, иначе null. */
export function doorColor(doorType, colors = null) {
  const map = colors || doorColorMap();
  const key = refKey(doorType);
  return (key && map.get(key)) || null;
}

/** Ставка арматуры по статье: { article, color, rate }. */
export function rebarRateMap() {
  const map = new Map();
  for (const row of rebarRatesList()) {
    const key = String(row?.article ?? '').trim();
    if (!key) continue;
    const rate = row?.rate === null || row?.rate === undefined || row?.rate === ''
      ? null
      : Number(row.rate);
    map.set(key, {
      article: key,
      color: row?.color ?? null,
      rate: Number.isFinite(rate) ? rate : null,
    });
  }
  return map;
}
