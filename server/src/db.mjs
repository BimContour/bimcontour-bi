// SQLite store for BimContour BI.
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { DATA_DIR, DB_PATH, RAW_DIR, ensureDirs } from './config.mjs';
import { createLogger } from './log.mjs';

const log = createLogger('db');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT
);

CREATE TABLE IF NOT EXISTS models (
  model_id          TEXT PRIMARY KEY,
  name              TEXT,
  external_model_id TEXT,
  data_json         TEXT,
  updated_at        TEXT
);
CREATE INDEX IF NOT EXISTS idx_models_name ON models(name);

CREATE TABLE IF NOT EXISTS model_versions (
  version_id           TEXT PRIMARY KEY,
  model_id             TEXT NOT NULL,
  version_index        INTEGER,
  date                 TEXT,
  total_elements_count INTEGER,
  status               TEXT,
  data_json            TEXT
);
CREATE INDEX IF NOT EXISTS idx_versions_model ON model_versions(model_id);

-- Снимки данных отчётов ссылаются на конкретный set_id, поэтому наборы версий
-- append-only: повторная синхронизация создаёт новый набор, старый не удаляется.
CREATE TABLE IF NOT EXISTS sync_sets (
  set_id           INTEGER PRIMARY KEY AUTOINCREMENT,
  source           TEXT NOT NULL DEFAULT 'tangl',
  model_id         TEXT,
  model_name       TEXT,
  version_id       TEXT NOT NULL,
  version_index    INTEGER,
  version_date     TEXT,
  elements         INTEGER NOT NULL DEFAULT 0,
  fields           INTEGER NOT NULL DEFAULT 0,
  field_names_json TEXT,
  synced_at        TEXT
);

CREATE TABLE IF NOT EXISTS elements (
  set_id           INTEGER NOT NULL,
  guid             TEXT NOT NULL,
  element_guid     TEXT,
  revit_id         TEXT,
  el_num           INTEGER,
  name             TEXT,
  type             TEXT,
  category         TEXT,
  is_ref           INTEGER,
  model_version_id TEXT,
  building         TEXT,
  floor            TEXT,
  data_json        TEXT,
  PRIMARY KEY(set_id, guid)
);
CREATE INDEX IF NOT EXISTS idx_elements_set_elnum ON elements(set_id, el_num);

CREATE TABLE IF NOT EXISTS element_matches (
  set_id      INTEGER NOT NULL,
  guid        TEXT NOT NULL,
  type_id     TEXT NOT NULL,
  position_id TEXT,
  article_key TEXT,
  path_id     TEXT,
  measure     REAL,
  unit        TEXT,
  group_label TEXT,
  p1          TEXT,
  p2          TEXT,
  leaf_label  TEXT,
  building    TEXT,
  PRIMARY KEY(set_id, guid, type_id)
);
CREATE INDEX IF NOT EXISTS idx_matches_path ON element_matches(set_id, path_id);
CREATE INDEX IF NOT EXISTS idx_matches_type ON element_matches(set_id, type_id);
CREATE INDEX IF NOT EXISTS idx_matches_building ON element_matches(set_id, building);

CREATE TABLE IF NOT EXISTS types (
  id         TEXT PRIMARY KEY,
  data_json  TEXT NOT NULL,
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS positions (
  id         TEXT PRIMARY KEY,
  data_json  TEXT NOT NULL,
  updated_at TEXT
);

-- ---------------------------------------------------------------------------
-- Отчёты (v3): каждый отчёт полностью независим — свои позиции, типы,
-- снимок наборов данных, совпадения и настройки просмотра.
-- Глобальные таблицы positions/types/element_matches остаются только как
-- источник одноразовой миграции в первый отчёт.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS reports (
  report_id               INTEGER PRIMARY KEY AUTOINCREMENT,
  type                    TEXT NOT NULL DEFAULT 'budget',
  name                    TEXT NOT NULL,
  created_at              TEXT NOT NULL,
  updated_at              TEXT NOT NULL,
  recalculated_at         TEXT,
  needs_recalc            INTEGER NOT NULL DEFAULT 0,
  settings_json           TEXT NOT NULL DEFAULT '{}',
  positions_updated_at    TEXT,
  positions_source        TEXT DEFAULT 'seed',
  positions_seed_version  INTEGER DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_reports_type ON reports(type, created_at);

CREATE TABLE IF NOT EXISTS report_positions (
  report_id  INTEGER NOT NULL,
  id         TEXT NOT NULL,
  data_json  TEXT NOT NULL,
  updated_at TEXT,
  PRIMARY KEY(report_id, id)
);

CREATE TABLE IF NOT EXISTS report_types (
  report_id  INTEGER NOT NULL,
  id         TEXT NOT NULL,
  data_json  TEXT NOT NULL,
  updated_at TEXT,
  PRIMARY KEY(report_id, id)
);

-- Снимок данных: какие наборы (set_id) входят в отчёт.
CREATE TABLE IF NOT EXISTS report_sets (
  report_id INTEGER NOT NULL,
  set_id    INTEGER NOT NULL,
  added_at  TEXT,
  PRIMARY KEY(report_id, set_id)
);
CREATE INDEX IF NOT EXISTS idx_report_sets_set ON report_sets(set_id);

-- Совпадения элементов с позициями конкретного отчёта.
CREATE TABLE IF NOT EXISTS report_matches (
  report_id   INTEGER NOT NULL,
  set_id      INTEGER NOT NULL,
  guid        TEXT NOT NULL,
  type_id     TEXT NOT NULL,
  position_id TEXT,
  article_key TEXT,
  path_id     TEXT,
  measure     REAL,
  unit        TEXT,
  group_label TEXT,
  p1          TEXT,
  p2          TEXT,
  leaf_label  TEXT,
  building    TEXT,
  PRIMARY KEY(report_id, set_id, guid, type_id)
);
CREATE INDEX IF NOT EXISTS idx_report_matches_path ON report_matches(report_id, set_id, path_id);
CREATE INDEX IF NOT EXISTS idx_report_matches_type ON report_matches(report_id, set_id, type_id);
CREATE INDEX IF NOT EXISTS idx_report_matches_building ON report_matches(report_id, set_id, building);
CREATE INDEX IF NOT EXISTS idx_report_matches_position ON report_matches(report_id, set_id, position_id);

-- «Не хватает параметров классификации»: элементы, не попавшие ни в одну статью,
-- у которых заполнено «Описание по классификатору», но пуст другой обязательный
-- параметр классификации. Строка на (элемент, лист): один элемент может почти
-- подойти под позиции разных листов отчёта.
CREATE TABLE IF NOT EXISTS report_classification_gaps (
  report_id    INTEGER NOT NULL,
  set_id       INTEGER NOT NULL,
  guid         TEXT NOT NULL,
  sheet        TEXT NOT NULL DEFAULT 'general',
  missing_json TEXT NOT NULL DEFAULT '[]',
  building     TEXT,
  PRIMARY KEY(report_id, set_id, guid, sheet)
);
CREATE INDEX IF NOT EXISTS idx_report_gaps_report ON report_classification_gaps(report_id, set_id, sheet);

-- Версии отчётов: снимки настроек, листов, позиций, типов и выбранных наборов (set_id).
-- По аналогии с версиями моделей: каждая значимая правка отчёта добавляет версию,
-- любую версию можно посмотреть и восстановить (получая новую версию сверху).
CREATE TABLE IF NOT EXISTS report_versions (
  report_id             INTEGER NOT NULL,
  version_index         INTEGER NOT NULL,
  created_at            TEXT NOT NULL,
  reason                TEXT NOT NULL DEFAULT 'auto',
  label                 TEXT,
  signature             TEXT NOT NULL,
  name                  TEXT NOT NULL,
  settings_json         TEXT NOT NULL DEFAULT '{}',
  positions_json        TEXT NOT NULL DEFAULT '[]',
  types_json            TEXT NOT NULL DEFAULT '[]',
  set_ids_json          TEXT NOT NULL DEFAULT '[]',
  positions_updated_at  TEXT,
  positions_source      TEXT DEFAULT 'seed',
  positions_seed_version INTEGER DEFAULT 0,
  recalculated_at       TEXT,
  needs_recalc          INTEGER NOT NULL DEFAULT 0,
  positions_count       INTEGER NOT NULL DEFAULT 0,
  sets_count            INTEGER NOT NULL DEFAULT 0,
  models_count          INTEGER NOT NULL DEFAULT 0,
  elements              INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(report_id, version_index)
);
`;

let db = null;

export function openDb() {
  if (db) return db;
  ensureDirs();
  db = new Database(DB_PATH);
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.exec(SCHEMA);
  migrate(db);
  log.info('SQLite открыта', { path: DB_PATH });
  return db;
}

/** Мягкие миграции: колонки и ограничения, появившиеся после первого релиза. */
function migrate(d) {
  try {
    const columns = d.prepare('PRAGMA table_info(element_matches)').all().map((c) => c.name);
    if (!columns.includes('position_id')) {
      d.exec('ALTER TABLE element_matches ADD COLUMN position_id TEXT');
      log.info('миграция: element_matches.position_id добавлена');
    }
    d.exec('CREATE INDEX IF NOT EXISTS idx_matches_position ON element_matches(set_id, position_id)');
  } catch (error) {
    log.warn('миграция element_matches не выполнена', { error: error.message });
  }
  // ElementGuid (Tangl) — связь с Revit-выгрузками помещений/дверей по TanglGuid.
  // Хранится отдельно от `guid`: в отчёте Power BI связь идёт именно по ElementGuid.
  try {
    const cols = d.prepare('PRAGMA table_info(elements)').all().map((c) => c.name);
    if (!cols.includes('element_guid')) {
      d.exec('ALTER TABLE elements ADD COLUMN element_guid TEXT');
      log.info('миграция: elements.element_guid добавлена');
    }
    d.exec('CREATE INDEX IF NOT EXISTS idx_elements_set_element_guid ON elements(set_id, element_guid)');
    migrateElementGuidFromRaw(d);
  } catch (error) {
    log.warn('миграция elements.element_guid не выполнена', { error: error.message });
  }
  // Revit ID элемента (Id из Tangl getTable) — показывается в «Элементах статьи» как «Ид».
  // el_num остаётся внутренним Tangl-номером (сортировка/выделение в 3D).
  try {
    const cols = d.prepare('PRAGMA table_info(elements)').all().map((c) => c.name);
    if (!cols.includes('revit_id')) {
      d.exec('ALTER TABLE elements ADD COLUMN revit_id TEXT');
      log.info('миграция: elements.revit_id добавлена');
    }
    d.exec('CREATE INDEX IF NOT EXISTS idx_elements_set_revit_id ON elements(set_id, revit_id)');
    migrateRevitIdFromRaw(d);
  } catch (error) {
    log.warn('миграция elements.revit_id не выполнена', { error: error.message });
  }
  migrateSyncSetsAppendOnly(d);
  migrateClassificationGaps(d);
}

/**
 * Наборы, синхронизированные до появления `elements.element_guid`, дозаполняются
 * из raw-аудита первого прохода getTable (`data/raw/<versionId>/*pass-0.json`):
 * там у каждой строки есть `Guid` и `ElementGuid`. Нужно только для старых баз;
 * для новых наборов колонка уже заполнена синхронизацией. Ошибки не фатальны.
 */
function migrateElementGuidFromRaw(d) {
  try {
    const sets = d.prepare('SELECT set_id, version_id FROM sync_sets ORDER BY set_id').all();
    for (const set of sets) {
      const missing = d.prepare(
        "SELECT COUNT(*) AS c FROM elements WHERE set_id = ? AND (element_guid IS NULL OR TRIM(element_guid) = '')",
      ).get(set.set_id).c;
      if (!missing) continue;
      const dir = path.join(RAW_DIR, String(set.version_id || ''));
      if (!set.version_id || !fs.existsSync(dir)) continue;
      let names = [];
      try { names = fs.readdirSync(dir); } catch { continue; }
      const pass0 = names.find((name) => /^(tangl-)?pass-0\.json$/.test(name));
      if (!pass0) continue;
      let rows;
      try {
        rows = JSON.parse(fs.readFileSync(path.join(dir, pass0), 'utf8'));
      } catch (error) {
        log.warn('бэкфилл element_guid: raw не прочитан', { setId: set.set_id, file: pass0, error: error.message });
        continue;
      }
      if (!Array.isArray(rows)) continue;
      const map = new Map();
      for (const row of rows) {
        const guid = row?.Guid === undefined || row?.Guid === null ? '' : String(row.Guid).trim();
        const elementGuid = row?.ElementGuid === undefined || row?.ElementGuid === null ? '' : String(row.ElementGuid).trim();
        if (guid && elementGuid) map.set(guid, elementGuid);
      }
      if (!map.size) continue;
      const update = d.prepare(
        "UPDATE elements SET element_guid = ? WHERE set_id = ? AND guid = ? AND (element_guid IS NULL OR TRIM(element_guid) = '')",
      );
      let updated = 0;
      d.transaction(() => {
        for (const [guid, elementGuid] of map) updated += update.run(elementGuid, set.set_id, guid).changes;
      })();
      log.info('миграция: element_guid дозаполнен из raw', { setId: set.set_id, missing, updated });
    }
  } catch (error) {
    log.warn('бэкфилл element_guid из raw не выполнен', { error: error.message });
  }
}

/**
 * Срезы «не хватает параметров классификации» появились после релиза: у отчётов,
 * которые уже пересчитаны, таблица пуста. Помечаем такие отчёты на пересчёт —
 * клиент пересчитает их при открытии и заполнит срезы.
 */
/**
 * Наборы, синхронизированные до появления `elements.revit_id`, дозаполняются из raw-аудита
 * первого прохода getTable (`data/raw/<versionId>/*pass-0.json`): там у каждой строки есть
 * `Id` — ID элемента Revit. Ошибки не фатальны; raw читается один раз на version_id.
 */
function migrateRevitIdFromRaw(d) {
  try {
    const sets = d.prepare('SELECT set_id, version_id FROM sync_sets ORDER BY set_id').all();
    const maps = new Map();
    for (const set of sets) {
      const missing = d.prepare(
        "SELECT COUNT(*) AS c FROM elements WHERE set_id = ? AND (revit_id IS NULL OR TRIM(revit_id) = '')",
      ).get(set.set_id).c;
      if (!missing) continue;
      const versionId = String(set.version_id || '');
      if (!versionId) continue;
      let map = maps.get(versionId);
      if (!map) {
        map = new Map();
        maps.set(versionId, map);
        const dir = path.join(RAW_DIR, versionId);
        if (!fs.existsSync(dir)) continue;
        let names = [];
        try { names = fs.readdirSync(dir); } catch { continue; }
        const pass0 = names.find((name) => /^(tangl-)?pass-0\.json$/.test(name));
        if (!pass0) continue;
        let rows;
        try {
          rows = JSON.parse(fs.readFileSync(path.join(dir, pass0), 'utf8'));
        } catch (error) {
          log.warn('бэкфилл revit_id: raw не прочитан', { versionId, file: pass0, error: error.message });
          continue;
        }
        if (!Array.isArray(rows)) continue;
        for (const row of rows) {
          const guid = row?.Guid === undefined || row?.Guid === null ? '' : String(row.Guid).trim();
          const revitId = row?.Id === undefined || row?.Id === null ? '' : String(row.Id).trim();
          if (guid && revitId) map.set(guid, revitId);
        }
      }
      if (!map.size) continue;
      const update = d.prepare(
        "UPDATE elements SET revit_id = ? WHERE set_id = ? AND guid = ? AND (revit_id IS NULL OR TRIM(revit_id) = '')",
      );
      let updated = 0;
      d.transaction(() => {
        for (const [guid, revitId] of map) updated += update.run(revitId, set.set_id, guid).changes;
      })();
      log.info('миграция: revit_id дозаполнен из raw', { setId: set.set_id, missing, updated });
    }
  } catch (error) {
    log.warn('бэкфилл revit_id из raw не выполнен', { error: error.message });
  }
}

function migrateClassificationGaps(d) {
  try {
    const done = d.prepare("SELECT value FROM meta WHERE key = 'classification_gaps_v1'").get();
    if (done?.value) return;
    d.prepare(`INSERT INTO meta(key, value) VALUES ('classification_gaps_v1', '1')
      ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run();
    const changed = d.prepare(`UPDATE reports SET needs_recalc = 1 WHERE needs_recalc = 0
      AND EXISTS (SELECT 1 FROM report_sets rs WHERE rs.report_id = reports.report_id)`).run();
    if (changed.changes) {
      log.info('миграция: срезы классификации будут заполнены при пересчёте отчётов', {
        reports: changed.changes,
      });
    }
  } catch (error) {
    log.warn('миграция срезов классификации не выполнена', { error: error.message });
  }
}

/**
 * До отчётов на версию мог быть только один синхронизированный набор
 * (UNIQUE(source, version_id)). Снимки отчётов требуют хранить старые наборы,
 * поэтому ограничение снимается: таблица пересоздаётся, данные и set_id
 * сохраняются, старая копия остаётся как sync_sets_legacy_v1.
 */
function migrateSyncSetsAppendOnly(d) {
  try {
    const table = d.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'sync_sets'").get();
    if (!table?.sql) return;
    const hasUnique = /UNIQUE\s*\(\s*source\s*,\s*version_id\s*\)/i.test(table.sql);
    if (!hasUnique) return;
    const legacyExists = d.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sync_sets_legacy_v1'").get();
    if (legacyExists) {
      log.warn('миграция sync_sets: legacy-таблица уже существует, пропуск');
      return;
    }
    const tx = d.transaction(() => {
      d.exec('ALTER TABLE sync_sets RENAME TO sync_sets_legacy_v1');
      d.exec(`CREATE TABLE sync_sets (
        set_id           INTEGER PRIMARY KEY AUTOINCREMENT,
        source           TEXT NOT NULL DEFAULT 'tangl',
        model_id         TEXT,
        model_name       TEXT,
        version_id       TEXT NOT NULL,
        version_index    INTEGER,
        version_date     TEXT,
        elements         INTEGER NOT NULL DEFAULT 0,
        fields           INTEGER NOT NULL DEFAULT 0,
        field_names_json TEXT,
        synced_at        TEXT
      )`);
      d.exec(`INSERT INTO sync_sets(set_id, source, model_id, model_name, version_id, version_index,
        version_date, elements, fields, field_names_json, synced_at)
        SELECT set_id, source, model_id, model_name, version_id, version_index,
        version_date, elements, fields, field_names_json, synced_at FROM sync_sets_legacy_v1`);
    });
    tx();
    log.info('миграция sync_sets: UNIQUE(source, version_id) снят, наборы append-only');
  } catch (error) {
    log.warn('миграция sync_sets не выполнена', { error: error.message });
  }
}

export function getDb() {
  return db || openDb();
}

export function closeDb() {
  if (db) { db.close(); db = null; }
}

// ---- meta helpers ---------------------------------------------------------
export function metaGet(key, fallback = null) {
  const row = getDb().prepare('SELECT value FROM meta WHERE key = ?').get(key);
  return row ? row.value : fallback;
}

export function metaSet(key, value) {
  getDb().prepare('INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, value == null ? null : String(value));
}

// ---- stats ---------------------------------------------------------------
export function dbStats() {
  const d = getDb();
  const one = (sql) => d.prepare(sql).get()?.n ?? 0;
  return {
    models: one('SELECT COUNT(*) AS n FROM models'),
    versions: one('SELECT COUNT(*) AS n FROM model_versions'),
    syncedSets: one('SELECT COUNT(*) AS n FROM sync_sets'),
    elements: one('SELECT COUNT(*) AS n FROM elements'),
    matches: one('SELECT COUNT(*) AS n FROM element_matches'),
    types: one('SELECT COUNT(*) AS n FROM types'),
    positions: one('SELECT COUNT(*) AS n FROM positions'),
    reports: one('SELECT COUNT(*) AS n FROM reports'),
    reportMatches: one('SELECT COUNT(*) AS n FROM report_matches'),
    reportClassificationGaps: one('SELECT COUNT(*) AS n FROM report_classification_gaps'),
    reportVersions: one('SELECT COUNT(*) AS n FROM report_versions'),
  };
}

// ---- report versions -----------------------------------------------------
/** Счётчик версий отчёта и самая свежая версия (для реестра и шапки отчёта). */
export function reportVersionStats(reportId) {
  const d = getDb();
  const id = Number(reportId);
  const row = d.prepare('SELECT COUNT(*) AS n, MAX(version_index) AS max_index FROM report_versions WHERE report_id = ?')
    .get(id);
  const count = Number(row?.n) || 0;
  if (!count) return { count: 0, latest: null };
  const latest = d.prepare(`SELECT version_index, created_at, reason, label
    FROM report_versions WHERE report_id = ? ORDER BY version_index DESC LIMIT 1`).get(id);
  return {
    count,
    latest: latest
      ? {
          versionIndex: latest.version_index,
          createdAt: latest.created_at,
          reason: latest.reason,
          label: latest.label || null,
        }
      : null,
  };
}

// ---- models / versions ---------------------------------------------------
export function upsertModels(models, updatedAt) {
  const d = getDb();
  const upModel = d.prepare(`INSERT INTO models(model_id, name, external_model_id, data_json, updated_at)
    VALUES (@model_id, @name, @external_model_id, @data_json, @updated_at)
    ON CONFLICT(model_id) DO UPDATE SET
      name = excluded.name,
      external_model_id = excluded.external_model_id,
      data_json = excluded.data_json,
      updated_at = excluded.updated_at`);
  const upVersion = d.prepare(`INSERT INTO model_versions(version_id, model_id, version_index, date, total_elements_count, status, data_json)
    VALUES (@version_id, @model_id, @version_index, @date, @total_elements_count, @status, @data_json)
    ON CONFLICT(version_id) DO UPDATE SET
      model_id = excluded.model_id,
      version_index = excluded.version_index,
      date = excluded.date,
      total_elements_count = excluded.total_elements_count,
      status = excluded.status,
      data_json = excluded.data_json`);
  let versions = 0;
  const tx = d.transaction((items) => {
    for (const m of items) {
      const modelId = m.id ?? m.modelId ?? m.modelID ?? m.Id;
      if (!modelId) continue;
      upModel.run({
        model_id: modelId,
        name: m.name ?? m.Name ?? null,
        external_model_id: m.externalModelId ?? m.externalModelID ?? null,
        data_json: JSON.stringify(m),
        updated_at: updatedAt,
      });
      const list = Array.isArray(m.versions) ? m.versions : [];
      for (const v of list) {
        const versionId = v.id ?? v.versionId ?? v.Id;
        if (!versionId) continue;
        upVersion.run({
          version_id: versionId,
          model_id: modelId,
          version_index: v.versionIndex ?? v.index ?? null,
          date: v.date ?? null,
          total_elements_count: v.totalElementsCount ?? v.elementsCount ?? null,
          status: v.status ?? null,
          data_json: JSON.stringify(v),
        });
        versions++;
      }
    }
  });
  tx(models);
  return { models: models.length, versions };
}

export function listModels() {
  return getDb().prepare('SELECT * FROM models ORDER BY name').all();
}

export function getModel(modelId) {
  return getDb().prepare('SELECT * FROM models WHERE model_id = ?').get(modelId);
}

export function findModelsByName(name) {
  return getDb().prepare('SELECT * FROM models WHERE name = ? COLLATE NOCASE').all(name);
}

export function listVersions(modelId) {
  return getDb().prepare('SELECT * FROM model_versions WHERE model_id = ? ORDER BY COALESCE(version_index, 0) DESC, date DESC').all(modelId);
}

export function getVersion(versionId) {
  return getDb().prepare('SELECT * FROM model_versions WHERE version_id = ?').get(versionId);
}

// ---- sync sets -----------------------------------------------------------
export function listSyncSets() {
  return getDb().prepare('SELECT * FROM sync_sets ORDER BY set_id').all();
}

export function getSyncSet(setId) {
  return getDb().prepare('SELECT * FROM sync_sets WHERE set_id = ?').get(setId);
}

export function findSyncSetByVersion(versionId, source = 'tangl') {
  return getDb().prepare(`SELECT * FROM sync_sets WHERE version_id = ? AND source = ?
    ORDER BY set_id DESC LIMIT 1`).get(versionId, source);
}

export function syncSetReportRefs(setId) {
  return getDb().prepare('SELECT report_id FROM report_sets WHERE set_id = ? ORDER BY report_id').all(setId)
    .map((row) => row.report_id);
}

export function deleteSyncSet(setId) {
  const d = getDb();
  const tx = d.transaction(() => {
    d.prepare('DELETE FROM element_matches WHERE set_id = ?').run(setId);
    d.prepare('DELETE FROM report_matches WHERE set_id = ?').run(setId);
    d.prepare('DELETE FROM report_classification_gaps WHERE set_id = ?').run(setId);
    d.prepare('DELETE FROM elements WHERE set_id = ?').run(setId);
    d.prepare('DELETE FROM sync_sets WHERE set_id = ?').run(setId);
  });
  tx();
}

export function countSetRows(setId) {
  const d = getDb();
  return {
    elements: d.prepare('SELECT COUNT(*) AS n FROM elements WHERE set_id = ?').get(setId).n,
    matches: d.prepare('SELECT COUNT(*) AS n FROM element_matches WHERE set_id = ?').get(setId).n,
  };
}

export function rawDir(versionId) {
  return path.join(DATA_DIR, 'raw', versionId);
}

export function ensureRawDir(versionId) {
  const dir = rawDir(versionId);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export { DB_PATH };
