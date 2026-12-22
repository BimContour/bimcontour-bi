// Серверный кэш вычисляемых данных отчёта и версия его исходных данных (dataVersion).
//
// dataVersion — непрозрачная строка (sha1 от детерминированного JSON) снимка
// исходных данных отчёта: строки отчёта, довносы из settings, позиции, типы,
// снимок наборов (report_sets JOIN sync_sets), подпись Revit CSV и подпись
// экспликации продукта (Excel). Меняется при пересчёте, изменении
// позиций/типов/довносов, смене снимка наборов, Revit CSV или экспликации;
// не меняется от фильтров/графики/имени отчёта и от новой синхронизации,
// пока снимок отчёта не обновлён («Обновить отчёт»).
//
// Кэш — in-memory LRU (процесс-память, без БД): ключ включает reportId +
// dataVersion + ключ запроса; при смене dataVersion отчёта его старые записи
// удаляются; лимиты ~64 МБ и ~128 записей; размер считается через
// JSON.stringify(value). Значения больше лимита не кэшируются. Ошибки
// чтения/записи кэша не должны ломать запрос.
//
// ВАЖНО: модуль не импортирует reports.mjs/report.mjs — иначе цикл импортов.
// Разрешены только db.mjs, node:crypto, report-sources.mjs, semantic/revit-csv.mjs
// и semantic/product-explication.mjs.
import { createHash } from 'node:crypto';
import * as db from './db.mjs';
import { getReportProductExplicationPath, getReportRevitDir } from './report-sources.mjs';
import { revitDataSignature } from './semantic/revit-csv.mjs';
import { productExplicationSignature } from './semantic/product-explication.mjs';

/** Версия схемы хэша: увеличивать при изменении состава данных в dataVersion. */
const DATA_VERSION_SCHEMA = 5;

/** Лимиты серверного кэша. */
const CACHE_MAX_BYTES = 64 * 1024 * 1024;
const CACHE_MAX_ENTRIES = 128;

/**
 * @typedef {{ reportId: string, dataVersion: string, size: number, value: any }} CacheEntry
 */

/** @type {Map<string, CacheEntry>} */
const cache = new Map();
/** Последняя известная dataVersion каждого отчёта — для удаления устаревших записей. */
const reportVersions = new Map();
let cacheBytes = 0;

// ---------------------------------------------------------------------------
// dataVersion
// ---------------------------------------------------------------------------

function parseSettings(raw) {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function dovnosNumber(raw) {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (typeof raw === 'string') {
    const normalized = raw.trim().replace(/\s/g, '').replace(',', '.');
    if (!normalized) return null;
    const value = Number(normalized);
    return Number.isFinite(value) ? value : null;
  }
  return null;
}

function roundDovnos(value) {
  return Math.round(value * 1000) / 1000;
}

/** Источник довносов так же, как reports.normalizeDovnosSource (без импорта reports). */
function versionDovnosSource(raw) {
  return String(raw ?? '').trim().toLowerCase() === 'external' ? 'external' : 'service';
}

function versionDovnosCalculationId(raw) {
  return String(raw ?? '').trim().slice(0, 120);
}

/**
 * Нормализовать карту довносов так же, как reports.normalizeDovnos (модуль
 * reports.mjs сюда импортировать нельзя из-за цикла): формат по корпусам
 * `{ [building]: { [pathId]: number } }`; плоская старая карта → корпус `''`.
 * Только непустые pathId (до 200 символов) и конечные числа, округление до
 * 3 знаков; нулевые отбрасываются. Ключи отсортированы, чтобы порядок ключей
 * в settings_json не влиял на версию.
 */
function versionDovnos(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const byScope = new Map();
  const add = (scope, rawPath, rawValue) => {
    const pathId = String(rawPath ?? '').trim();
    if (!pathId || pathId.length > 200) return;
    const value = dovnosNumber(rawValue);
    if (value === null || value === 0) return;
    const rounded = roundDovnos(value);
    if (!rounded) return;
    if (!byScope.has(scope)) byScope.set(scope, new Map());
    byScope.get(scope).set(pathId, rounded);
  };
  for (const [rawScope, rawValue] of Object.entries(source)) {
    if (rawValue && typeof rawValue === 'object' && !Array.isArray(rawValue)) {
      const scope = String(rawScope ?? '').trim();
      for (const [rawPath, pathValue] of Object.entries(rawValue)) add(scope, rawPath, pathValue);
    } else {
      add('', rawScope, rawValue);
    }
  }
  const result = {};
  for (const scope of [...byScope.keys()].sort()) {
    const paths = byScope.get(scope);
    result[scope] = {};
    for (const path of [...paths.keys()].sort()) result[scope][path] = paths.get(path);
  }
  return result;
}

/**
 * Версия исходных данных отчёта: sha1 от детерминированного JSON.
 * Включает только то, от чего зависят вычисляемые данные отчёта:
 *  - reports: report_id, type, recalculated_at, needs_recalc; нормализованные dovnos,
 *    источник довносов (dovnosSource) и выбранный внешний расчёт (dovnosCalculationId);
 *  - report_positions: id, data_json, updated_at (ORDER BY id);
 *  - report_types: id, data_json, updated_at (ORDER BY id);
 *  - report_sets JOIN sync_sets: параметры набора и даты (ORDER BY set_id);
 *  - подпись Revit CSV (ok|dir|name:mtime:size... / empty|dir / error|dir|...).
 * Настройки отображения (building/search/includeEmpty/viewer/sheetSettings),
 * имя отчёта и выбор моделей вне снимка не входят.
 */
export function reportDataVersion(reportId) {
  const id = Number(reportId);
  const d = db.getDb();

  const report = Number.isFinite(id)
    ? d.prepare(`SELECT report_id, type, recalculated_at, needs_recalc, settings_json
        FROM reports WHERE report_id = ?`).get(id) || null
    : null;
  const positions = Number.isFinite(id)
    ? d.prepare(`SELECT id, data_json, updated_at FROM report_positions
        WHERE report_id = ? ORDER BY id`).all(id)
    : [];
  const types = Number.isFinite(id)
    ? d.prepare(`SELECT id, data_json, updated_at FROM report_types
        WHERE report_id = ? ORDER BY id`).all(id)
    : [];
  const sets = Number.isFinite(id)
    ? d.prepare(`SELECT s.set_id, s.source, s.model_id, s.model_name, s.version_id,
          s.version_index, s.version_date, s.elements, s.fields, s.field_names_json,
          s.synced_at, rs.added_at AS report_added_at
        FROM report_sets rs
        JOIN sync_sets s ON s.set_id = rs.set_id
        WHERE rs.report_id = ?
        ORDER BY s.set_id`).all(id)
    : [];

  let revit = null;
  try {
    revit = revitDataSignature({ dir: getReportRevitDir(id) });
  } catch (error) {
    // Подпись CSV не должна ронять версию/запрос: фиксируем ошибку в данных хэша.
    revit = `error|${error?.code || error?.message || 'unknown'}`;
  }
  let productExplication = null;
  try {
    productExplication = productExplicationSignature({ path: getReportProductExplicationPath(id) });
  } catch (error) {
    productExplication = `error|${error?.code || error?.message || 'unknown'}`;
  }

  const payload = {
    schema: DATA_VERSION_SCHEMA,
    source: db.metaGet('active_source', 'tangl'),
    report: report
      ? {
          reportId: report.report_id,
          type: report.type,
          recalculatedAt: report.recalculated_at ?? null,
          needsRecalc: Number(report.needs_recalc) ? 1 : 0,
          dovnos: versionDovnos(parseSettings(report.settings_json).dovnos),
          dovnosSource: versionDovnosSource(parseSettings(report.settings_json).dovnosSource),
          dovnosCalculationId: versionDovnosCalculationId(
            parseSettings(report.settings_json).dovnosCalculationId,
          ),
        }
      : null,
    positions: positions.map((row) => ({
      id: row.id,
      dataJson: row.data_json,
      updatedAt: row.updated_at ?? null,
    })),
    types: types.map((row) => ({
      id: row.id,
      dataJson: row.data_json,
      updatedAt: row.updated_at ?? null,
    })),
    sets: sets.map((row) => ({
      setId: row.set_id,
      source: row.source,
      modelId: row.model_id ?? null,
      modelName: row.model_name ?? null,
      versionId: row.version_id,
      versionIndex: row.version_index ?? null,
      versionDate: row.version_date ?? null,
      elements: row.elements,
      fields: row.fields,
      fieldNamesJson: row.field_names_json ?? null,
      syncedAt: row.synced_at ?? null,
      addedAt: row.report_added_at ?? null,
    })),
    revit,
    productExplication,
  };

  return createHash('sha1').update(JSON.stringify(payload)).digest('hex');
}

// ---------------------------------------------------------------------------
// In-memory LRU cache
// ---------------------------------------------------------------------------

function dropReportEntries(reportKey) {
  for (const [cacheKey, entry] of cache) {
    if (entry.reportId !== reportKey) continue;
    cache.delete(cacheKey);
    cacheBytes -= entry.size;
  }
  if (cacheBytes < 0) cacheBytes = 0;
}

function evictOverflow() {
  while (cache.size > CACHE_MAX_ENTRIES || cacheBytes > CACHE_MAX_BYTES) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey === undefined) break;
    const oldest = cache.get(oldestKey);
    cache.delete(oldestKey);
    cacheBytes -= oldest?.size || 0;
  }
  if (cacheBytes < 0) cacheBytes = 0;
}

/** Положить значение в кэш; любые ошибки (сериализация, лимит) не ломают запрос. */
function storeValue(cacheKey, reportKey, dataVersion, value) {
  try {
    const serialized = JSON.stringify(value);
    if (serialized === undefined) return; // undefined/function/symbol не сериализуются — не кэшируем
    const size = Buffer.byteLength(serialized, 'utf8');
    if (size > CACHE_MAX_BYTES) return; // слишком большое значение не кэшируем
    const existing = cache.get(cacheKey);
    if (existing) {
      cache.delete(cacheKey);
      cacheBytes -= existing.size;
    }
    cache.set(cacheKey, { reportId: reportKey, dataVersion, size, value });
    cacheBytes += size;
    evictOverflow();
  } catch {
    /* ошибки кэша не должны ломать запрос */
  }
}

/**
 * Получить значение из кэша или вычислить его.
 *
 * @param {{ reportId: number|string, key: string, compute: () => any }} params
 * @returns {{ dataVersion: string, cached: boolean, value: any } | Promise<{ dataVersion: string, cached: boolean, value: any }>}
 *   Синхронный результат для синхронного compute; если compute вернул Promise —
 *   возвращается Promise. Ошибки compute не кэшируются.
 */
export function withReportCache({ reportId, key, compute } = {}) {
  if (typeof compute !== 'function') {
    throw new TypeError('withReportCache: compute должен быть функцией');
  }
  const dataVersion = reportDataVersion(reportId);
  const reportKey = String(Number(reportId));
  if (reportVersions.get(reportKey) !== dataVersion) {
    // Данные отчёта изменились (или отчёт встретился впервые) — старые записи
    // этого отчёта больше не соответствуют актуальной dataVersion.
    reportVersions.set(reportKey, dataVersion);
    try { dropReportEntries(reportKey); } catch { /* ignore */ }
  }
  const cacheKey = `${reportKey}\u0001${dataVersion}\u0001${String(key ?? '')}`;

  try {
    const hit = cache.get(cacheKey);
    if (hit) {
      // LRU: свежий доступ переносит запись в конец очереди вытеснения.
      cache.delete(cacheKey);
      cache.set(cacheKey, hit);
      return { dataVersion, cached: true, value: hit.value };
    }
  } catch {
    /* ошибки чтения кэша не должны ломать запрос */
  }

  const value = compute(); // ошибки compute пробрасываются и не кэшируются
  if (value && typeof value.then === 'function') {
    return Promise.resolve(value).then((resolved) => {
      storeValue(cacheKey, reportKey, dataVersion, resolved);
      return { dataVersion, cached: false, value: resolved };
    });
  }
  storeValue(cacheKey, reportKey, dataVersion, value);
  return { dataVersion, cached: false, value };
}

/** Очистить серверный кэш (тесты/dev). */
export function clearReportCache() {
  cache.clear();
  reportVersions.clear();
  cacheBytes = 0;
}

/** Диагностика кэша (тесты/dev). */
export function reportCacheStats() {
  return {
    entries: cache.size,
    bytes: cacheBytes,
    maxEntries: CACHE_MAX_ENTRIES,
    maxBytes: CACHE_MAX_BYTES,
    reports: reportVersions.size,
  };
}
