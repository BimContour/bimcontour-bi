// Внешний источник довносов — сервис «Квартальный расчет» (http://127.0.0.1:8770/).
//
// Ответы внешнего сервиса:
//   GET /api/calculations        → { calculations: [{ calculationId, version, project, date,
//                                    author, modifiedAt, includeInSummary, tepCount, adjustmentCount }] }
//   GET /api/calculation?id=...  → { ok, calculationId, version, project, date, author,
//                                    includeInSummary, rows: [...] }
//
// Строки расчёта:
//   RowType = "ТЭП"       — показатель листа ТЭП: «Номер корпуса», «Статья BIM», «Значение».
//                            Код позиции отчёта — «ТЭП|<Статья BIM>» (у вертикального транспорта
//                            и благоустройства коды совпадают с «КЛЮЧИ», они приходят как
//                            «Допрасчет» и попадают в общую карту довносов).
//   RowType = "Допрасчет" — ручная корректировка BIM: «Номер корпуса», «КЛЮЧИ», «Значение»
//                            → settings-подобная карта довносов `{ [building]: { [pathId]: number } }`.
//
// Всё приводится к картам по корпусам: `{ [building]: { [code]: number } }`, ключ `''` —
// значение без корпуса («Весь объект»).
import { EXTERNAL_DOVNOS_URL } from './config.mjs';
import { createLogger } from './log.mjs';

const log = createLogger('external-dovnos');

const LIST_CACHE_TTL_MS = 60_000;
const CALC_CACHE_TTL_MS = 5_000;
const REQUEST_TIMEOUT_MS = 20_000;

function baseUrl(override = '') {
  const raw = override || process.env.BIMCONTOUR_BI_DOVNOS_URL || EXTERNAL_DOVNOS_URL || 'http://127.0.0.1:8770/';
  return String(raw).trim().replace(/\/+$/, '');
}

const listCache = new Map();
const calcCache = new Map();

function textOf(value) {
  return value === null || value === undefined ? '' : String(value).trim();
}

function numberOf(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const text = textOf(value).replace(/\s+/g, '').replace(',', '.');
  if (!text) return null;
  const parsed = Number(text);
  return Number.isFinite(parsed) ? parsed : null;
}

const round3 = (value) => Math.round(Number(value) * 1000) / 1000;

function addValue(map, scope, code, value) {
  if (!code || !Number.isFinite(value) || !value) return;
  if (!map[scope]) map[scope] = {};
  map[scope][code] = round3((Number(map[scope][code]) || 0) + value);
  if (!map[scope][code]) delete map[scope][code];
  if (!Object.keys(map[scope]).length) delete map[scope];
}

function sortedScopes(map) {
  const result = {};
  for (const scope of Object.keys(map).sort((a, b) => a.localeCompare(b, 'ru'))) {
    const values = {};
    for (const code of Object.keys(map[scope]).sort((a, b) => a.localeCompare(b, 'ru'))) {
      values[code] = map[scope][code];
    }
    result[scope] = values;
  }
  return result;
}

/**
 * Преобразовать расчёт внешнего сервиса в карты довносов и ТЭП.
 * Чистая функция (используется и в тестах): не ходит в сеть.
 */
export function mapExternalCalculation(calculation) {
  const rows = Array.isArray(calculation?.rows) ? calculation.rows : [];
  const dovnos = {};
  const tep = {};
  let tepRows = 0;
  let adjustmentRows = 0;

  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const type = textOf(row.RowType ?? row.rowType);
    const building = textOf(row['Номер корпуса'] ?? row.building);
    const scope = !building || building.toLowerCase() === 'весь объект' ? '' : building;
    const value = numberOf(row['Значение'] ?? row.value);
    if (value === null || value === 0) continue;

    if (type === 'Допрасчет') {
      const code = textOf(row['КЛЮЧИ'] ?? row.key);
      if (!code) continue;
      addValue(dovnos, scope, code, value);
      adjustmentRows += 1;
    } else if (type === 'ТЭП') {
      const bim = textOf(row['Статья BIM'] ?? row.bim);
      const code = bim ? `ТЭП|${bim}` : textOf(row['КЛЮЧИ'] ?? row.key);
      if (!code) continue;
      addValue(tep, scope, code, value);
      tepRows += 1;
    }
  }

  return {
    calculationId: textOf(calculation?.calculationId),
    version: Number(calculation?.version) || null,
    project: textOf(calculation?.project),
    date: textOf(calculation?.date),
    author: textOf(calculation?.author),
    includeInSummary: Boolean(calculation?.includeInSummary),
    dovnos: sortedScopes(dovnos),
    tep: sortedScopes(tep),
    counts: { rows: rows.length, tepRows, adjustmentRows },
  };
}

async function requestJson(url, { timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { signal: controller.signal, cache: 'no-store' });
    const text = await response.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    if (!response.ok) {
      const reason = data?.error ? `: ${data.error}` : '';
      throw new Error(`HTTP ${response.status}${reason}`);
    }
    if (!data || typeof data !== 'object') throw new Error('некорректный ответ JSON');
    if (data.ok === false) throw new Error(textOf(data.error) || 'ошибка внешнего сервиса');
    return data;
  } catch (error) {
    if (error?.name === 'AbortError') throw new Error(`таймаут запроса (${Math.round(timeoutMs / 1000)} с)`);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function cachedValue(cache, key, ttlMs, { refresh = false } = {}, loader) {
  const existing = cache.get(key);
  const now = Date.now();
  if (!refresh && existing) {
    if (existing.promise) return existing.promise;
    if (now - existing.at < ttlMs) return existing.value;
  }
  const promise = (async () => loader())();
  cache.set(key, { at: now, value: null, promise });
  try {
    const value = await promise;
    cache.set(key, { at: Date.now(), value, promise: null });
    return value;
  } catch (error) {
    if (cache.get(key)?.promise === promise) cache.delete(key);
    throw error;
  }
}

/** Список расчётов внешнего сервиса (с кэшем, чтобы не читать сетевой диск на каждый запрос). */
export async function listExternalCalculations({ refresh = false, baseUrl: override = '' } = {}) {
  const base = baseUrl(override);
  const key = base;
  return cachedValue(listCache, key, LIST_CACHE_TTL_MS, { refresh }, async () => {
    const data = await requestJson(`${base}/api/calculations`);
    const list = Array.isArray(data.calculations) ? data.calculations : [];
    return list
      .filter((item) => item && item.calculationId)
      .sort((a, b) => String(b.modifiedAt || '').localeCompare(String(a.modifiedAt || '')));
  });
}

export async function getExternalCalculation(calculationId, { refresh = false, baseUrl: override = '' } = {}) {
  const id = textOf(calculationId);
  if (!id) throw new Error('не указан идентификатор расчёта');
  const base = baseUrl(override);
  const key = `${base}\u0000${id}`;
  return cachedValue(calcCache, key, CALC_CACHE_TTL_MS, { refresh }, async () => {
    const data = await requestJson(`${base}/api/calculation?id=${encodeURIComponent(id)}`);
    return { ...data, calculationId: textOf(data.calculationId) || id };
  });
}

/** Идентификатор расчёта по умолчанию: совпадение имени отчёта с проектом, иначе последний с данными. */
export function pickExternalCalculation(list, reportName = '') {
  const items = Array.isArray(list) ? list : [];
  const name = textOf(reportName).toLowerCase();
  if (name) {
    const matched = items.find((item) => textOf(item.project).toLowerCase() === name);
    if (matched) return matched;
  }
  const withData = items.find(
    (item) => (Number(item.tepCount) || 0) + (Number(item.adjustmentCount) || 0) > 0,
  );
  return withData || items[0] || null;
}

/**
 * Загрузить и преобразовать внешний расчёт отчёта.
 * calculationId пустой → берётся расчёт по имени отчёта/последний из списка.
 */
export async function resolveExternalCalculation({
  calculationId = '',
  reportName = '',
  refresh = false,
  baseUrl: override = '',
} = {}) {
  const base = baseUrl(override);
  const id = textOf(calculationId);
  let listed = null;
  if (!id) {
    const list = await listExternalCalculations({ refresh, baseUrl: base });
    listed = pickExternalCalculation(list, reportName);
    if (!listed?.calculationId) throw new Error('внешний сервис не вернул расчётов');
  }
  const resolvedId = id || textOf(listed.calculationId);
  const calculation = await getExternalCalculation(resolvedId, { refresh, baseUrl: base });
  const mapped = mapExternalCalculation(calculation);
  if (!mapped.calculationId) mapped.calculationId = resolvedId;
  if (!mapped.project && listed?.project) mapped.project = textOf(listed.project);
  log.debug?.('внешний расчёт загружен', {
    calculationId: mapped.calculationId,
    version: mapped.version,
    project: mapped.project,
    ...mapped.counts,
  });
  return mapped;
}
