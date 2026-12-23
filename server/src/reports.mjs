// Хранилище отчётов (v3): реестр, настройки, снимок наборов данных и модели отчёта.
//
// Каждый отчёт полностью независим: у него свои позиции (report_positions), типы
// (report_types), снимок наборов (report_sets) и совпадения (report_matches).
// Старые глобальные таблицы positions/types/element_matches используются только
// один раз при миграции в первый отчёт «Бюджетный отчёт».
import * as db from './db.mjs';
import { ApiError, badRequest, notFound } from './errors.mjs';
import { createLogger } from './log.mjs';
import { slugify } from './seeds.mjs';
import { reportDataVersion } from './report-cache.mjs';
import { copyReportDataSources } from './report-sources.mjs';

const log = createLogger('reports');

export const REPORT_TYPE_BUDGET = 'budget';
export const DEFAULT_REPORT_NAME = 'Бюджетный отчёт';

/** Листы бюджетного отчёта: каждый лист — отдельная страница и отдельный список позиций. */
export const GENERAL_SHEET_ID = 'general';
/** Лист «ТЭП»: ручные метрики (площадь ГПЗУ, периметр, вертикальный транспорт и т.п.). */
export const TEP_SHEET_ID = 'tep';
/** Лист «Сопоставление помещений»: экспликация продукта и помещения BIM-модели. */
export const COMPARISON_SHEET_ID = 'comparison';
export const DEFAULT_REPORT_SHEETS = Object.freeze([
  { id: GENERAL_SHEET_ID, name: 'Общее', order: 0 },
  { id: 'monolith', name: 'Монолит', order: 1 },
  { id: 'facade', name: 'Фасад', order: 2 },
  { id: 'doors', name: 'Двери', order: 3 },
  { id: 'premises', name: 'Помещения', order: 4 },
  { id: COMPARISON_SHEET_ID, name: 'Сопоставление помещений', order: 5 },
  { id: TEP_SHEET_ID, name: 'ТЭП', order: 6 },
]);

/** Минимальный базовый формат нового типа: всегда есть лист «Общее». */
const GENERAL_ONLY_SHEETS = Object.freeze([{ id: GENERAL_SHEET_ID, name: 'Общее', order: 0 }]);
const POSITION_PAGE_IDS = new Set(['monolith', 'facade', 'doors', 'premises']);

/**
 * Базовые форматы отчётов по типам. Пустой отчёт создаётся по формату своего типа:
 * лист «Общее» обязателен, остальные листы задают стартовую структуру страницы.
 * Позиции/совпадения пустые — их наполняют в конструкторе.
 * `budget` сохраняет привычные пять листов; у «Коллизий» и «АИ» пока минимальный формат,
 * который расширяется здесь же, без изменений клиента.
 */
export const REPORT_TYPE_TEMPLATES = Object.freeze({
  budget: Object.freeze({ label: 'Бюджетный', sheets: DEFAULT_REPORT_SHEETS }),
  collisions: Object.freeze({ label: 'Коллизии', sheets: GENERAL_ONLY_SHEETS }),
  ai: Object.freeze({ label: 'АИ', sheets: GENERAL_ONLY_SHEETS }),
});
export const REPORT_TYPE_KEYS = Object.freeze(Object.keys(REPORT_TYPE_TEMPLATES));
export const REPORT_TYPE_LABELS = Object.freeze(
  Object.fromEntries(REPORT_TYPE_KEYS.map((type) => [type, REPORT_TYPE_TEMPLATES[type].label])),
);

/** Поддерживаемые типы и их базовые форматы — для выбора типа при создании пустого отчёта. */
export function reportTypeOptions() {
  return REPORT_TYPE_KEYS.map((value) => ({
    value,
    label: REPORT_TYPE_TEMPLATES[value].label,
    sheets: REPORT_TYPE_TEMPLATES[value].sheets.map((sheet) => sheet.name),
  }));
}

export const DEFAULT_REPORT_SETTINGS = Object.freeze({
  building: '',
  includeEmpty: false,
  search: '',
  viewer: {},
  models: [],
  dovnos: {},
  // Источник довносов: настройки этого сервиса или внешний сервис допрасчётов.
  dovnosSource: 'service',
  // Конкретный расчёт внешнего сервиса; пусто — последний расчёт (или совпадение по имени отчёта).
  dovnosCalculationId: '',
});

const nowIso = () => new Date().toISOString();

/** Источник довносов отчёта: `service` — этот сервис, `external` — внешний. */
export function normalizeDovnosSource(raw) {
  return String(raw ?? '').trim().toLowerCase() === 'external' ? 'external' : 'service';
}

/** Идентификатор внешнего расчёта (строка до 120 символов); пусто — выбирать автоматически. */
export function normalizeDovnosCalculationId(raw) {
  return String(raw ?? '').trim().slice(0, 120);
}

function parseJson(text, fallback) {
  if (!text) return fallback;
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

/**
 * Ручные корректировки BIM («Довнос») по статьям отчёта:
 * `{ [building]: { [pathId]: number } }`; ключ `''` — общие корректировки без корпуса
 * (ТЭП и старые отчёты с плоской картой `{ [pathId]: number }`).
 * Итог по статье = BIM модели + довнос (довнос может быть отрицательным).
 */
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

function normalizeDovnosValues(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const result = {};
  for (const [rawPath, rawValue] of Object.entries(source)) {
    const pathId = String(rawPath ?? '').trim();
    if (!pathId || pathId.length > 200) continue;
    const value = dovnosNumber(rawValue);
    if (value === null || value === 0) continue;
    const rounded = roundDovnos(value);
    if (!rounded) continue;
    result[pathId] = rounded;
  }
  return result;
}

/** Нормализовать карту довносов в формат по корпусам; плоская старая карта → корпус `''`. */
export function normalizeDovnos(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const result = {};
  for (const [rawScope, rawValue] of Object.entries(source)) {
    if (rawValue && typeof rawValue === 'object' && !Array.isArray(rawValue)) {
      const scope = String(rawScope ?? '').trim();
      const values = normalizeDovnosValues(rawValue);
      if (Object.keys(values).length) result[scope] = { ...(result[scope] || {}), ...values };
    } else {
      // Старый формат `{ [pathId]: number }` — считаем корректировкой без корпуса.
      const pathId = String(rawScope ?? '').trim();
      if (!pathId || pathId.length > 200) continue;
      const value = dovnosNumber(rawValue);
      if (value === null || value === 0) continue;
      const rounded = roundDovnos(value);
      if (!rounded) continue;
      if (!result['']) result[''] = {};
      result[''][pathId] = rounded;
    }
  }
  return result;
}

/**
 * Слить патч довносов с текущей картой. Значение `0`/`null`/пустая строка удаляет
 * корректировку; некорректное значение игнорируется (не стирает сохранённое).
 */
function mergeDovnos(current, patch) {
  const result = normalizeDovnos(current);
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return result;
  const mergeValues = (scope, values) => {
    let target = result[scope] ? { ...result[scope] } : {};
    const touched = [];
    for (const [rawPath, rawValue] of Object.entries(values)) {
      const pathId = String(rawPath ?? '').trim();
      if (!pathId || pathId.length > 200) continue;
      if (rawValue === null || rawValue === '') {
        delete target[pathId];
        touched.push(pathId);
        continue;
      }
      const value = dovnosNumber(rawValue);
      if (value === null) continue;
      if (value === 0) delete target[pathId];
      else target[pathId] = roundDovnos(value);
      touched.push(pathId);
    }
    if (Object.keys(target).length) result[scope] = target;
    else delete result[scope];
    // Изменение довноса в корпусе переносит старый общий довнос этого pathId в корпус.
    if (scope !== '' && touched.length && result['']) {
      for (const pathId of touched) delete result[''][pathId];
      if (!Object.keys(result['']).length) delete result[''];
    }
  };
  for (const [rawScope, rawValue] of Object.entries(patch)) {
    if (rawValue && typeof rawValue === 'object' && !Array.isArray(rawValue)) {
      mergeValues(String(rawScope ?? '').trim(), rawValue);
    } else {
      // Старый плоский патч `{ [pathId]: number }` — в корпус `''`.
      const pathId = String(rawScope ?? '').trim();
      if (!pathId || pathId.length > 200) continue;
      mergeValues('', { [pathId]: rawValue });
    }
  }
  return result;
}

/** Карта довносов отчёта (для агрегата матрицы). */
export function getReportDovnos(reportId) {
  const row = getReportRow(reportId);
  if (!row) return {};
  return normalizeDovnos(parseJson(row.settings_json, {})?.dovnos);
}

const SHEET_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

function defaultSheetSettings(sheetId = '') {
  return {
    building: '',
    // На листе «ТЭП» позиции заполняются вручную довносами — пустые строки
    // должны быть видны сразу, чтобы в них можно было ввести значение.
    includeEmpty: sheetId === TEP_SHEET_ID,
    search: '',
    viewer: {},
  };
}

function normalizeSheetSettings(raw, fallback = null) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const base = fallback || defaultSheetSettings();
  return {
    building: String(source.building ?? base.building ?? '').trim(),
    includeEmpty: Boolean(source.includeEmpty ?? base.includeEmpty ?? false),
    search: String(source.search ?? base.search ?? ''),
    viewer: source.viewer && typeof source.viewer === 'object' && !Array.isArray(source.viewer)
      ? { ...(base.viewer || {}), ...source.viewer }
      : { ...(base.viewer || {}) },
  };
}

/**
 * Листы отчёта: массив `{id,name,order}`. `general` («Общее») существует всегда.
 * Если ключа `sheets` нет (старые отчёты), подставляются пять стартовых листов.
 */
function normalizeSheets(raw) {
  const source = Array.isArray(raw) ? raw : null;
  const list = source || DEFAULT_REPORT_SHEETS;
  const sheets = [];
  const ids = new Set();
  const names = new Set();
  for (const item of list) {
    const rawName = String(item?.name ?? '').trim();
    if (!rawName) continue;
    let id = String(item?.id ?? '').trim();
    if (!id) id = rawName === 'Общее' ? GENERAL_SHEET_ID : slugify(rawName);
    if (rawName.toLowerCase() === 'общее') id = GENERAL_SHEET_ID;
    if (!id || !SHEET_ID_RE.test(id)) id = slugify(rawName) || 'sheet';
    if (ids.has(id)) continue;
    const name = id === GENERAL_SHEET_ID ? 'Общее' : rawName;
    if (names.has(name.toLowerCase())) continue;
    ids.add(id);
    names.add(name.toLowerCase());
    sheets.push({ id, name, order: Number(item?.order) || 0 });
  }
  if (!ids.has(GENERAL_SHEET_ID)) {
    sheets.unshift({ id: GENERAL_SHEET_ID, name: 'Общее', order: 0 });
  }
  const general = sheets.find((sheet) => sheet.id === GENERAL_SHEET_ID);
  const rest = sheets
    .filter((sheet) => sheet.id !== GENERAL_SHEET_ID)
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.name.localeCompare(b.name, 'ru'));
  return [{ ...general, order: 0 }, ...rest.map((sheet, index) => ({ ...sheet, order: index + 1 }))];
}

export function normalizeSettings(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const models = [];
  const seen = new Set();
  for (const item of Array.isArray(source.models) ? source.models : []) {
    const modelId = String(item?.modelId ?? item?.id ?? item ?? '').trim();
    if (!modelId || seen.has(modelId)) continue;
    seen.add(modelId);
    models.push({ modelId, modelName: String(item?.modelName ?? item?.name ?? '').trim() });
  }
  const legacy = {
    building: String(source.building ?? '').trim(),
    includeEmpty: Boolean(source.includeEmpty),
    search: String(source.search ?? ''),
    viewer: source.viewer && typeof source.viewer === 'object' && !Array.isArray(source.viewer)
      ? { ...source.viewer }
      : {},
  };
  const sheets = normalizeSheets(source.sheets);
  const rawSheetSettings = source.sheetSettings && typeof source.sheetSettings === 'object' && !Array.isArray(source.sheetSettings)
    ? source.sheetSettings
    : {};
  const sheetSettings = {};
  for (const sheet of sheets) {
    const fallback = sheet.id === GENERAL_SHEET_ID ? legacy : defaultSheetSettings(sheet.id);
    const rawSheet = rawSheetSettings[sheet.id];
    const merged = rawSheet && typeof rawSheet === 'object' && !Array.isArray(rawSheet)
      ? {
          ...fallback,
          ...rawSheet,
          viewer: rawSheet.viewer && typeof rawSheet.viewer === 'object' && !Array.isArray(rawSheet.viewer)
            ? { ...fallback.viewer, ...rawSheet.viewer }
            : fallback.viewer,
        }
      : fallback;
    sheetSettings[sheet.id] = normalizeSheetSettings(merged, fallback);
  }
  const general = sheetSettings[GENERAL_SHEET_ID];
  return {
    // верхнеуровневые поля — проекция «Общего» для старых клиентов и API v3
    building: general.building,
    includeEmpty: general.includeEmpty,
    search: general.search,
    viewer: general.viewer,
    models,
    dovnos: normalizeDovnos(source.dovnos),
    dovnosSource: normalizeDovnosSource(source.dovnosSource),
    dovnosCalculationId: normalizeDovnosCalculationId(source.dovnosCalculationId),
    rebarRates: normalizeRebarRates(source.rebarRates),
    sheets,
    sheetSettings,
  };
}

function normalizeRebarRates(raw, { strict = false } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    if (strict) throw badRequest('bad_rebar_rates', 'Ожидался объект с нормами расхода арматуры');
    return {};
  }
  const entries = [];
  for (const [positionId, rate] of Object.entries(raw)) {
    if (!positionId.trim() || (rate !== null && (!Number.isFinite(rate) || rate < 0))) {
      if (strict) throw badRequest('bad_rebar_rate', 'Расход арматуры должен быть неотрицательным числом или пустым');
      continue;
    }
    entries.push([positionId, rate]);
  }
  return Object.fromEntries(entries);
}


function normalizeName(raw) {
  const name = String(raw ?? '').trim();
  if (!name) throw badRequest('bad_name', 'Имя отчёта не может быть пустым');
  if (name.length > 200) throw badRequest('bad_name', 'Имя отчёта длиннее 200 символов');
  return name;
}

function tableExists(name) {
  return Boolean(db.getDb().prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
}

function columnExists(table, column) {
  try {
    return db.getDb().prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column);
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Отображение строк
// ---------------------------------------------------------------------------

export function mapReportRow(row) {
  if (!row) return null;
  return {
    id: row.report_id,
    type: row.type,
    typeLabel: REPORT_TYPE_LABELS[row.type] || row.type,
    name: row.name,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    recalculatedAt: row.recalculated_at,
    needsRecalc: Boolean(row.needs_recalc),
    settings: normalizeSettings(parseJson(row.settings_json, {})),
    positionsUpdatedAt: row.positions_updated_at,
    positionsSource: row.positions_source || 'seed',
    positionsSeedVersion: Number(row.positions_seed_version) || 0,
  };
}

export function getReportRow(reportId) {
  const id = Number(reportId);
  if (!Number.isInteger(id) || id <= 0) return null;
  return db.getDb().prepare('SELECT * FROM reports WHERE report_id = ?').get(id) || null;
}

export function getReport(reportId) {
  return mapReportRow(getReportRow(reportId));
}

export function requireReport(reportId) {
  const report = getReport(reportId);
  if (!report) throw notFound('report_not_found', `Отчёт не найден: ${reportId}`);
  return report;
}

// ---------------------------------------------------------------------------
// Наборы данных отчёта (снимок)
// ---------------------------------------------------------------------------

export function getReportSets(reportId) {
  const id = Number(reportId);
  if (!Number.isInteger(id) || id <= 0) return [];
  return db.getDb().prepare(`
    SELECT s.*, rs.added_at AS report_added_at
    FROM report_sets rs
    JOIN sync_sets s ON s.set_id = rs.set_id
    WHERE rs.report_id = ?
    ORDER BY s.set_id
  `).all(id);
}

export function getReportSetIds(reportId) {
  return getReportSets(reportId).map((set) => set.set_id);
}

export function activeReportSource() {
  return db.metaGet('active_source', 'tangl');
}

function sourceMatches(set, source) {
  return set.source === source || (source === 'tangl' && ['demo', 'mock'].includes(set.source));
}

export function getActiveReportSets(reportId, source = activeReportSource()) {
  return getReportSets(reportId).filter((set) => sourceMatches(set, source))
    .sort((a, b) => (Date.parse(b.version_date) || 0) - (Date.parse(a.version_date) || 0)
      || b.set_id - a.set_id);
}

export function latestSetForModel(modelId, source = activeReportSource()) {
  const id = String(modelId || '').trim();
  if (!id) return null;
  return db.getDb().prepare(`
    SELECT * FROM sync_sets WHERE model_id = ?
      AND (source = ? OR (? = 'tangl' AND source IN ('demo', 'mock')))
    ORDER BY COALESCE(version_index, 0) DESC, set_id DESC LIMIT 1
  `).get(id, source, source) || null;
}

export function latestSetForVersion(versionId, source = 'tangl') {
  const id = String(versionId || '').trim();
  if (!id) return null;
  return db.getDb().prepare(`
    SELECT * FROM sync_sets WHERE version_id = ? AND source = ?
    ORDER BY set_id DESC LIMIT 1
  `).get(id, source) || null;
}

function replaceReportSets(reportId, previous, next) {
  const d = db.getDb();
  const now = nowIso();
  const removeSet = d.prepare('DELETE FROM report_sets WHERE report_id = ? AND set_id = ?');
  const removeMatches = d.prepare('DELETE FROM report_matches WHERE report_id = ? AND set_id = ?');
  const removeGaps = d.prepare('DELETE FROM report_classification_gaps WHERE report_id = ? AND set_id = ?');
  const insert = d.prepare('INSERT INTO report_sets(report_id, set_id, added_at) VALUES (?, ?, ?)');
  for (const setId of previous) {
    if (next.has(setId)) continue;
    removeSet.run(reportId, setId);
    removeMatches.run(reportId, setId);
    removeGaps.run(reportId, setId);
  }
  for (const setId of next) {
    if (!previous.has(setId)) insert.run(reportId, setId, now);
  }
}

function modelsFromSets(sets) {
  const byModel = new Map();
  for (const set of sets) {
    const key = String(set.model_id || '');
    if (!key) continue;
    const current = byModel.get(key);
    if (!current || Number(set.version_index || 0) > Number(current.version_index || 0)) {
      byModel.set(key, set);
    }
  }
  return [...byModel.values()].map((set) => ({
    modelId: set.model_id,
    modelName: set.model_name || '',
  }));
}

/** Синхронизировать сохранённые настройки с полным снимком отчёта. */
function syncModelsFromSets(reportId) {
  const report = getReportRow(reportId);
  if (!report) return;
  const models = modelsFromSets(getReportSets(reportId));
  const settings = normalizeSettings(parseJson(report.settings_json, {}));
  settings.models = models;
  db.getDb().prepare('UPDATE reports SET settings_json = ? WHERE report_id = ?')
    .run(JSON.stringify(settings), reportId);
  return models;
}

export function markNeedsRecalc(reportId, value = true) {
  db.getDb().prepare('UPDATE reports SET needs_recalc = ? WHERE report_id = ?')
    .run(value ? 1 : 0, Number(reportId));
}

export function touchReport(reportId, { needsRecalc = null } = {}) {
  const now = nowIso();
  const d = db.getDb();
  if (needsRecalc === null) {
    d.prepare('UPDATE reports SET updated_at = ? WHERE report_id = ?').run(now, Number(reportId));
  } else {
    d.prepare('UPDATE reports SET updated_at = ?, needs_recalc = ? WHERE report_id = ?')
      .run(now, needsRecalc ? 1 : 0, Number(reportId));
  }
  return now;
}

/** Совпадают ли текущие наборы отчёта со свежайшими наборами выбранных моделей. */
export function newerSetsForReport(reportId, source = activeReportSource(), sets = getActiveReportSets(reportId, source)) {
  const result = [];
  for (const model of modelsFromSets(sets)) {
    const latest = latestSetForModel(model.modelId, source);
    if (!latest) continue;
    if (!sets.some((set) => set.set_id === latest.set_id)) {
      result.push({
        modelId: model.modelId,
        modelName: latest.model_name || model.modelName,
        setId: latest.set_id,
        versionId: latest.version_id,
        versionIndex: latest.version_index,
        versionDate: latest.version_date,
        elements: latest.elements,
      });
    }
  }
  return result;
}

/**
 * Позиции по листам: `total` — все позиции листа, `enabled` — включённые.
 *
 * Выключенная позиция не участвует в отборе элементов и не даёт статьи на странице
 * листа (её тип-проекция выключена), поэтому счётчик статей листа — это `enabled`,
 * а не `total`: иначе в панели отчёта у листа стояла бы цифра, которой нет на его
 * странице (например, «Монолит 1» при нуле статей).
 */
function sheetPositionCounts(reportId, positionsTotal = 0) {
  const fallback = () => new Map(positionsTotal ? [[GENERAL_SHEET_ID, { total: positionsTotal, enabled: positionsTotal }]] : []);
  try {
    const rows = db.getDb().prepare(`
      SELECT COALESCE(json_extract(data_json, '$.sheet'), '${GENERAL_SHEET_ID}') AS sheet,
             COUNT(*) AS total,
             SUM(CASE WHEN COALESCE(json_extract(data_json, '$.enabled'), 1) <> 0 THEN 1 ELSE 0 END) AS enabled
      FROM report_positions WHERE report_id = ? GROUP BY sheet
    `).all(Number(reportId));
    const counts = new Map(rows.map((row) => [String(row.sheet || GENERAL_SHEET_ID), {
      total: Number(row.total) || 0,
      enabled: Number(row.enabled) || 0,
    }]));
    if (!counts.size) return fallback();
    return counts;
  } catch {
    return fallback();
  }
}

export function reportSummary(report, source = activeReportSource(), sets = getActiveReportSets(report.id, source)) {
  const d = db.getDb();
  const positions = d.prepare('SELECT COUNT(*) AS n FROM report_positions WHERE report_id = ?').get(report.id)?.n ?? 0;
  const newer = newerSetsForReport(report.id, source, sets);
  const counts = sheetPositionCounts(report.id, positions);
  const enabledPositions = [...counts.values()].reduce((sum, count) => sum + (Number(count.enabled) || 0), 0);
  const versions = db.reportVersionStats(report.id);
  return {
    ...report,
    settings: { ...report.settings, models: modelsFromSets(sets) },
    positionsCount: positions,
    enabledPositionsCount: enabledPositions,
    sheets: (report.settings?.sheets || []).map((sheet) => {
      const count = counts.get(sheet.id);
      return {
        ...sheet,
        positionsCount: count?.total || 0,
        enabledPositionsCount: count?.enabled || 0,
      };
    }),
    setsCount: sets.length,
    modelsCount: new Set(sets.map((set) => set.model_id).filter(Boolean)).size,
    elements: sets.reduce((sum, set) => sum + (Number(set.elements) || 0), 0),
    versionsCount: versions.count,
    latestVersion: versions.latest,
    newerSets: newer,
    hasNewerVersions: newer.length > 0,
  };
}

export function getReportDetail(reportId) {
  const report = requireReport(reportId);
  const source = activeReportSource();
  const sets = getActiveReportSets(reportId, source);
  return {
    source,
    report: reportSummary(report, source, sets),
    sets,
    // Непрозрачная версия исходных данных отчёта: клиент/сервер используют её
    // как ключ кэша вычисляемых данных (см. report-cache.mjs).
    dataVersion: reportDataVersion(reportId),
  };
}

/**
 * Реестр отчётов. `type` — необязательный фильтр: без него возвращаются отчёты
 * всех типов (тип — поле отчёта, а не отдельный раздел приложения).
 */
export function listReports(type = null) {
  const d = db.getDb();
  const rows = type
    ? d.prepare('SELECT * FROM reports WHERE type = ? ORDER BY updated_at DESC, report_id DESC').all(type)
    : d.prepare('SELECT * FROM reports ORDER BY updated_at DESC, report_id DESC').all();
  return rows.map((row) => reportSummary(mapReportRow(row)));
}

// ---------------------------------------------------------------------------
// Создание / настройки / модели
// ---------------------------------------------------------------------------

export function createReport({ name, type = null, copyFromId = null } = {}) {
  const reportName = normalizeName(name);
  const requestedType = type === undefined || type === null || type === '' ? null : String(type);
  if (requestedType && !Object.hasOwn(REPORT_TYPE_TEMPLATES, requestedType)) {
    throw badRequest('bad_report_type', `Неизвестный тип отчёта: ${requestedType}`);
  }
  const d = db.getDb();
  const source = copyFromId ? getReport(copyFromId) : null;
  if (copyFromId && !source) throw notFound('report_not_found', `Отчёт-источник не найден: ${copyFromId}`);
  // Копия наследует тип исходного отчёта; пустой отчёт — выбранный тип (по умолчанию бюджетный).
  if (source && requestedType && requestedType !== source.type) {
    throw badRequest('type_mismatch', 'Тип копии должен совпадать с типом исходного отчёта');
  }
  const reportType = source ? source.type : (requestedType || REPORT_TYPE_BUDGET);
  const template = REPORT_TYPE_TEMPLATES[reportType] || REPORT_TYPE_TEMPLATES[REPORT_TYPE_BUDGET];
  const now = nowIso();
  const settings = source
    ? normalizeSettings(source.settings)
    : normalizeSettings({ ...DEFAULT_REPORT_SETTINGS, sheets: template.sheets });
  const sourceSets = source ? getReportSets(source.id) : [];
  const needsRecalc = source && sourceSets.length > 0 ? 1 : 0;
  const info = d.prepare(`INSERT INTO reports(type, name, created_at, updated_at, recalculated_at,
    needs_recalc, settings_json, positions_updated_at, positions_source, positions_seed_version)
    VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)`).run(
    reportType,
    reportName,
    now,
    now,
    needsRecalc,
    JSON.stringify(settings),
    source?.positionsUpdatedAt || now,
    source?.positionsSource || 'seed',
    source?.positionsSeedVersion || 0,
  );
  const reportId = Number(info.lastInsertRowid);

  if (source) {
    const tx = d.transaction(() => {
      d.prepare(`INSERT INTO report_positions(report_id, id, data_json, updated_at)
        SELECT ?, id, data_json, updated_at FROM report_positions WHERE report_id = ?`).run(reportId, source.id);
      d.prepare(`INSERT INTO report_types(report_id, id, data_json, updated_at)
        SELECT ?, id, data_json, updated_at FROM report_types WHERE report_id = ?`).run(reportId, source.id);
      d.prepare(`INSERT INTO report_sets(report_id, set_id, added_at)
        SELECT ?, set_id, added_at FROM report_sets WHERE report_id = ?`).run(reportId, source.id);
    });
    tx();
    copyReportDataSources(source.id, reportId);
    log.info('отчёт скопирован', { reportId, sourceId: source.id, name: reportName, type: reportType });
  } else {
    log.info('создан пустой отчёт', { reportId, name: reportName, type: reportType, sheets: template.sheets.length });
  }
  return getReportDetail(reportId);
}

function normalizeSheetName(raw) {
  const name = String(raw ?? '').trim();
  if (!name) throw badRequest('bad_sheet_name', 'Название листа не может быть пустым');
  if (name.length > 80) throw badRequest('bad_sheet_name', 'Название листа длиннее 80 символов');
  if (name.toLowerCase() === 'общее') throw badRequest('sheet_reserved', 'Лист «Общее» зарезервирован');
  return name;
}

function uniqueSheetId(base, used) {
  const root = (base || 'sheet').slice(0, 56);
  let id = root;
  let n = 2;
  while (used.has(id)) {
    id = `${root}-${n}`;
    n += 1;
  }
  return id;
}

function saveReportSettings(reportId, settings) {
  db.getDb().prepare('UPDATE reports SET settings_json = ?, updated_at = ? WHERE report_id = ?')
    .run(JSON.stringify(normalizeSettings(settings)), nowIso(), Number(reportId));
}

/** Применить патч настроек: `sheetId` — лист, иначе верхнеуровневый патч «Общего». */
function patchReportSettings(currentRaw, settings, sheetId = null) {
  const current = normalizeSettings(currentRaw);
  const patch = settings && typeof settings === 'object' && !Array.isArray(settings) ? settings : {};
  const nextSheetSettings = { ...current.sheetSettings };
  const target = sheetId ? String(sheetId).trim() : null;

  if (target) {
    if (!current.sheets.some((sheet) => sheet.id === target)) {
      throw badRequest('sheet_not_found', `Лист не найден: ${target}`);
    }
    const base = nextSheetSettings[target] || defaultSheetSettings(target);
    nextSheetSettings[target] = normalizeSheetSettings({
      ...base,
      ...patch,
      viewer: patch.viewer ? { ...base.viewer, ...patch.viewer } : base.viewer,
    }, base);
  } else {
    const base = nextSheetSettings[GENERAL_SHEET_ID] || defaultSheetSettings();
    nextSheetSettings[GENERAL_SHEET_ID] = normalizeSheetSettings({
      ...base,
      ...patch,
      viewer: patch.viewer ? { ...base.viewer, ...patch.viewer } : base.viewer,
    }, base);
    const nested = patch.sheetSettings && typeof patch.sheetSettings === 'object' && !Array.isArray(patch.sheetSettings)
      ? patch.sheetSettings
      : {};
    for (const [id, raw] of Object.entries(nested)) {
      if (!current.sheets.some((sheet) => sheet.id === id)) continue;
      const sheetBase = nextSheetSettings[id] || defaultSheetSettings(id);
      const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
      nextSheetSettings[id] = normalizeSheetSettings({
        ...sheetBase,
        ...source,
        viewer: source.viewer ? { ...sheetBase.viewer, ...source.viewer } : sheetBase.viewer,
      }, sheetBase);
    }
  }

  return normalizeSettings({
    ...current,
    ...nextSheetSettings[GENERAL_SHEET_ID],
    sheets: current.sheets,
    sheetSettings: nextSheetSettings,
    models: current.models,
    dovnos: mergeDovnos(current.dovnos, patch.dovnos),
    rebarRates: !target && Object.hasOwn(patch, 'rebarRates')
      ? { ...current.rebarRates, ...normalizeRebarRates(patch.rebarRates, { strict: true }) }
      : current.rebarRates,
    // Источник довносов — настройка отчёта, а не листа.
    dovnosSource: target
      ? current.dovnosSource
      : Object.hasOwn(patch, 'dovnosSource')
        ? normalizeDovnosSource(patch.dovnosSource)
        : current.dovnosSource,
    dovnosCalculationId: target
      ? current.dovnosCalculationId
      : Object.hasOwn(patch, 'dovnosCalculationId')
        ? normalizeDovnosCalculationId(patch.dovnosCalculationId)
        : current.dovnosCalculationId,
  });
}

export function updateReport(reportId, { name, settings, sheetId } = {}) {
  const report = requireReport(reportId);
  const d = db.getDb();
  const updates = [];
  const params = [];
  if (name !== undefined) {
    updates.push('name = ?');
    params.push(normalizeName(name));
  }
  if (settings !== undefined) {
    // модели меняются только через PUT /models, чтобы не расходиться со снимком
    const patch = patchReportSettings(report.settings, settings, sheetId);
    updates.push('settings_json = ?');
    params.push(JSON.stringify(patch));
  }
  if (!updates.length) return report;
  updates.push('updated_at = ?');
  params.push(nowIso());
  params.push(Number(reportId));
  d.prepare(`UPDATE reports SET ${updates.join(', ')} WHERE report_id = ?`).run(...params);
  return getReport(reportId);
}

/** Создать лист отчёта. id — slug от названия, уникальный внутри отчёта. */
export function createReportSheet(reportId, name, preset) {
  const report = requireReport(reportId);
  const definition = POSITION_PAGE_IDS.has(preset) ? DEFAULT_REPORT_SHEETS.find(({ id }) => id === preset) : null;
  if (preset != null && !definition) throw badRequest('bad_sheet_preset', 'Неизвестный тип листа');
  const clean = normalizeSheetName(name ?? definition?.name);
  const settings = normalizeSettings(report.settings);
  const used = new Set(settings.sheets.map((sheet) => sheet.id));
  if (definition && used.has(definition.id)) throw badRequest('sheet_exists', `Лист «${definition.name}» уже существует`);
  if (settings.sheets.some((sheet) => sheet.name.toLowerCase() === clean.toLowerCase())) {
    throw badRequest('sheet_exists', `Лист с названием «${clean}» уже существует`);
  }
  let base = slugify(clean) || 'sheet';
  if (base === GENERAL_SHEET_ID) base = 'sheet';
  if (POSITION_PAGE_IDS.has(base)) base = `${base}-sheet`;
  const id = definition?.id || uniqueSheetId(base, used);
  const sheet = { id, name: clean, order: settings.sheets.length };
  settings.sheets.push(sheet);
  settings.sheetSettings[id] = defaultSheetSettings(id);
  saveReportSettings(report.id, settings);
  log.info('лист отчёта создан', { reportId: report.id, sheetId: id, name: clean });
  return { sheet, report: getReportDetail(reportId) };
}

/** Переименовать лист. «Общее» переименовать нельзя. */
export function renameReportSheet(reportId, sheetId, name) {
  const report = requireReport(reportId);
  const settings = normalizeSettings(report.settings);
  const id = String(sheetId ?? '').trim();
  const sheet = settings.sheets.find((item) => item.id === id);
  if (!sheet) throw notFound('sheet_not_found', `Лист не найден: ${id}`);
  if (id === GENERAL_SHEET_ID) throw badRequest('sheet_reserved', 'Лист «Общее» нельзя переименовать');
  const clean = normalizeSheetName(name);
  if (settings.sheets.some((item) => item.id !== id && item.name.toLowerCase() === clean.toLowerCase())) {
    throw badRequest('sheet_exists', `Лист с названием «${clean}» уже существует`);
  }
  sheet.name = clean;
  saveReportSettings(report.id, settings);
  log.info('лист отчёта переименован', { reportId: report.id, sheetId: id, name: clean });
  return { sheet, report: getReportDetail(reportId) };
}

/** Удалить лист. Позиции должны быть заранее перенесены на другой лист. */
export function deleteReportSheet(reportId, sheetId) {
  const report = requireReport(reportId);
  const settings = normalizeSettings(report.settings);
  const id = String(sheetId ?? '').trim();
  if (id === GENERAL_SHEET_ID) throw badRequest('sheet_reserved', 'Лист «Общее» нельзя удалить');
  const sheet = settings.sheets.find((item) => item.id === id);
  if (!sheet) throw notFound('sheet_not_found', `Лист не найден: ${id}`);
  settings.sheets = settings.sheets.filter((item) => item.id !== id);
  delete settings.sheetSettings[id];
  saveReportSettings(report.id, settings);
  log.info('лист отчёта удалён', { reportId: report.id, sheetId: id, name: sheet.name });
  return { sheet, report: getReportDetail(reportId) };
}

function desiredModels(input) {
  const list = [];
  const seen = new Set();
  for (const item of Array.isArray(input) ? input : []) {
    const modelId = String(item?.modelId ?? item?.id ?? item ?? '').trim();
    if (!modelId || seen.has(modelId)) continue;
    seen.add(modelId);
    list.push({ modelId, modelName: String(item?.modelName ?? item?.name ?? '').trim(), setId: item?.setId });
  }
  return list;
}

/**
 * Заменить выбор моделей отчёта. Снимок использует самый свежий набор каждой
 * модели; при изменении состава/версий отчёт помечается «требуется пересчёт».
 * Возвращает { report, setsChanged }.
 */
export function setReportModels(reportId, modelsInput, source = activeReportSource(), { exactSets = false } = {}) {
  const report = requireReport(reportId);
  const models = desiredModels(modelsInput);
  const missing = [];
  const sets = [];
  for (const model of models) {
    const set = exactSets
      ? Number.isSafeInteger(model.setId) && db.getSyncSet(model.setId)
      : latestSetForModel(model.modelId, source);
    if (!set || (exactSets && (set.model_id !== model.modelId || !sourceMatches(set, source) || set.elements <= 0))) {
      missing.push(model.modelName || model.modelId);
      continue;
    }
    sets.push(set);
  }
  if (missing.length) {
    throw new ApiError(409, 'model_not_synced', `Нет синхронизированных данных: ${missing.join(', ')}`, { models: missing });
  }
  const before = new Set(getActiveReportSets(reportId, source).map((set) => set.set_id));
  const after = new Set(sets.map((set) => set.set_id));
  const addedSetIds = [...after].filter((id) => !before.has(id));
  const changed = before.size !== after.size || addedSetIds.length > 0;
  if (changed) {
    db.getDb().transaction(() => {
      replaceReportSets(reportId, before, after);
      syncModelsFromSets(reportId);
      touchReport(reportId, { needsRecalc: report.needsRecalc || addedSetIds.length > 0 });
    })();
  }
  log.info('выбор моделей отчёта обновлён', { reportId: Number(reportId), source, models: sets.length, changed });
  return { report: getReportDetail(reportId), setsChanged: changed, addedSetIds, wasDirty: report.needsRecalc };
}

/** «Обновить отчёт»: перевести снимок на свежие наборы выбранных моделей. */
export function refreshReportSets(reportId) {
  requireReport(reportId);
  const source = activeReportSource();
  const current = getActiveReportSets(reportId, source);
  const sets = [];
  for (const model of modelsFromSets(current)) {
    const set = latestSetForModel(model.modelId, source);
    if (set) sets.push(set);
  }
  const before = new Set(current.map((set) => set.set_id));
  const changed = before.size !== sets.length || sets.some((set) => !before.has(set.set_id));
  if (changed) {
    db.getDb().transaction(() => {
      replaceReportSets(reportId, before, new Set(sets.map((set) => set.set_id)));
      syncModelsFromSets(reportId);
      touchReport(reportId, { needsRecalc: true });
    })();
  }
  log.info('снимок отчёта обновлён', { reportId: Number(reportId), changed, sets: sets.length });
  return { report: getReportDetail(reportId), changed };
}

// ---------------------------------------------------------------------------
// Миграция глобальных данных в первый отчёт
// ---------------------------------------------------------------------------

export function migrateLegacyToReports() {
  const d = db.getDb();
  const existing = d.prepare('SELECT COUNT(*) AS n FROM reports').get()?.n ?? 0;
  if (existing > 0) {
    db.metaSet('reports_migrated_v1', '1');
    return { migrated: false, reports: existing, reportId: null };
  }

  const count = (table) => {
    if (!tableExists(table)) return 0;
    try { return d.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()?.n ?? 0; } catch { return 0; }
  };
  const legacy = {
    positions: count('positions'),
    types: count('types'),
    matches: count('element_matches'),
    sets: count('sync_sets'),
  };
  const positionsUpdatedAt = db.metaGet('positions_updated_at', null);
  const typesUpdatedAt = db.metaGet('types_updated_at', null);
  const createdAt = positionsUpdatedAt || typesUpdatedAt || nowIso();
  const source = db.metaGet('positions_source', 'seed') || 'seed';
  const seedVersion = Number(db.metaGet('positions_seed_version', '0')) || 0;
  const settings = normalizeSettings(DEFAULT_REPORT_SETTINGS);
  const needsRecalc = legacy.sets > 0
    && (legacy.positions === 0 || legacy.matches === 0);

  const info = d.prepare(`INSERT INTO reports(type, name, created_at, updated_at, recalculated_at,
    needs_recalc, settings_json, positions_updated_at, positions_source, positions_seed_version)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    REPORT_TYPE_BUDGET,
    DEFAULT_REPORT_NAME,
    createdAt,
    positionsUpdatedAt || createdAt,
    legacy.matches > 0 ? nowIso() : null,
    needsRecalc ? 1 : 0,
    JSON.stringify(settings),
    positionsUpdatedAt || createdAt,
    source,
    seedVersion,
  );
  const reportId = Number(info.lastInsertRowid);
  const tx = d.transaction(() => {
    if (legacy.positions > 0) {
      d.prepare(`INSERT INTO report_positions(report_id, id, data_json, updated_at)
        SELECT ?, id, data_json, updated_at FROM positions`).run(reportId);
    }
    if (legacy.types > 0) {
      d.prepare(`INSERT INTO report_types(report_id, id, data_json, updated_at)
        SELECT ?, id, data_json, updated_at FROM types`).run(reportId);
    }
    if (legacy.matches > 0 && tableExists('element_matches') && columnExists('element_matches', 'position_id')) {
      d.prepare(`INSERT INTO report_matches(report_id, set_id, guid, type_id, position_id,
        article_key, path_id, measure, unit, group_label, p1, p2, leaf_label, building)
        SELECT ?, set_id, guid, type_id, position_id, article_key, path_id, measure, unit,
        group_label, p1, p2, leaf_label, building FROM element_matches`).run(reportId);
    }
    d.prepare(`INSERT OR IGNORE INTO report_sets(report_id, set_id, added_at)
      SELECT ?, set_id, synced_at FROM sync_sets`).run(reportId);
  });
  tx();
  syncModelsFromSets(reportId);
  db.metaSet('reports_migrated_v1', '1');
  log.info('глобальные данные перенесены в первый отчёт', {
    reportId, ...legacy, needsRecalc,
  });
  return { migrated: true, reports: 1, reportId, legacy, needsRecalc };
}

/** Стартовый отчёт, если миграции нечего было переносить. */
export function ensureDefaultReport() {
  const d = db.getDb();
  const existing = d.prepare('SELECT COUNT(*) AS n FROM reports').get()?.n ?? 0;
  if (existing > 0) return { created: false, reportId: d.prepare('SELECT report_id FROM reports ORDER BY report_id LIMIT 1').get()?.report_id ?? null };
  const now = nowIso();
  const settings = normalizeSettings(DEFAULT_REPORT_SETTINGS);
  const info = d.prepare(`INSERT INTO reports(type, name, created_at, updated_at, needs_recalc,
    settings_json, positions_updated_at, positions_source, positions_seed_version)
    VALUES (?, ?, ?, ?, 0, ?, ?, 'seed', 0)`).run(
    REPORT_TYPE_BUDGET,
    DEFAULT_REPORT_NAME,
    now,
    now,
    JSON.stringify(settings),
    now,
  );
  return { created: true, reportId: Number(info.lastInsertRowid) };
}
