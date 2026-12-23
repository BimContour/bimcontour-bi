// Sync pipeline: multi-pass getTable -> join by Guid -> SQLite (append-only sets).
// Совпадения с позициями считаются в отчётах (report_matches), а не при синхронизации.
import fs from 'node:fs';
import path from 'node:path';
import { HTTP, BUILDING_FIELD, FLOOR_FIELD, RAW_DIR, ensureDirs } from './config.mjs';
import { fetchTable } from './tangl.mjs';
import { getColumnNames } from './catalog.mjs';
import * as db from './db.mjs';
import * as dwh from './sources/dwh.mjs';
import * as bimcontour from './sources/bimcontour.mjs';
import { SNAPSHOT_PLAN_FIELDS } from './semantic/snapshot-plan-data.mjs';
import { loadSeedMeta, computeFieldUnion } from './seeds.mjs';
import { toNumber, toText } from './matcher.mjs';
import { allPositionsFieldUnion } from './positions.mjs';
import { detectPendingData } from './domain/sync-pending.mjs';
import { ApiError, badRequest, conflict, notFound } from './errors.mjs';
import { createLogger } from './log.mjs';

const log = createLogger('sync');
const nowIso = () => new Date().toISOString();

// ---------------------------------------------------------------------------
// Job registry
// ---------------------------------------------------------------------------
const jobs = new Map();
let jobSeq = 0;
let activeJobId = null;
const MAX_JOBS = 20;

export class SyncJob {
  constructor(id, items) {
    this.id = id;
    this.state = 'queued';
    this.createdAt = nowIso();
    this.startedAt = null;
    this.finishedAt = null;
    this.stage = 'queued';
    this.progress = { done: 0, total: 0, percent: 0 };
    this.message = 'Задача в очереди';
    this.log = [];
    this.items = items.map((it) => ({ ...it, state: 'queued', elements: 0, matches: 0 }));
    this.result = null;
    this.error = null;
    this.listeners = new Set();
  }

  addLog(level, text) {
    const entry = { ts: nowIso(), level, text };
    this.log.push(entry);
    if (this.log.length > 500) this.log.splice(0, this.log.length - 500);
    this.broadcast();
  }

  setStage(stage, message) {
    this.stage = stage;
    if (message) this.message = message;
    this.broadcast();
  }

  setProgress(done, total, message) {
    this.progress = {
      done,
      total,
      percent: total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0,
    };
    if (message) this.message = message;
    this.broadcast();
  }

  broadcast() {
    if (!this.listeners.size) return;
    const snapshot = this.snapshot();
    for (const fn of [...this.listeners]) {
      try { fn('progress', snapshot); } catch { this.listeners.delete(fn); }
    }
  }

  subscribe(fn) {
    this.listeners.add(fn);
    try { fn('progress', this.snapshot()); } catch { /* ignore */ }
    return () => this.listeners.delete(fn);
  }

  finish(state, { result = null, error = null } = {}) {
    this.state = state;
    this.finishedAt = nowIso();
    this.result = result;
    this.error = error;
    if (state === 'done') {
      this.progress = { done: this.progress.total || this.progress.done, total: this.progress.total || this.progress.done, percent: 100 };
      this.message = 'Синхронизация завершена';
    }
    const event = state === 'done' ? 'done' : (state === 'cancelled' ? 'cancelled' : 'error');
    const snapshot = this.snapshot();
    for (const fn of [...this.listeners]) {
      try { fn(event, snapshot); } catch { /* ignore */ }
    }
    this.listeners.clear();
    log.info(`задача ${this.id}: ${state}`, { error });
  }

  snapshot() {
    return {
      jobId: this.id,
      state: this.state,
      startedAt: this.startedAt,
      finishedAt: this.finishedAt,
      stage: this.stage,
      progress: this.progress,
      message: this.message,
      log: this.log.slice(-200),
      items: this.items.map((it) => ({
        modelId: it.modelId,
        modelName: it.modelName,
        versionId: it.versionId,
        versionIndex: it.versionIndex,
        date: it.date,
        state: it.state,
        elements: it.elements,
        matches: it.matches,
        error: it.error || null,
      })),
      result: this.result,
      error: this.error,
    };
  }
}

export function createSyncJob(items) {
  const id = `sync-${Date.now()}-${++jobSeq}`;
  const job = new SyncJob(id, items);
  jobs.set(id, job);
  // prune old finished jobs
  if (jobs.size > MAX_JOBS) {
    for (const [jid, j] of jobs) {
      if (jobs.size <= MAX_JOBS) break;
      if (j.state === 'done' || j.state === 'error' || j.state === 'cancelled') jobs.delete(jid);
    }
  }
  return job;
}

export function getSyncJob(id) {
  return jobs.get(id) || null;
}

export function getActiveJob() {
  return activeJobId ? jobs.get(activeJobId) : null;
}

// ---------------------------------------------------------------------------
// Resolve sync request items (modelId/versionId/name -> concrete version)
// ---------------------------------------------------------------------------
function latestVersionOf(modelId) {
  const versions = db.listVersions(modelId);
  if (!versions.length) return null;
  return versions[0];
}

/** Локальный набор модели, если каталог Tangl её не знает (например, демо/mock). */
function findLocalSyncSet({ modelId, name }) {
  const wantedName = name ? String(name).trim() : '';
  return db.listSyncSets().find((set) => (
    (modelId && set.model_id === modelId) || (wantedName && set.model_name === wantedName)
  )) || null;
}

export function resolveSyncItems(body) {
  const itemsIn = Array.isArray(body?.items) ? body.items : [];
  if (!itemsIn.length) throw badRequest('bad_request', 'Поле items обязательно: [{ modelId | name, versionId? }]');
  const resolved = [];
  for (const it of itemsIn) {
    let model = null;
    if (it.modelId) model = db.getModel(it.modelId);
    if (!model && it.name) {
      const found = db.findModelsByName(String(it.name).trim());
      model = found[0] || null;
    }
    if (!model) {
      const label = it.modelId || (it.name ? String(it.name).trim() : '—');
      const local = findLocalSyncSet(it);
      if (local?.source === 'demo' || local?.source === 'mock') {
        throw conflict(
          'demo_model_not_syncable',
          `Модель «${local.model_name || label}» — демо-набор без источника в Tangl: синхронизация недоступна`,
          { modelId: local.model_id, versionId: local.version_id, source: local.source },
        );
      }
      throw notFound(
        'model_not_found',
        `Модель не найдена: ${label}. Обновите каталог моделей Tangl и повторите.`,
      );
    }

    let version = null;
    if (it.versionId) {
      version = db.getVersion(it.versionId);
      if (!version) throw notFound('version_not_found', `Версия не найдена: ${it.versionId}`);
      if (version.model_id !== model.model_id) {
        throw badRequest('version_model_mismatch', `Версия ${it.versionId} не принадлежит модели ${model.name}`);
      }
    } else {
      version = latestVersionOf(model.model_id);
      if (!version) throw notFound('version_not_found', `У модели ${model.name} нет версий — обновите список моделей (/api/models?refresh=1)`);
    }
    resolved.push({
      modelId: model.model_id,
      modelName: model.name,
      versionId: version.version_id,
      versionIndex: version.version_index,
      date: version.date,
      totalElementsCount: version.total_elements_count,
    });
  }
  return resolved;
}

/** Resolve sync items for the DWH source (only the latest version of each model is exposed there). */
async function resolveDwhItems(body) {
  const itemsIn = Array.isArray(body?.items) ? body.items : [];
  if (!itemsIn.length) throw badRequest('bad_request', 'Поле items обязательно: [{ modelId | name }]');
  let models;
  try {
    models = await dwh.listModels();
  } catch (e) {
    throw new ApiError(503, 'dwh_unavailable', e.message, e.details || null);
  }
  const resolved = [];
  for (const it of itemsIn) {
    let model = null;
    if (it.modelId) model = models.find((m) => m.id === it.modelId || m.name === it.modelId) || null;
    if (!model && it.name) model = models.find((m) => m.name === String(it.name).trim()) || null;
    if (!model) throw notFound('model_not_found', `Модель не найдена в DWH: ${it.modelId || it.name}`);
    const version = model.latest;
    if (!version?.id) throw notFound('version_not_found', `У модели ${model.name} нет версии в DWH`);
    if (it.versionId && it.versionId !== version.id) {
      throw notFound('version_not_found', `В DWH доступна только последняя версия ${version.id} модели ${model.name}`);
    }
    resolved.push({
      modelId: model.id,
      modelName: model.name,
      versionId: version.id,
      versionIndex: null,
      date: null,
      totalElementsCount: null,
    });
  }
  return resolved;
}

/**
 * Resolve sync items against BimContour Storage. Модели и версии читаются из
 * каталога хранилища; версия по умолчанию — последняя завершённая.
 */
async function resolveBimcontourItems(body) {
  const itemsIn = Array.isArray(body?.items) ? body.items : [];
  if (!itemsIn.length) throw badRequest('bad_request', 'Поле items обязательно: [{ modelId | name, versionId? }]');
  let catalog;
  try {
    catalog = await bimcontour.fetchCatalog();
  } catch (error) {
    if (error instanceof bimcontour.BimContourStorageError) {
      throw new ApiError(503, 'bimcontour_unavailable', error.message, error.extra || null);
    }
    throw error;
  }
  const resolved = [];
  for (const it of itemsIn) {
    let model = null;
    if (it.modelId) model = catalog.items.find((m) => m.id === it.modelId) || null;
    if (!model && it.name) {
      const wanted = String(it.name).trim().toLocaleLowerCase('ru');
      model = catalog.items.find((m) => String(m.name || '').toLocaleLowerCase('ru') === wanted) || null;
    }
    if (!model) {
      const label = it.modelId || (it.name ? String(it.name).trim() : '—');
      throw notFound(
        'model_not_found',
        `Модель BimContour не найдена: ${label}. Выгрузите её из Revit-плагина BimContour Exporter и повторите.`,
      );
    }
    const versions = Array.isArray(model.versions) ? model.versions : [];
    let version = null;
    if (it.versionId) {
      version = versions.find((v) => v.id === it.versionId) || null;
      if (!version) {
        const other = catalog.items.some((m) => m.id !== model.id && (m.versions || []).some((v) => v.id === it.versionId));
        if (other) throw badRequest('version_model_mismatch', `Версия ${it.versionId} не принадлежит модели ${model.name}`);
        throw notFound('version_not_found', `Версия BimContour не найдена: ${it.versionId}`);
      }
    } else {
      version = versions[0] || null;
      if (!version) throw notFound('version_not_found', `У модели BimContour ${model.name} нет завершённых версий`);
    }
    resolved.push({
      modelId: model.id,
      modelName: model.name,
      versionId: version.id,
      versionIndex: version.versionIndex ?? null,
      date: version.date ?? null,
      totalElementsCount: version.elements ?? version.totalElementsCount ?? null,
    });
  }
  return resolved;
}

/** Start an async sync job. Returns the job (already registered). */
export async function startSync(body) {
  assertSyncIdle();
  const source = body?.source ? String(body.source) : db.metaGet('active_source', 'tangl');
  if (!['tangl', 'dwh', 'bimcontour'].includes(source)) {
    throw badRequest('bad_source', 'source должен быть "tangl", "bimcontour" или "dwh"');
  }
  let items;
  if (source === 'dwh') items = await resolveDwhItems(body);
  else if (source === 'bimcontour') items = await resolveBimcontourItems(body);
  else items = resolveSyncItems(body);
  assertSyncIdle();
  const job = createSyncJob(items);
  const options = {
    force: Boolean(body?.options?.force),
    source,
  };
  activeJobId = job.id;
  setImmediate(() => {
    runJob(job, options)
      .catch((e) => {
        log.error('задача упала', { jobId: job.id, error: e.message, stack: e.stack });
        if (!job.finishedAt) job.finish('error', { error: { code: e.code || 'sync_failed', message: e.message, details: e.details || null } });
      })
      .finally(() => { if (activeJobId === job.id) activeJobId = null; });
  });
  return job;
}

function assertSyncIdle() {
  const job = jobs.get(activeJobId);
  if (job?.state === 'queued' || job?.state === 'running') {
    throw conflict('sync_in_progress', `Уже выполняется синхронизация ${job.id}`, { jobId: job.id });
  }
}

async function runJob(job, options) {
  job.state = 'running';
  job.startedAt = nowIso();
  job.addLog('info', `Старт синхронизации: ${job.items.length} версия(й), источник ${options.source}${options.force ? ', force' : ''}`);
  const sets = [];
  const errors = [];

  for (const item of job.items) {
    const idx = job.items.indexOf(item);
    try {
      item.state = 'running';
      const res = await syncItem(job, item, idx, options);
      if (res) sets.push(res);
    } catch (e) {
      item.state = 'error';
      item.error = { code: e.code || 'sync_failed', message: e.message };
      errors.push({ versionId: item.versionId, code: e.code || 'sync_failed', message: e.message });
      job.addLog('error', `Ошибка версии ${item.versionId}: ${e.message}`);
      log.error('ошибка синхронизации версии', { versionId: item.versionId, error: e.message, stack: e.stack });
    }
  }

  if (errors.length) {
    job.finish('error', { result: { sets }, error: { code: errors[0].code, message: errors[0].message, details: errors } });
  } else {
    job.finish('done', { result: { sets } });
  }
}

function chunk(arr, n) {
  const out = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
}

function saveRaw(versionId, name, payload) {
  try {
    const dir = path.join(RAW_DIR, versionId);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, name), JSON.stringify(payload));
  } catch (e) {
    log.warn('не удалось сохранить raw-ответ', { versionId, name, error: e.message });
  }
}

/**
 * Старые наборы могли сохранить ответ Tangl с «PENDING…» до появления проверки.
 * Такой набор не должен приводить к пропуску версии навсегда: при повторной
 * синхронизации его нужно перезагрузить.
 */
function existingSetIsPending(setId) {
  const rows = db.getDb().prepare('SELECT data_json FROM elements WHERE set_id = ? LIMIT 200').all(setId);
  if (!rows.length) return false;
  const sample = [];
  for (const row of rows) {
    try {
      const data = JSON.parse(row.data_json);
      if (data && typeof data === 'object') sample.push(data);
    } catch {
      /* повреждённый JSON не повод считать набор PENDING */
    }
  }
  if (!sample.length) return false;
  return detectPendingData(sample, Object.keys(sample[0])).pending;
}

// ---------------------------------------------------------------------------
// One version sync
// ---------------------------------------------------------------------------
async function syncItem(job, item, idx, options) {
  const versionId = item.versionId;
  let existing = db.findSyncSetByVersion(versionId, options.source);

  if (existing && !options.force && existingSetIsPending(existing.set_id)) {
    job.addLog('warn', `${item.modelName}: набор #${existing.set_id} содержит «PENDING…» — версия будет загружена заново`);
    existing = null;
  }

  if (existing && !options.force) {
    item.state = 'skipped';
    item.elements = existing.elements;
    job.addLog('info', `${item.modelName}: версия ${item.versionIndex ?? versionId} уже синхронизирована (set #${existing.set_id}, ${existing.elements} элементов) — пропуск (force=1 для повторной загрузки)`);
    job.setProgress(job.progress.done + 1, job.progress.total || 1, `${item.modelName}: пропуск (уже синхронизировано)`);
    return { setId: existing.set_id, modelId: item.modelId, versionId, elements: existing.elements, fields: existing.fields, skipped: true };
  }

  // ---- prepare --------------------------------------------------------------
  job.setStage('prepare', `${item.modelName}: подготовка набора полей`);
  const meta = loadSeedMeta();
  // Поля нужны всем отчётам сразу: в выборку попадает union условий/формул/колонок.
  const planFields = options.source === 'bimcontour' ? [...SNAPSHOT_PLAN_FIELDS, 'Plan.Kind'] : SNAPSHOT_PLAN_FIELDS;
  const { fields, batches } = computeFieldUnion([], meta, [...allPositionsFieldUnion(), ...planFields]);
  // Catalog is informational only: Tangl returns requested properties even when columnNames does not list them.
  try {
    const availableNames = options.source === 'dwh'
      ? await dwh.columns(versionId)
      : options.source === 'bimcontour'
        ? await bimcontour.columns(versionId)
        : await getColumnNames(versionId);
    const available = new Set(availableNames);
    const absent = fields.filter((f) => !available.has(f));
    const catalogLabel = options.source === 'dwh'
      ? 'В DWH-таблице'
      : options.source === 'bimcontour' ? 'В выгрузке BimContour' : 'В каталоге версии';
    if (absent.length) job.addLog('warn', `${catalogLabel} нет полей (${absent.length}), запрашиваем всё равно: ${absent.join('; ')}`);
  } catch (e) {
    job.addLog('warn', `каталог полей недоступен (${e.message}) — проверка пропущена`);
  }
  if (!batches.length) throw new ApiError(500, 'no_fields', 'Не удалось собрать набор полей для синхронизации');
  job.addLog('info', `Полей: ${fields.length} (${batches.length} проход(ов) по ≤${HTTP.batchSize}), ядро полей: ${(meta.coreFields || []).length}. Совпадения с позициями будут рассчитаны при открытии отчёта.`);
  const expectedCount = Number(item.totalElementsCount) || null;

  const perItemWeight = 1 + batches.length + 1 + 1; // prepare + fetch passes + join + save
  let totalWeight = job.progress.total;
  if (!totalWeight) {
    totalWeight = job.items.reduce((acc, it, i) => acc + (i === idx ? perItemWeight : 1 + 1 + 1 + 1), 0);
    job.progress.total = totalWeight;
  }
  let done = job.progress.done + 1;
  job.setProgress(done, totalWeight, `${item.modelName}: поля подготовлены (${fields.length}, ${batches.length} проход(ов))`);

  // ---- fetch ---------------------------------------------------------------
  job.setStage('fetch', `${item.modelName}: загрузка данных`);
  const rowsByGuid = new Map();
  const passStats = [];
  let duplicates = 0;
  let invalidRows = 0;
  let firstPassValid = 0;

  for (let pass = 0; pass < batches.length; pass++) {
    const batch = batches[pass];
    const passLabel = options.source === 'dwh' ? 'DWH SELECT' : options.source === 'bimcontour' ? 'BimContour' : 'getTable';
    job.setStage('fetch', `${item.modelName}: ${passLabel} ${batch.length} полей (${pass + 1}/${batches.length})`);
    job.addLog('info', `${passLabel} проход ${pass + 1}/${batches.length}: ${batch.length} полей`);
    const t0 = Date.now();
    const res = options.source === 'dwh'
      ? await dwh.fetchTable(versionId, item.modelName, batch)
      : options.source === 'bimcontour'
        ? await bimcontour.fetchTable(versionId, batch)
        : await fetchTable(versionId, batch, { retries: HTTP.retries });
    const elapsed = Date.now() - t0;
    // BimContour Storage уже хранит строки исходной версии — raw-копия не нужна.
    if (options.source !== 'bimcontour') saveRaw(versionId, `${options.source}-pass-${pass}.json`, res.rows);

    const valid = [];
    for (const row of res.rows) {
      const guid = toText(row.Guid);
      const elNum = toNumber(row.ElNum);
      if (!guid || elNum === null) { invalidRows++; continue; }
      valid.push(row);
    }
    const pending = detectPendingData(valid, batch);
    if (res.isReady === false || pending.pending) {
      const sourceLabel = options.source === 'dwh' ? 'DWH' : options.source === 'bimcontour' ? 'BimContour' : 'Tangl';
      job.addLog(
        'warn',
        `${item.modelName}: ${sourceLabel} вернул незавершённые данные «PENDING…» `
        + `(${pending.pendingRows}/${valid.length} строк, ${pending.pendingCells}/${pending.totalCells} ячеек) — набор не сохранён`,
      );
      throw new ApiError(
        503,
        'data_pending',
        `Данные версии «${item.modelName}» ещё не готовы в ${sourceLabel} (PENDING…) — повторите «Обновить данные» позже`,
        {
          versionId,
          modelName: item.modelName,
          versionIndex: item.versionIndex ?? null,
          pass: pass + 1,
          rows: valid.length,
          pendingRows: pending.pendingRows,
          pendingCells: pending.pendingCells,
          totalCells: pending.totalCells,
          isReady: res.isReady ?? null,
        },
      );
    }
    if (pass === 0) {
      firstPassValid = valid.length;
      for (const row of valid) {
        const guid = String(row.Guid).trim();
        if (rowsByGuid.has(guid)) { duplicates++; continue; }
        rowsByGuid.set(guid, row);
      }
    } else {
      let merged = 0;
      let notFoundInFirst = 0;
      for (const row of valid) {
        const guid = String(row.Guid).trim();
        const base = rowsByGuid.get(guid);
        if (!base) { notFoundInFirst++; continue; }
        for (const f of batch) {
          if (row[f] !== undefined) base[f] = row[f];
        }
        merged++;
      }
      if (notFoundInFirst) {
        job.addLog('warn', `проход ${pass + 1}: ${notFoundInFirst} строк не найдены в первом проходе по Guid`);
      }
      passStats.push({ pass: pass + 1, raw: res.rows.length, valid: valid.length, merged, elapsedMs: elapsed, attempts: res.attempts });
    }
    const statLine = `проход ${pass + 1}: строк ${res.rows.length}, валидных ${valid.length}, ${(elapsed / 1000).toFixed(1)} c, попыток ${res.attempts}`;
    job.addLog(valid.length === firstPassValid || pass === 0 ? 'info' : 'warn', statLine);
    done += 1;
    job.setProgress(done, totalWeight, `${item.modelName}: ${passLabel} ${pass + 1}/${batches.length} (${(elapsed / 1000).toFixed(1)} c)`);
  }

  if (invalidRows) job.addLog('warn', `Отфильтровано «model data» строк: ${invalidRows} (пустой Guid или нечисловой ElNum)`);
  if (duplicates) job.addLog('warn', `Дубликатов Guid в первом проходе: ${duplicates}`);
  for (const st of passStats) {
    if (st.valid !== firstPassValid) {
      job.addLog('warn', `Расхождение количества строк между проходами: проход 1 = ${firstPassValid}, проход ${st.pass} = ${st.valid}`);
    }
  }

  // ---- join ----------------------------------------------------------------
  job.setStage('join', `${item.modelName}: склейка по Guid`);
  const joined = [...rowsByGuid.values()];
  if (expectedCount && joined.length !== expectedCount) {
    job.addLog('warn', `Количество элементов ${joined.length} не совпадает с totalElementsCount ${expectedCount}`);
  }
  const elements = options.source === 'bimcontour' ? joined.filter((row) => row['Plan.Kind'] !== 'grid') : joined;
  if (!elements.length) {
    throw new ApiError(502, 'empty_table', 'Данные версии ещё не готовы или пусты: getTable вернул 0 валидных строк — повторите «Обновить данные» позже');
  }
  job.addLog('info', `Склеено элементов: ${elements.length} (ожидалось ${expectedCount ?? '—'})`);
  done += 1;
  job.setProgress(done, totalWeight, `${item.modelName}: склеено ${elements.length} элементов`);

  // ---- save ----------------------------------------------------------------
  job.setStage('save', `${item.modelName}: сохранение ${elements.length} элементов`);
  const d = db.getDb();
  const now = nowIso();
  const setInfo = d.prepare(`INSERT INTO sync_sets(source, model_id, model_name, version_id, version_index, version_date, elements, fields, field_names_json, synced_at)
    VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`).run(
    options.source, item.modelId, item.modelName, versionId, item.versionIndex ?? null, item.date ?? null,
    fields.length, JSON.stringify(fields), now,
  );
  const setId = Number(setInfo.lastInsertRowid);
  item._setId = setId;
  job.addLog('info', `Создан набор #${setId}${existing ? ` (прежний набор #${existing.set_id} сохранён для снимков отчётов)` : ''}`);

  const insertElement = d.prepare(`INSERT INTO elements(set_id, guid, element_guid, revit_id, el_num, name, type, category, is_ref, model_version_id, building, floor, data_json)
    VALUES (@set_id, @guid, @element_guid, @revit_id, @el_num, @name, @type, @category, @is_ref, @model_version_id, @building, @floor, @data_json)`);
  const txElements = d.transaction((rows) => { for (const r of rows) insertElement.run(r); });

  // insert elements in batches
  try {
    const ELEM_BATCH = 1000;
    let elemBuf = [];
    for (const row of elements) {
      const data = {};
      for (const f of fields) {
        if (row[f] !== undefined) data[f] = row[f];
      }
      elemBuf.push({
        set_id: setId,
        guid: String(row.Guid).trim(),
        element_guid: toText(row.ElementGuid),
        // Id из Tangl getTable — ID элемента Revit (показывается в «Элементах статьи»).
        revit_id: toText(row.Id),
        el_num: toNumber(row.ElNum),
        name: row.Name ?? null,
        type: row.Type ?? null,
        category: row.Category ?? null,
        is_ref: row.IsRef ? 1 : 0,
        model_version_id: row.ModelVersionId ?? versionId,
        building: toText(row[BUILDING_FIELD]),
        floor: toText(row[FLOOR_FIELD]),
        data_json: JSON.stringify(data),
      });
      if (elemBuf.length >= ELEM_BATCH) { txElements(elemBuf); elemBuf = []; }
    }
    if (elemBuf.length) txElements(elemBuf);
  } catch (e) {
    db.deleteSyncSet(setId);
    throw new ApiError(500, 'save_failed', `Не удалось сохранить элементы: ${e.message}`);
  }
  job.addLog('info', `Сохранено элементов: ${elements.length}`);

  // ---- save (finalize set) -------------------------------------------------
  job.setStage('save', `${item.modelName}: фиксация набора #${setId}`);
  d.prepare('UPDATE sync_sets SET elements = ?, fields = ? WHERE set_id = ?').run(elements.length, fields.length, setId);
  item.elements = elements.length;
  item.matches = 0;
  item.state = 'done';
  done += 1;
  job.setProgress(done, totalWeight, `${item.modelName}: готово (${elements.length} элементов)`);
  job.addLog('info', `Набор #${setId} готов: ${elements.length} элементов, полей ${fields.length}. Снимки отчётов не меняются автоматически — обновите отчёт вручную.`);

  return { setId, modelId: item.modelId, versionId, elements: elements.length, fields: fields.length, matches: 0, classified: 0 };
}
