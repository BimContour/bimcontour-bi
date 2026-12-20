// Версии отчётов — по аналогии с версиями моделей.
//
// Версия отчёта — полный снимок его состояния: имя, настройки (листы, фильтры,
// графика 3D, модели), позиции, типы-проекции и выбранные наборы данных (set_id).
// Снимки создаются автоматически при значимых изменениях (дедупликация по
// подписи содержимого) и вручную; любую версию можно восстановить — при этом
// создаётся новая версия сверху, история не переписывается.
import crypto from 'node:crypto';

import * as db from './db.mjs';
import { badRequest, notFound } from './errors.mjs';
import { createLogger } from './log.mjs';

const log = createLogger('report-versions');

/** Сколько версий хранить на отчёт; ручные версии не вытесняются. */
export const REPORT_VERSION_LIMIT = 200;

export const REPORT_VERSION_REASON_LABELS = {
  baseline: 'Исходная версия',
  create: 'Создание отчёта',
  copy: 'Копия отчёта',
  settings: 'Настройки',
  rename: 'Переименование',
  sheets: 'Листы',
  models: 'Модели',
  refresh: 'Снимок данных',
  positions: 'Позиции',
  seed: 'Сброс из сида',
  manual: 'Сохранено вручную',
  restore: 'Восстановление',
  auto: 'Изменение',
};

const nowIso = () => new Date().toISOString();

function parseJson(text, fallback) {
  if (!text) return fallback;
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

function cmp(a, b) {
  const sa = String(a ?? '');
  const sb = String(b ?? '');
  if (sa === sb) return 0;
  return sa < sb ? -1 : 1;
}

/** Стабильная сериализация: ключи объектов сортируются, массивы идут как есть. */
function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = stableValue(value[key]);
    return out;
  }
  return value;
}

export function stableStringify(value) {
  return JSON.stringify(stableValue(value));
}

function rowsToObjects(rows) {
  return rows
    .map((row) => parseJson(row.data_json, null))
    .filter(Boolean)
    .sort((a, b) => cmp(a.id, b.id));
}

function setSummary(setIds) {
  const ids = [...new Set((setIds || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  if (!ids.length) return { setsCount: 0, modelsCount: 0, elements: 0, models: [] };
  const marks = ids.map(() => '?').join(',');
  const rows = db.getDb().prepare(`SELECT set_id, model_id, model_name, version_id, version_index,
    version_date, elements FROM sync_sets WHERE set_id IN (${marks}) ORDER BY set_id`).all(...ids);
  const byModel = new Map();
  for (const row of rows) {
    const key = String(row.model_id || '');
    if (!key) continue;
    const current = byModel.get(key);
    if (!current || Number(row.version_index || 0) > Number(current.versionIndex || 0)) {
      byModel.set(key, {
        modelId: row.model_id,
        modelName: row.model_name || '',
        setId: row.set_id,
        versionId: row.version_id,
        versionIndex: row.version_index,
        versionDate: row.version_date,
      });
    }
  }
  return {
    setsCount: rows.length,
    modelsCount: byModel.size,
    elements: rows.reduce((sum, row) => sum + (Number(row.elements) || 0), 0),
    models: [...byModel.values()],
  };
}

/** Прочитать текущее состояние отчёта и его подпись. */
function readSnapshot(reportId) {
  const d = db.getDb();
  const id = Number(reportId);
  const report = d.prepare('SELECT * FROM reports WHERE report_id = ?').get(id);
  if (!report) throw notFound('report_not_found', `Отчёт не найден: ${reportId}`);
  const positions = rowsToObjects(d.prepare('SELECT data_json FROM report_positions WHERE report_id = ?').all(id));
  const types = rowsToObjects(d.prepare('SELECT data_json FROM report_types WHERE report_id = ?').all(id));
  const setIds = d.prepare('SELECT set_id FROM report_sets WHERE report_id = ? ORDER BY set_id')
    .all(id)
    .map((row) => Number(row.set_id))
    .filter((n) => Number.isInteger(n) && n > 0);
  const settings = parseJson(report.settings_json, {});
  const signature = crypto.createHash('sha1')
    .update(stableStringify({
      name: report.name,
      settings,
      positions,
      types,
      setIds,
      positionsSource: report.positions_source || 'seed',
      positionsSeedVersion: Number(report.positions_seed_version) || 0,
    }))
    .digest('hex');
  return { report, positions, types, setIds, settings, signature };
}

function normalizeLabel(raw) {
  if (raw === undefined || raw === null) return null;
  const label = String(raw).trim();
  if (!label) return null;
  if (label.length > 200) throw badRequest('bad_version_label', 'Комментарий к версии длиннее 200 символов');
  return label;
}

export function mapReportVersionRow(row, { current = false, sameAsCurrent = false } = {}) {
  if (!row) return null;
  return {
    versionIndex: row.version_index,
    createdAt: row.created_at,
    reason: row.reason,
    reasonLabel: REPORT_VERSION_REASON_LABELS[row.reason] || row.reason,
    label: row.label || null,
    name: row.name,
    positionsCount: Number(row.positions_count) || 0,
    setsCount: Number(row.sets_count) || 0,
    modelsCount: Number(row.models_count) || 0,
    elements: Number(row.elements) || 0,
    needsRecalc: Boolean(row.needs_recalc),
    recalculatedAt: row.recalculated_at || null,
    positionsSource: row.positions_source || 'seed',
    positionsSeedVersion: Number(row.positions_seed_version) || 0,
    current,
    sameAsCurrent,
  };
}

function pruneReportVersions(reportId) {
  const d = db.getDb();
  const rows = d.prepare('SELECT version_index, reason FROM report_versions WHERE report_id = ? ORDER BY version_index DESC')
    .all(Number(reportId));
  if (rows.length <= REPORT_VERSION_LIMIT) return 0;
  const remove = rows
    .slice(REPORT_VERSION_LIMIT)
    .filter((row) => row.reason !== 'manual')
    .map((row) => row.version_index);
  if (!remove.length) return 0;
  const del = d.prepare('DELETE FROM report_versions WHERE report_id = ? AND version_index = ?');
  d.transaction(() => {
    for (const versionIndex of remove) del.run(Number(reportId), versionIndex);
  })();
  log.info('старые версии отчёта удалены', { reportId: Number(reportId), removed: remove.length });
  return remove.length;
}

/**
 * Сохранить версию отчёта. Если содержимое не изменилось с последней версии и
 * `force` не задан — новая версия не создаётся (created=false).
 */
export function captureReportVersion(reportId, { reason = 'auto', label = null, force = false } = {}) {
  const id = Number(reportId);
  const snapshot = readSnapshot(id);
  const d = db.getDb();
  const latest = d.prepare('SELECT * FROM report_versions WHERE report_id = ? ORDER BY version_index DESC LIMIT 1').get(id);
  if (!force && latest && latest.signature === snapshot.signature) {
    return { created: false, version: mapReportVersionRow(latest, { current: true, sameAsCurrent: true }) };
  }
  const versionIndex = (Number(latest?.version_index) || 0) + 1;
  const summary = setSummary(snapshot.setIds);
  const cleanLabel = normalizeLabel(label);
  const createdAt = nowIso();
  d.prepare(`INSERT INTO report_versions(report_id, version_index, created_at, reason, label, signature,
    name, settings_json, positions_json, types_json, set_ids_json, positions_updated_at, positions_source,
    positions_seed_version, recalculated_at, needs_recalc, positions_count, sets_count, models_count, elements)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    id,
    versionIndex,
    createdAt,
    String(reason || 'auto'),
    cleanLabel,
    snapshot.signature,
    snapshot.report.name,
    JSON.stringify(snapshot.settings),
    JSON.stringify(snapshot.positions),
    JSON.stringify(snapshot.types),
    JSON.stringify(snapshot.setIds),
    snapshot.report.positions_updated_at || null,
    snapshot.report.positions_source || 'seed',
    Number(snapshot.report.positions_seed_version) || 0,
    snapshot.report.recalculated_at || null,
    snapshot.report.needs_recalc ? 1 : 0,
    snapshot.positions.length,
    summary.setsCount,
    summary.modelsCount,
    summary.elements,
  );
  pruneReportVersions(id);
  const row = d.prepare('SELECT * FROM report_versions WHERE report_id = ? AND version_index = ?').get(id, versionIndex);
  log.info('версия отчёта сохранена', {
    reportId: id,
    versionIndex,
    reason,
    positions: snapshot.positions.length,
    sets: summary.setsCount,
  });
  return { created: true, version: mapReportVersionRow(row, { current: true, sameAsCurrent: true }) };
}

export function listReportVersions(reportId) {
  const id = Number(reportId);
  const report = db.getDb().prepare('SELECT report_id, name FROM reports WHERE report_id = ?').get(id);
  if (!report) throw notFound('report_not_found', `Отчёт не найден: ${reportId}`);
  const currentSignature = readSnapshot(id).signature;
  const rows = db.getDb().prepare('SELECT * FROM report_versions WHERE report_id = ? ORDER BY version_index DESC')
    .all(id);
  let currentVersionIndex = null;
  const items = rows.map((row) => {
    const sameAsCurrent = row.signature === currentSignature;
    // «Текущая» — только самая свежая из совпадающих с текущим состоянием.
    const current = sameAsCurrent && currentVersionIndex === null;
    if (current) currentVersionIndex = row.version_index;
    return mapReportVersionRow(row, { current, sameAsCurrent });
  });
  return {
    reportId: report.report_id,
    reportName: report.name,
    total: items.length,
    currentVersionIndex,
    items,
  };
}

export function getReportVersionRow(reportId, versionIndex) {
  const id = Number(reportId);
  const index = Number(versionIndex);
  if (!Number.isInteger(index) || index <= 0) {
    throw badRequest('bad_version_index', 'versionIndex должен быть положительным целым');
  }
  const row = db.getDb().prepare('SELECT * FROM report_versions WHERE report_id = ? AND version_index = ?')
    .get(id, index);
  if (!row) throw notFound('version_not_found', `Версия отчёта не найдена: ${versionIndex}`);
  return row;
}

export function getReportVersionDetail(reportId, versionIndex) {
  const id = Number(reportId);
  const row = getReportVersionRow(id, versionIndex);
  const currentSignature = readSnapshot(id).signature;
  const setIds = parseJson(row.set_ids_json, []);
  const summary = setSummary(setIds);
  const available = new Set(db.getDb().prepare('SELECT set_id FROM sync_sets').all().map((item) => Number(item.set_id)));
  const missingSetIds = [...new Set(setIds.map(Number).filter((n) => Number.isInteger(n) && n > 0))]
    .filter((setId) => !available.has(setId));
  return {
    version: mapReportVersionRow(row, {
      current: row.signature === currentSignature,
      sameAsCurrent: row.signature === currentSignature,
    }),
    settings: parseJson(row.settings_json, {}),
    positions: parseJson(row.positions_json, []),
    sets: summary.models,
    setsCount: summary.setsCount,
    missingSetIds,
  };
}

/**
 * Восстановить отчёт из версии. Наборы, которых уже нет в хранилище, пропускаются.
 * Пересчёт совпадений выполняет вызывающий код; после него создаётся новая версия.
 */
export function restoreReportVersion(reportId, versionIndex) {
  const id = Number(reportId);
  const row = getReportVersionRow(id, versionIndex);
  const positions = parseJson(row.positions_json, []);
  const types = parseJson(row.types_json, []);
  const setIds = parseJson(row.set_ids_json, []);
  const d = db.getDb();
  const available = new Set(d.prepare('SELECT set_id FROM sync_sets').all().map((item) => Number(item.set_id)));
  const keptSetIds = [...new Set(setIds.map(Number).filter((n) => Number.isInteger(n) && n > 0))]
    .filter((setId) => available.has(setId));
  const skippedSetIds = [...new Set(setIds.map(Number).filter((n) => Number.isInteger(n) && n > 0))]
    .filter((setId) => !available.has(setId));
  const now = nowIso();
  const insertPosition = d.prepare('INSERT INTO report_positions(report_id, id, data_json, updated_at) VALUES (?, ?, ?, ?)');
  const insertType = d.prepare('INSERT INTO report_types(report_id, id, data_json, updated_at) VALUES (?, ?, ?, ?)');
  const insertSet = d.prepare('INSERT OR IGNORE INTO report_sets(report_id, set_id, added_at) VALUES (?, ?, ?)');
  const tx = d.transaction(() => {
    d.prepare('DELETE FROM report_positions WHERE report_id = ?').run(id);
    for (const position of positions) {
      if (!position?.id) continue;
      insertPosition.run(id, String(position.id), JSON.stringify(position), now);
    }
    d.prepare('DELETE FROM report_types WHERE report_id = ?').run(id);
    for (const type of types) {
      if (!type?.id) continue;
      insertType.run(id, String(type.id), JSON.stringify(type), now);
    }
    d.prepare('DELETE FROM report_sets WHERE report_id = ?').run(id);
    for (const setId of keptSetIds) insertSet.run(id, setId, now);
    // Совпадения принадлежат прежнему состоянию — пересчитаем после восстановления.
    d.prepare('DELETE FROM report_matches WHERE report_id = ?').run(id);
    d.prepare('DELETE FROM report_classification_gaps WHERE report_id = ?').run(id);
    d.prepare(`UPDATE reports SET name = ?, settings_json = ?, positions_updated_at = ?, positions_source = ?,
      positions_seed_version = ?, needs_recalc = 1, updated_at = ? WHERE report_id = ?`).run(
      row.name,
      row.settings_json || '{}',
      row.positions_updated_at || now,
      row.positions_source || 'seed',
      Number(row.positions_seed_version) || 0,
      now,
      id,
    );
  });
  tx();
  log.info('отчёт восстановлен из версии', {
    reportId: id,
    versionIndex: Number(versionIndex),
    positions: positions.length,
    sets: keptSetIds.length,
    skippedSets: skippedSetIds.length,
  });
  return {
    restoredFrom: Number(versionIndex),
    name: row.name,
    positionsCount: positions.length,
    setsCount: keptSetIds.length,
    skippedSetIds,
  };
}

/** Для старых баз: базовая версия текущего состояния, если у отчёта версий ещё нет. */
export function ensureBaselineReportVersions() {
  const rows = db.getDb().prepare(`SELECT r.report_id FROM reports r
    WHERE NOT EXISTS (SELECT 1 FROM report_versions v WHERE v.report_id = r.report_id)`).all();
  let created = 0;
  for (const row of rows) {
    try {
      if (captureReportVersion(row.report_id, { reason: 'baseline' }).created) created += 1;
    } catch (error) {
      log.warn('не удалось сохранить базовую версию отчёта', {
        reportId: row.report_id,
        error: error.message,
      });
    }
  }
  if (created) log.info('базовые версии отчётов сохранены', { created });
  return created;
}
