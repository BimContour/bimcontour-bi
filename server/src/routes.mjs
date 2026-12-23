// REST API routes (contract: docs/API.md).
import fs from 'node:fs';
import path from 'node:path';
import { APP, PORT, TANGL, WEB_DIST, RAW_DIR } from './config.mjs';
import * as db from './db.mjs';
import * as dwh from './sources/dwh.mjs';
import * as bimcontour from './sources/bimcontour.mjs';
import { getBimContourViewerLevels } from './semantic/bimcontour-plan.mjs';
import { getTokenInfo } from './token.mjs';
import { fetchMetaModelsList } from './tangl.mjs';
import { getColumnNames, buildColumnsPayload, clearColumnCache } from './catalog.mjs';
import { loadSeedMeta, computeFieldUnion } from './seeds.mjs';
import {
  getPositions, getPositionsMeta, validatePositions, normalizePosition, savePositions,
  resetPositionsFromSeed, syncTypesFromPositions, resolvePositionTypes, recalculateReport,
  getPositionsStats, previewPositions, positionsFieldUnion, compilePositions, moveSheetPositions,
} from './positions.mjs';
import {
  buildPositionsParameterTable, buildPositionsParameterWorkbook, buildReportModelFile,
  buildReportModelWorkbook,
} from './positions-export.mjs';
import {
  createReport, createReportSheet, deleteReportSheet, getReportDetail, listReports,
  refreshReportSets, renameReportSheet, reportTypeOptions, requireReport, setReportModels, updateReport,
  REPORT_TYPE_LABELS,
} from './reports.mjs';
import {
  getGeneralReport, getElementsReport, getElementIds, getBuildingElementIds,
  getSelectionIndex, parseIdList, parseSetIds,
} from './report.mjs';
import { withReportCache } from './report-cache.mjs';
import { buildReportDataWorkbook } from './report-export.mjs';
import {
  getSemanticPage, getSemanticPageElements, getSemanticPagePlan, getTanglPlanElements,
} from './semantic-pages.mjs';
import {
  captureReportVersion, getReportVersionDetail, listReportVersions, restoreReportVersion,
} from './report-versions.mjs';
import { startSync, getSyncJob, resolveSyncItems } from './sync.mjs';
import { ApiError, badRequest, notFound, conflict } from './errors.mjs';
import { createLogger } from './log.mjs';
import { listExternalCalculations, resolveExternalCalculation } from './external-dovnos.mjs';
import {
  deleteReportProductExplication, getReportDataSources, saveReportProductExplication,
} from './report-sources.mjs';

const log = createLogger('api');
const startedAt = Date.now();

const SOURCES = {
  tangl: { available: true },
  bimcontour: { available: true },
  dwh: { available: false, reason: 'DWH-источник не реализован в v1 (отдельная задача task-5)' },
};

// ---------------------------------------------------------------------------
// Models cache
// ---------------------------------------------------------------------------
let modelsRefreshPromise = null;

export async function refreshModels() {
  if (modelsRefreshPromise) return modelsRefreshPromise;
  modelsRefreshPromise = (async () => {
    const { models, elapsedMs } = await fetchMetaModelsList();
    const updatedAt = new Date().toISOString();
    const res = db.upsertModels(models, updatedAt);
    db.metaSet('models_updated_at', updatedAt);
    log.info('список моделей обновлён', { ...res, elapsedMs });
    return { ...res, elapsedMs, updatedAt };
  })();
  try {
    return await modelsRefreshPromise;
  } finally {
    modelsRefreshPromise = null;
  }
}

function setsByVersionMap() {
  const map = new Map();
  for (const s of db.listSyncSets()) map.set(s.version_id, s);
  return map;
}

function parseModelJson(row) {
  try { return row?.data_json ? JSON.parse(row.data_json) : {}; } catch { return {}; }
}

function mapModelRow(row, setMap, allVersions) {
  const m = parseModelJson(row);
  const versions = (Array.isArray(m.versions) ? m.versions : []).map((v) => ({
    id: v.id,
    versionIndex: v.versionIndex ?? null,
    date: v.date ?? null,
    totalElementsCount: v.totalElementsCount ?? v.elementsCount ?? null,
    status: v.status ?? v.desc ?? null,
    synced: setMap.has(v.id),
  }));
  versions.sort((a, b) => (Number(b.versionIndex) || 0) - (Number(a.versionIndex) || 0) || String(b.date || '').localeCompare(String(a.date || '')));
  const latest = versions[0] || null;
  const latestSet = latest ? setMap.get(latest.id) : null;
  return {
    id: row.model_id,
    name: row.name,
    externalModelId: row.external_model_id,
    versionsCount: versions.length,
    versions: allVersions ? versions : (latest ? [latest] : []),
    latest,
    synced: latestSet ? {
      setId: latestSet.set_id,
      elements: latestSet.elements,
      syncedAt: latestSet.synced_at,
      fields: latestSet.fields,
      source: latestSet.source,
    } : null,
  };
}

/**
 * Приводит ответ каталога BimContour Storage к формату /api/models BI:
 * добавляет признак synced (набор уже материализован в sync_sets) и сортировку.
 */
function mapNativeCatalog(catalog, setMap) {
  return (catalog.items || []).map((model) => {
    const versions = (model.versions || []).map((version) => {
      const set = setMap.get(version.id);
      return {
        id: version.id,
        versionIndex: version.versionIndex ?? null,
        date: version.date ?? null,
        totalElementsCount: version.totalElementsCount ?? version.elements ?? null,
        status: version.status || 'completed',
        completedAt: version.completedAt ?? null,
        elements: version.elements ?? version.totalElementsCount ?? 0,
        fields: version.fields ?? 0,
        geometryElements: version.geometryElements ?? 0,
        synced: Boolean(set && set.source === 'bimcontour'),
      };
    });
    const latest = versions[0] || null;
    const latestSet = latest ? setMap.get(latest.id) : null;
    return {
      id: model.id,
      name: model.name,
      externalModelId: model.externalModelId ?? null,
      versionsCount: versions.length,
      versions,
      latest,
      synced: latestSet && latestSet.source === 'bimcontour' ? {
        setId: latestSet.set_id,
        elements: latestSet.elements,
        syncedAt: latestSet.synced_at,
        fields: latestSet.fields,
        source: 'bimcontour',
      } : null,
    };
  });
}

// ---------------------------------------------------------------------------
// Status payload
// ---------------------------------------------------------------------------
function rawStats() {
  try {
    let bytes = 0;
    let files = 0;
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(p);
        else if (entry.isFile()) { files++; bytes += fs.statSync(p).size; }
      }
    };
    walk(RAW_DIR);
    return { bytes, files };
  } catch {
    return { bytes: 0, files: 0 };
  }
}

async function statusPayload({ forceDwh = false } = {}) {
  const token = getTokenInfo();
  const stats = db.dbStats();
  const activeSource = db.metaGet('active_source', 'tangl');
  const dwhInfo = await dwh.checkAvailability({ force: forceDwh });
  const bimcontourInfo = await bimcontour.checkAvailability();
  const raw = rawStats();
  return {
    app: { name: APP.name, version: APP.version, port: PORT },
    token,
    sources: {
      tangl: { available: token.valid, ...(token.valid ? {} : { reason: token.error?.message || 'токен недоступен' }) },
      bimcontour: bimcontourInfo,
      dwh: {
        available: dwhInfo.available,
        reason: dwhInfo.reason,
        checkedAt: dwhInfo.checkedAt,
        ...(dwhInfo.available
          ? { db: dwhInfo.db, modelsCount: dwhInfo.modelsCount, valueColumns: dwhInfo.valueColumns, k01Rows: dwhInfo.k01Rows }
          : { errorNumber: dwhInfo.errorNumber ?? null }),
      },
    },
    activeSource,
    db: {
      models: stats.models,
      versions: stats.versions,
      syncedSets: stats.syncedSets,
      elements: stats.elements,
      matches: stats.matches,
      types: stats.types,
      positions: stats.positions,
      reports: stats.reports,
      reportMatches: stats.reportMatches,
      reportVersions: stats.reportVersions,
      rawBytes: raw.bytes,
      rawFiles: raw.files,
    },
  };
}

// ---------------------------------------------------------------------------
// Sorting helpers for /api/models (task-11)
// ---------------------------------------------------------------------------
const MODEL_SORT_KEYS = ['name', 'versions', 'date', 'elements', 'synced'];

function sortModels(items, sortKey, dir, valueOf, nameOf) {
  const mul = dir === 'desc' ? -1 : 1;
  items.sort((a, b) => {
    const va = valueOf(a);
    const vb = valueOf(b);
    let cmp;
    if (typeof va === 'number' || typeof vb === 'number') cmp = (Number(va) || 0) - (Number(vb) || 0);
    else cmp = String(va ?? '').localeCompare(String(vb ?? ''), 'ru');
    if (cmp !== 0) return cmp * mul;
    return String(nameOf(a) ?? '').localeCompare(String(nameOf(b) ?? ''), 'ru');
  });
  return items;
}

function reportIdFromRequest(req) {
  const id = Number(req.params?.reportId);
  if (!Number.isInteger(id) || id <= 0) throw badRequest('bad_report_id', 'Некорректный reportId');
  requireReport(id);
  return id;
}

// ---------------------------------------------------------------------------
// Нормализация параметров для ключа серверного кэша отчёта (report-cache.mjs)
// ---------------------------------------------------------------------------
/** Нормализованные setIds: parseSetIds → отсортированная строка ('' — все наборы). */
function cacheSetIdsKey(raw) {
  const parsed = parseSetIds(raw);
  return parsed ? [...parsed].sort((a, b) => a - b).join(',') : '';
}

function cacheTextKey(raw) {
  return raw === undefined || raw === null ? '' : String(raw).trim();
}

function cacheBoolKey(raw) {
  return ['1', 'true', 'yes'].includes(String(raw ?? '').toLowerCase());
}

/** Стабильный JSON (ключи объектов отсортированы) — для select и т.п. */
function stableJsonKey(value) {
  if (Array.isArray(value)) return `[${value.map(stableJsonKey).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort()
      .map((key) => `${JSON.stringify(key)}:${stableJsonKey(value[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** select: JSON-строка/объект → стабильная строка (эквивалентные JSON дают один ключ). */
function cacheSelectKey(raw) {
  if (raw === undefined || raw === null) return '';
  if (typeof raw === 'object') return stableJsonKey(raw);
  const textValue = String(raw).trim();
  if (!textValue) return '';
  try {
    return stableJsonKey(JSON.parse(textValue));
  } catch {
    return textValue; // невалидный JSON: ошибку 400 вернёт compute, в кэш не попадёт
  }
}

/** Эффективный limit как в getElementIds (чтобы limit=5000 и отсутствие limit совпадали). */
function cacheLimitKey(raw, fallback = 5000, max = 50000) {
  return Math.min(Math.max(Number(raw) || fallback, 1), max);
}

function cacheOffsetKey(raw) {
  return Math.max(Number(raw) || 0, 0);
}

/**
 * Сохранить версию отчёта после изменения. Сбой снимка не должен ломать основную
 * операцию: отчёт уже сохранён, версия — вспомогательная история.
 */
function rememberReportVersion(reportId, reason, options = {}) {
  try {
    return captureReportVersion(reportId, { reason, ...options });
  } catch (error) {
    log.warn('версия отчёта не сохранена', { reportId, reason, error: error.message });
    return null;
  }
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------
export async function registerRoutes(app) {
  // ---- health ------------------------------------------------------------
  app.get('/api/health', async () => ({ ok: true, uptimeSec: Math.round((Date.now() - startedAt) / 1000) }));

  // ---- status ------------------------------------------------------------
  app.get('/api/status', async () => statusPayload());

  app.post('/api/status/refresh-token', async () => {
    const { readToken } = await import('./token.mjs');
    readToken(true);
    dwh.clearProbeCache();
    return statusPayload({ forceDwh: true });
  });

  app.get('/api/sources/active', async () => {
    const dwhInfo = await dwh.checkAvailability();
    const bimcontourInfo = await bimcontour.checkAvailability();
    return {
      activeSource: db.metaGet('active_source', 'tangl'),
      sources: {
        tangl: { available: getTokenInfo().valid },
        bimcontour: bimcontourInfo,
        dwh: { available: dwhInfo.available, reason: dwhInfo.reason, checkedAt: dwhInfo.checkedAt },
      },
    };
  });

  app.put('/api/sources/active', async (req) => {
    const source = String(req.body?.source || '').trim();
    if (!['tangl', 'dwh', 'bimcontour'].includes(source)) {
      throw badRequest('bad_source', 'source должен быть "tangl", "bimcontour" или "dwh"');
    }
    if (source === 'bimcontour') {
      const info = await bimcontour.checkAvailability();
      if (!info.available) {
        throw new ApiError(409, 'bimcontour_unavailable', 'BimContour Storage недоступен: ' + info.reason, {
          reason: info.reason,
          url: 'BIMCONTOUR_STORAGE_URL',
        });
      }
    }
    if (source === 'dwh') {
      const info = await dwh.checkAvailability();
      if (!info.available) {
        throw conflict('dwh_not_available', 'DWH недоступен: ' + info.reason, {
          reason: info.reason,
          errorNumber: info.errorNumber ?? null,
        });
      }
    }
    db.metaSet('active_source', source);
    return { ok: true, activeSource: source };
  });

  // ---- models ------------------------------------------------------------
  app.get('/api/models', async (req) => {
    const search = String(req.query?.search || '').trim().toLowerCase();
    const page = Math.max(1, Number(req.query?.page) || 1);
    const pageSize = Math.min(500, Math.max(1, Number(req.query?.pageSize) || 50));
    const allVersions = String(req.query?.allVersions || '0') === '1';
    const refresh = String(req.query?.refresh || '0') === '1';
    const sortRaw = req.query?.sort !== undefined && req.query?.sort !== null ? String(req.query.sort).trim() : '';
    const dirRaw = req.query?.dir !== undefined && req.query?.dir !== null ? String(req.query.dir).trim().toLowerCase() : '';
    if (sortRaw && !MODEL_SORT_KEYS.includes(sortRaw)) {
      throw badRequest('bad_sort', 'Неизвестная сортировка «' + sortRaw + '»; допустимо: ' + MODEL_SORT_KEYS.join('|'));
    }
    if (dirRaw && !['asc', 'desc'].includes(dirRaw)) throw badRequest('bad_dir', 'dir должен быть asc или desc');
    const sortKey = sortRaw || 'date';
    const dir = dirRaw || (sortRaw ? 'asc' : 'desc');
    const hasCache = db.dbStats().models > 0;
    const activeSource = db.metaGet('active_source', 'tangl');

    // BimContour source: каталог отдельного сервиса BimContour Storage.
    if (activeSource === 'bimcontour') {
      let catalog;
      try {
        catalog = await bimcontour.fetchCatalog({ search });
      } catch (e) {
        throw new ApiError(503, 'bimcontour_unavailable', e.message || 'BimContour Storage недоступен', e.extra || null);
      }
      const setMap = setsByVersionMap();
      const mapped = mapNativeCatalog(catalog, setMap);
      if (sortKey) {
        sortModels(mapped, sortKey, dir, (m) => {
          switch (sortKey) {
            case 'name': return m.name || '';
            case 'versions': return m.versionsCount || 0;
            case 'date': return m.latest?.date || '';
            case 'elements': return m.latest?.totalElementsCount ?? -1;
            case 'synced': return m.synced ? 1 : 0;
            default: return '';
          }
        }, (m) => m.name);
      }
      return {
        updatedAt: catalog.updatedAt ?? null,
        source: 'bimcontour',
        sort: sortKey,
        dir,
        total: mapped.length,
        page,
        pageSize,
        items: mapped.slice((page - 1) * pageSize, page * pageSize).map((model) => ({
          ...model,
          versions: allVersions ? model.versions : (model.latest ? [model.latest] : []),
        })),
      };
    }

    // Optional DWH source: same response shape when an external adapter is configured.
    if (activeSource === 'dwh') {
      if (refresh) dwh.clearProbeCache();
      let dwhModels;
      try {
        dwhModels = await dwh.listModels();
      } catch (e) {
        throw new ApiError(503, 'dwh_unavailable', 'DWH недоступен: ' + e.message, e.details || null);
      }
      const dwhSetMap = setsByVersionMap();
      const dwhFiltered = search ? dwhModels.filter((m) => String(m.name || '').toLowerCase().includes(search)) : dwhModels;
      if (sortKey) {
        sortModels(dwhFiltered, sortKey, dir, (m) => {
          switch (sortKey) {
            case 'name': return m.name || '';
            case 'versions': return (m.versions || []).length;
            case 'date': return m.latest?.date || '';
            case 'elements': return m.latest?.totalElementsCount ?? -1;
            case 'synced': return m.latest && dwhSetMap.has(m.latest.id) ? 1 : 0;
            default: return '';
          }
        }, (m) => m.name);
      }
      const dwhPage = dwhFiltered.slice((page - 1) * pageSize, page * pageSize);
      return {
        updatedAt: db.metaGet('models_updated_at', null),
        source: 'dwh',
        sort: sortKey,
        dir,
        total: dwhFiltered.length,
        page,
        pageSize,
        items: dwhPage.map((m) => {
          const set = m.latest ? dwhSetMap.get(m.latest.id) : null;
          return {
            id: m.id,
            name: m.name,
            externalModelId: m.externalModelId,
            versionsCount: m.versions.length,
            versions: allVersions ? m.versions : m.versions.slice(0, 1),
            latest: m.latest,
            synced: set ? { setId: set.set_id, elements: set.elements, syncedAt: set.synced_at, fields: set.fields, source: 'dwh' } : null,
          };
        }),
      };
    }

    if (refresh || !hasCache) {
      try {
        await refreshModels();
      } catch (e) {
        if (!hasCache) {
          throw new ApiError(503, 'tangl_unavailable', 'Не удалось получить список моделей из Tangl: ' + e.message);
        }
        log.warn('refresh моделей не удался, отдаю кэш', { error: e.message });
      }
    }

    const setMap = setsByVersionMap();
    const rows = db.listModels();
    const filtered = search ? rows.filter((r) => String(r.name || '').toLowerCase().includes(search)) : rows;
    const total = filtered.length;
    const updatedAt = db.metaGet('models_updated_at', null);

    const mapped = filtered.map((r) => mapModelRow(r, setMap, allVersions));
    sortModels(mapped, sortKey, dir, (m) => {
      switch (sortKey) {
        case 'name': return m.name || '';
        case 'versions': return m.versionsCount || 0;
        case 'date': return m.latest?.date || '';
        case 'elements': return m.latest?.totalElementsCount ?? -1;
        case 'synced': return m.synced ? 1 : 0;
        default: return '';
      }
    }, (m) => m.name);
    const slice = mapped.slice((page - 1) * pageSize, page * pageSize);
    return {
      updatedAt,
      sort: sortKey,
      dir,
      total,
      page,
      pageSize,
      items: slice,
    };
  });

  app.get('/api/models/:modelId/versions', async (req) => {
    if (bimcontour.isNativeModelId(req.params.modelId)) {
      const setMap = setsByVersionMap();
      try {
        const versions = await bimcontour.listVersions(req.params.modelId);
        const model = (await bimcontour.fetchCatalog()).items.find((item) => item.id === req.params.modelId);
        return {
          modelId: req.params.modelId,
          modelName: model?.name ?? null,
          items: versions.map((v) => ({
            id: v.id,
            versionIndex: v.versionIndex ?? null,
            date: v.date ?? null,
            totalElementsCount: v.totalElementsCount ?? v.elements ?? null,
            status: v.status || 'completed',
            elements: v.elements ?? v.totalElementsCount ?? 0,
            geometryElements: v.geometryElements ?? 0,
            synced: Boolean(setMap.get(v.id) && setMap.get(v.id).source === 'bimcontour'),
          })),
        };
      } catch (e) {
        if (e instanceof bimcontour.BimContourStorageError && e.extra?.status === 404) {
          throw notFound('model_not_found', `Модель не найдена: ${req.params.modelId}`);
        }
        throw new ApiError(503, 'bimcontour_unavailable', e.message || 'BimContour Storage недоступен');
      }
    }
    const model = db.getModel(req.params.modelId);
    if (!model) throw notFound('model_not_found', `Модель не найдена: ${req.params.modelId}`);
    const setMap = setsByVersionMap();
    const versions = db.listVersions(model.model_id).map((v) => ({
      id: v.version_id,
      versionIndex: v.version_index,
      date: v.date,
      totalElementsCount: v.total_elements_count,
      status: v.status,
      synced: setMap.has(v.version_id),
    }));
    return { modelId: model.model_id, modelName: model.name, items: versions };
  });

  // ---- columns catalog ---------------------------------------------------
  app.get('/api/columns', async (req) => {
    const versionId = String(req.query?.modelVersionId || '').trim();
    if (!versionId) throw badRequest('bad_request', 'modelVersionId обязателен');
    if (bimcontour.isNativeVersionId(versionId)) {
      try {
        const items = await bimcontour.columns(versionId);
        return buildColumnsPayload(versionId, items);
      } catch (e) {
        if (e instanceof bimcontour.BimContourStorageError && e.extra?.status === 404) {
          throw notFound('version_not_found', `Версия не найдена: ${versionId}`);
        }
        throw new ApiError(503, 'bimcontour_unavailable', e.message || 'BimContour Storage недоступен');
      }
    }
    const refresh = String(req.query?.refresh || '0') === '1';
    if (refresh) clearColumnCache(versionId);
    const items = await getColumnNames(versionId, { force: refresh });
    return buildColumnsPayload(versionId, items);
  });

  // ---- reports (реестр и настройки) --------------------------------------
  app.get('/api/reports', async (req) => {
    // type — необязательный фильтр; без него возвращаются отчёты всех типов.
    const rawType = req.query?.type;
    const type = rawType === undefined || rawType === null || rawType === '' ? null : String(rawType);
    if (type && !Object.hasOwn(REPORT_TYPE_LABELS, type)) {
      throw badRequest('bad_report_type', `Неизвестный тип отчёта: ${type}`);
    }
    return { items: listReports(type), type, types: reportTypeOptions() };
  });

  app.post('/api/reports', async (req) => {
    const body = req.body || {};
    // Без type пустой отчёт создаётся бюджетным, а копия наследует тип исходного отчёта.
    const type = body.type === undefined || body.type === null || body.type === ''
      ? null
      : String(body.type);
    let copyFromId = null;
    if (body.copyFromId !== undefined && body.copyFromId !== null && body.copyFromId !== '') {
      copyFromId = Number(body.copyFromId);
      if (!Number.isInteger(copyFromId) || copyFromId <= 0) {
        throw badRequest('bad_copy_from', 'copyFromId должен быть положительным целым');
      }
    }
    const result = createReport({ name: body.name, type, copyFromId });
    const version = rememberReportVersion(result.report.id, copyFromId ? 'copy' : 'create');
    log.info('отчёт создан через API', {
      reportId: result.report.id, copyFromId, name: result.report.name, type: result.report.type,
    });
    return { ok: true, ...getReportDetail(result.report.id), version: version?.version || null };
  });

  app.get('/api/reports/:reportId', async (req) => {
    const id = reportIdFromRequest(req);
    return getReportDetail(id);
  });

  app.put('/api/reports/:reportId', async (req) => {
    const id = reportIdFromRequest(req);
    const body = req.body || {};
    const patch = {};
    if (Object.hasOwn(body, 'name')) patch.name = body.name;
    if (Object.hasOwn(body, 'settings')) patch.settings = body.settings;
    if (Object.hasOwn(body, 'sheetId')) patch.sheetId = body.sheetId;
    updateReport(id, patch);
    const version = rememberReportVersion(id, Object.hasOwn(body, 'name') ? 'rename' : 'settings');
    return { ...getReportDetail(id), version: version?.version || null };
  });

  // ---- экспликация продукта для листа сопоставления ----
  app.get('/api/reports/:reportId/data-sources', async (req) => {
    const id = reportIdFromRequest(req);
    requireReport(id);
    return { reportId: id, ...getReportDataSources(id) };
  });

  app.post('/api/reports/:reportId/data-sources/product-explication', async (req) => {
    const id = reportIdFromRequest(req);
    requireReport(id);
    const name = String(req.query?.name || '');
    if (!Buffer.isBuffer(req.body)) throw badRequest('bad_upload', 'Ожидалось содержимое Excel-файла');
    let file;
    try {
      file = saveReportProductExplication(id, name, req.body);
    } catch (error) {
      if (error?.code === 'bad_file_name' || error?.code === 'empty_file') {
        throw badRequest(error.code, error.message);
      }
      throw error;
    }
    log.info('экспликация отчёта загружена', { reportId: id, name: file.name, size: file.size });
    return { ok: true, file, ...getReportDetail(id), dataSources: getReportDataSources(id) };
  });

  app.delete('/api/reports/:reportId/data-sources/product-explication', async (req) => {
    const id = reportIdFromRequest(req);
    requireReport(id);
    const removed = deleteReportProductExplication(id);
    log.info('экспликация отчёта удалена', { reportId: id, removed });
    return { ok: true, removed, ...getReportDetail(id), dataSources: getReportDataSources(id) };
  });

  // ---- листы отчёта (страницы «Общее»/«Монолит»/«Фасад»/«Двери»/«Помещения») ----
  app.post('/api/reports/:reportId/sheets', async (req) => {
    const id = reportIdFromRequest(req);
    const result = createReportSheet(id, req.body?.name, req.body?.preset);
    const version = rememberReportVersion(id, 'sheets');
    log.info('лист отчёта создан через API', { reportId: id, sheetId: result.sheet.id });
    return { ok: true, sheet: result.sheet, ...getReportDetail(id), version: version?.version || null };
  });

  app.put('/api/reports/:reportId/sheets/:sheetId', async (req) => {
    const id = reportIdFromRequest(req);
    const result = renameReportSheet(id, req.params?.sheetId, req.body?.name);
    const version = rememberReportVersion(id, 'sheets');
    log.info('лист отчёта переименован через API', { reportId: id, sheetId: result.sheet.id });
    return { ok: true, sheet: result.sheet, ...getReportDetail(id), version: version?.version || null };
  });

  app.delete('/api/reports/:reportId/sheets/:sheetId', async (req) => {
    const id = reportIdFromRequest(req);
    const sheetId = String(req.params?.sheetId || '');
    const report = requireReport(id);
    const sheet = (report.settings?.sheets || []).find((item) => item.id === sheetId);
    if (!sheet) throw notFound('sheet_not_found', `Лист не найден: ${sheetId}`);
    // Не теряем позиции: при удалении листа они переезжают на «Общее».
    const moved = moveSheetPositions(id, sheetId, 'general').moved;
    const result = deleteReportSheet(id, sheetId);
    const version = rememberReportVersion(id, 'sheets');
    log.info('лист отчёта удалён через API', { reportId: id, sheetId, moved });
    return { ok: true, sheet: result.sheet, moved, ...getReportDetail(id), version: version?.version || null };
  });

  app.put('/api/reports/:reportId/models', async (req) => {
    const id = reportIdFromRequest(req);
    const models = Array.isArray(req.body?.models) ? req.body.models : [];
    const source = req.body?.source ?? db.metaGet('active_source', 'tangl');
    if (!['tangl', 'bimcontour', 'dwh'].includes(source)) throw badRequest('bad_source', 'Неизвестный источник данных');
    const result = setReportModels(id, models, source);
    let apply = null;
    if (result.report.report.needsRecalc) {
      apply = recalculateReport(id, { setIds: result.wasDirty ? null : result.addedSetIds });
    }
    const version = rememberReportVersion(id, 'models');
    return {
      ...getReportDetail(id),
      setsChanged: result.setsChanged,
      apply,
      version: version?.version || null,
    };
  });

  app.post('/api/reports/:reportId/recalculate', async (req) => {
    const id = reportIdFromRequest(req);
    const apply = recalculateReport(id);
    return { ok: true, apply, ...getReportDetail(id) };
  });

  app.post('/api/reports/:reportId/refresh', async (req) => {
    const id = reportIdFromRequest(req);
    if (Array.isArray(req.body?.models)) {
      const { source, models } = req.body;
      if (!['tangl', 'bimcontour', 'dwh'].includes(source)) throw badRequest('bad_source', 'Неизвестный источник данных');
      return db.getDb().transaction(() => {
        const result = setReportModels(id, models, source, { exactSets: true });
        const apply = result.report.report.needsRecalc
          ? recalculateReport(id, { setIds: result.wasDirty ? null : result.addedSetIds })
          : null;
        const version = rememberReportVersion(id, 'refresh');
        return { ok: true, changed: result.setsChanged, apply, ...getReportDetail(id), version: version?.version || null };
      })();
    }
    const refreshed = refreshReportSets(id);
    let apply = null;
    if (refreshed.changed || refreshed.report.report.needsRecalc) {
      apply = recalculateReport(id);
    }
    const version = rememberReportVersion(id, 'refresh');
    return { ok: true, changed: refreshed.changed, apply, ...getReportDetail(id), version: version?.version || null };
  });

  app.get('/api/reports/:reportId/export.xlsx', async (req, reply) => {
    const id = reportIdFromRequest(req);
    const detail = getReportDetail(id);
    const { report } = detail;
    let externalDovnos = null;
    let externalDovnosError = null;
    if (report.settings.dovnosSource === 'external') {
      try {
        externalDovnos = await resolveExternalCalculation({
          calculationId: report.settings.dovnosCalculationId || '',
          reportName: report.name,
        });
      } catch (error) {
        externalDovnosError = error.message || 'Внешний сервис довносов недоступен';
      }
    }
    const file = await buildReportDataWorkbook({ ...detail, externalDovnos, externalDovnosError });
    const encodedName = encodeURIComponent(file.fileName).replace(/'/g, '%27');
    return reply
      .header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .header('Content-Disposition', `attachment; filename="report.xlsx"; filename*=UTF-8''${encodedName}`)
      .header('Access-Control-Expose-Headers', 'Content-Disposition')
      .header('Cache-Control', 'no-store')
      .send(file.buffer);
  });

  // ---- версии отчёта (по аналогии с версиями моделей) -------------------
  app.get('/api/reports/:reportId/versions', async (req) => {
    const id = reportIdFromRequest(req);
    return listReportVersions(id);
  });

  app.post('/api/reports/:reportId/versions', async (req) => {
    const id = reportIdFromRequest(req);
    // Ручной снимок создаётся всегда: это осознанное действие пользователя.
    const result = captureReportVersion(id, { reason: 'manual', label: req.body?.label ?? null, force: true });
    log.info('ручная версия отчёта', { reportId: id, created: result.created, versionIndex: result.version?.versionIndex });
    return { ok: true, ...result, ...getReportDetail(id) };
  });

  app.get('/api/reports/:reportId/versions/:versionIndex', async (req) => {
    const id = reportIdFromRequest(req);
    return getReportVersionDetail(id, req.params?.versionIndex);
  });

  app.post('/api/reports/:reportId/versions/:versionIndex/restore', async (req) => {
    const id = reportIdFromRequest(req);
    const restored = restoreReportVersion(id, req.params?.versionIndex);
    const apply = recalculateReport(id);
    const captured = captureReportVersion(id, {
      reason: 'restore',
      label: `Восстановлена версия v${restored.restoredFrom}`,
      force: true,
    });
    log.info('отчёт восстановлен через API', {
      reportId: id,
      restoredFrom: restored.restoredFrom,
      versionIndex: captured.version.versionIndex,
    });
    return {
      ok: true,
      restoredFrom: restored.restoredFrom,
      skippedSetIds: restored.skippedSetIds,
      apply,
      version: captured.version,
      ...getReportDetail(id),
    };
  });

  // ---- positions constructor (позиции отчёта) ----------------------------
  app.get('/api/reports/:reportId/positions', async (req) => {
    const id = reportIdFromRequest(req);
    const withStats = String(req.query?.withStats ?? '1') === '1';
    const modelVersionId = req.query?.modelVersionId ? String(req.query.modelVersionId) : null;
    const positions = getPositions(id);
    const storeMeta = getPositionsMeta(id);
    const compiled = compilePositions(positions);
    const configuredById = new Map(compiled.map((item) => [item.position.id, item.configured]));
    const seedMeta = loadSeedMeta();
    const { fields, batches } = computeFieldUnion([], seedMeta, positionsFieldUnion(positions));

    let stats = new Map();
    let sets = [];
    if (withStats) {
      try {
        const result = getPositionsStats(id, { modelVersionId });
        stats = result.stats;
        sets = result.sets;
      } catch (e) {
        log.warn('статистика позиций не собрана', { reportId: id, error: e.message });
      }
    }
    const set = sets[0] || null;
    const enabled = positions.filter((p) => p.enabled !== false).length;
    const configured = positions.filter((p) => configuredById.get(p.id)).length;

    return {
      meta: {
        reportId: id,
        count: positions.length,
        enabled,
        configured,
        unconfigured: positions.length - configured,
        updatedAt: storeMeta.updatedAt,
        source: storeMeta.source,
        seedVersion: storeMeta.seedVersion,
        fieldsUnion: fields,
        batches: batches.length,
        syncedSet: set
          ? {
              setId: set.set_id,
              modelName: set.model_name,
              versionId: set.version_id,
              versionIndex: set.version_index,
              elements: set.elements,
              fields: set.fields,
            }
          : null,
      },
      positions: positions.map((position) => ({
        ...position,
        stats: stats.get(position.id) || { elements: 0, measure: null },
      })),
    };
  });

  app.put('/api/reports/:reportId/positions', async (req) => {
    const id = reportIdFromRequest(req);
    const list = req.body?.positions;
    const report = requireReport(id);
    const sheetIds = (report.settings?.sheets || []).map((sheet) => sheet.id);
    const errors = validatePositions(list, { sheetIds });
    if (errors.length) throw new ApiError(400, 'validation_error', 'Некорректный список позиций', errors);
    const normalized = list.map(normalizePosition);
    savePositions(id, normalized, { source: 'api' });
    const linkage = syncTypesFromPositions(id, normalized);
    const linked = resolvePositionTypes(id, normalized);
    savePositions(id, linked, { source: 'api' });
    const apply = recalculateReport(id);
    const seedMeta = loadSeedMeta();
    const { fields, batches } = computeFieldUnion([], seedMeta, positionsFieldUnion(linked));
    const version = rememberReportVersion(id, 'positions');
    log.info('позиции отчёта обновлены через API', { reportId: id, count: linked.length, matches: apply.matchesTotal, ...linkage });
    return {
      ok: true,
      reportId: id,
      count: linked.length,
      linkage,
      apply,
      fieldsUnionCount: fields.length,
      batches: batches.length,
      updatedAt: new Date().toISOString(),
      version: version?.version || null,
    };
  });

  app.post('/api/reports/:reportId/positions/seed', async (req) => {
    const id = reportIdFromRequest(req);
    const { positions } = resetPositionsFromSeed(id);
    const linked = resolvePositionTypes(id, positions);
    savePositions(id, linked, { source: 'seed' });
    const apply = recalculateReport(id);
    const version = rememberReportVersion(id, 'seed');
    return { ok: true, reportId: id, count: linked.length, apply, version: version?.version || null };
  });

  app.post('/api/reports/:reportId/positions/preview', async (req) => {
    const id = reportIdFromRequest(req);
    const versionId = req.body?.modelVersionId ? String(req.body.modelVersionId).trim() : null;
    const raw = Array.isArray(req.body?.positions) && req.body.positions.length ? req.body.positions : null;
    let normalized = null;
    if (raw) {
      const report = requireReport(id);
      const sheetIds = (report.settings?.sheets || []).map((sheet) => sheet.id);
      const errors = validatePositions(raw, { sheetIds });
      if (errors.length) throw new ApiError(400, 'validation_error', 'Некорректный список позиций', errors);
      normalized = raw.map(normalizePosition);
    }
    return previewPositions(id, { modelVersionId: versionId, positions: normalized });
  });

  // Экспорт семантической модели отчёта (JSON) и совместимой xlsx-таблицы для
  // плагинов Revit. Тело как у preview: позиции из UI (черновик) или сохранённый справочник.
  app.post('/api/reports/:reportId/positions/export', async (req, reply) => {
    const id = reportIdFromRequest(req);
    const report = requireReport(id);
    const raw = Array.isArray(req.body?.positions) && req.body.positions.length ? req.body.positions : null;
    let normalized = null;
    if (raw) {
      const sheetIds = (report.settings?.sheets || []).map((sheet) => sheet.id);
      const errors = validatePositions(raw, { sheetIds });
      if (errors.length) throw new ApiError(400, 'validation_error', 'Некорректный список позиций', errors);
      normalized = raw.map(normalizePosition);
    }

    const format = String(req.query?.format || '').toLowerCase();

    if (format === 'json') {
      const file = buildReportModelFile(id, { positions: normalized, reportName: report.name });
      const asciiName = file.fileName.replace(/[^\x20-\x7e]/g, '_');
      const encodedName = encodeURIComponent(file.fileName).replace(/'/g, '%27');
      log.info('экспорт семантической модели отчёта', { reportId: id, ...file.payload.summary });
      reply
        .header('Content-Type', 'application/json; charset=utf-8')
        .header('Content-Disposition', `attachment; filename="${asciiName}"; filename*=UTF-8''${encodedName}`)
        .header('Cache-Control', 'no-store')
        .header('X-Export-Format', 'json')
        .header('X-Export-Rows', String(file.positions))
        .header('X-Export-Parameters', String(file.parameters))
        .header('Access-Control-Expose-Headers', 'Content-Disposition, X-Export-Format, X-Export-Rows, X-Export-Parameters')
        .send(file.body);
      return reply;
    }

    if (format === 'xlsx-model') {
      const file = buildReportModelWorkbook(id, { positions: normalized, reportName: report.name });
      const asciiName = file.fileName.replace(/[^\x20-\x7e]/g, '_');
      const encodedName = encodeURIComponent(file.fileName).replace(/'/g, '%27');
      log.info('экспорт семантической модели отчёта (xlsx)', { reportId: id, ...file.summary });
      reply
        .header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
        .header('Content-Disposition', `attachment; filename="${asciiName}"; filename*=UTF-8''${encodedName}`)
        .header('Cache-Control', 'no-store')
        .header('X-Export-Format', 'xlsx-model')
        .header('X-Export-Rows', String(file.positions))
        .header('X-Export-Parameters', String(file.parameters))
        .header('Access-Control-Expose-Headers', 'Content-Disposition, X-Export-Format, X-Export-Rows, X-Export-Parameters')
        .send(file.buffer);
      return reply;
    }

    const table = buildPositionsParameterTable(id, { positions: normalized });
    const { buffer, fileName } = buildPositionsParameterWorkbook(table, report.name);
    const asciiName = fileName.replace(/[^\x20-\x7e]/g, '_');
    const encodedName = encodeURIComponent(fileName).replace(/'/g, '%27');
    log.info('экспорт таблицы параметров (xlsx)', { reportId: id, ...table.summary });
    reply
      .header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .header('Content-Disposition', `attachment; filename="${asciiName}"; filename*=UTF-8''${encodedName}`)
      .header('Cache-Control', 'no-store')
      .header('X-Export-Format', 'xlsx')
      .header('X-Export-Rows', String(table.summary.rows))
      .header('X-Export-Parameters', String(table.summary.parameters))
      .header('Access-Control-Expose-Headers', 'Content-Disposition, X-Export-Format, X-Export-Rows, X-Export-Parameters')
      .send(buffer);
    return reply;
  });

  app.delete('/api/reports/:reportId/positions/:positionId', async (req) => {
    const id = reportIdFromRequest(req);
    const positionId = String(req.params?.positionId || '');
    const positions = getPositions(id);
    const found = positions.find((position) => position.id === positionId);
    if (!found) throw notFound('position_not_found', `Позиция не найдена: ${positionId}`);
    const remaining = positions.filter((position) => position.id !== positionId);
    savePositions(id, remaining, { source: 'api' });
    const linkage = syncTypesFromPositions(id, remaining);
    const apply = recalculateReport(id);
    const version = rememberReportVersion(id, 'positions');
    return { ok: true, reportId: id, count: remaining.length, linkage, apply, version: version?.version || null };
  });

  // ---- sync --------------------------------------------------------------
  app.post('/api/sync', async (req) => {
    const body = req.body || {};
    if (body.source === 'tangl' && body.options?.refreshCatalog) await refreshModels();
    const job = await startSync(body);
    return {
      jobId: job.id,
      state: job.state,
      items: job.items.map((it) => ({
        modelId: it.modelId, modelName: it.modelName, versionId: it.versionId,
        versionIndex: it.versionIndex, date: it.date, totalElementsCount: it.totalElementsCount, state: it.state,
      })),
    };
  });

  app.get('/api/sync/jobs/:jobId', async (req) => {
    const job = getSyncJob(req.params.jobId);
    if (!job) throw notFound('job_not_found', `Задача синхронизации не найдена: ${req.params.jobId}`);
    return job.snapshot();
  });

  app.get('/api/sync/jobs/:jobId/events', async (req, reply) => {
    const job = getSyncJob(req.params.jobId);
    if (!job) throw notFound('job_not_found', `Задача синхронизации не найдена: ${req.params.jobId}`);
    reply.hijack();
    const raw = reply.raw;
    raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      'Access-Control-Allow-Origin': req.headers.origin || '*',
    });
    const send = (event, data) => {
      try {
        raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      } catch { /* stream closed */ }
    };
    let closed = false;
    const cleanup = () => {
      if (closed) return;
      closed = true;
      try { unsub(); } catch { /* ignore */ }
      try { raw.end(); } catch { /* ignore */ }
    };
    const unsub = job.subscribe((event, snapshot) => {
      send(event, snapshot);
      if (event === 'done' || event === 'error' || event === 'cancelled') cleanup();
    });
    req.raw.on('close', cleanup);
    req.raw.on('error', cleanup);
    // keepalive comment every 25s
    const ka = setInterval(() => { try { raw.write(': keepalive\n\n'); } catch { cleanup(); } }, 25000);
    raw.on('close', () => clearInterval(ka));
  });

  app.get('/api/sync/sets', async () => ({
    items: db.listSyncSets().map((s) => ({
      setId: s.set_id,
      source: s.source,
      modelId: s.model_id,
      modelName: s.model_name,
      versionId: s.version_id,
      versionIndex: s.version_index,
      versionDate: s.version_date,
      elements: s.elements,
      fields: s.fields,
      syncedAt: s.synced_at,
    })),
  }));

  app.delete('/api/sync/sets/:setId', async (req) => {
    const setId = Number(req.params.setId);
    if (!Number.isInteger(setId) || setId <= 0) throw badRequest('bad_request', 'Некорректный setId');
    const set = db.getSyncSet(setId);
    if (!set) throw notFound('set_not_found', `Набор не найден: ${setId}`);
    const refs = db.syncSetReportRefs(setId);
    if (refs.length) {
      throw conflict('set_in_use', `Набор входит в снимок отчётов: ${refs.join(', ')}`, { reportIds: refs });
    }
    db.deleteSyncSet(setId);
    log.info('набор удалён', { setId });
    return { ok: true };
  });

  // ---- reports -----------------------------------------------------------
  app.get('/api/dovnos-external/calculations', async (req) => {
    const refresh = ['1', 'true', 'yes'].includes(String(req.query?.refresh ?? '').toLowerCase());
    try {
      const calculations = await listExternalCalculations({ refresh });
      return { ok: true, calculations };
    } catch (error) {
      const reason = String(error?.message || error || 'нет связи');
      log.warn('список внешних расчётов недоступен', { error: reason });
      throw new ApiError(502, 'external_dovnos_unavailable', `Внешний сервис довносов недоступен: ${reason}`);
    }
  });

  app.get('/api/reports/:reportId/report/general', async (req) => {
    const reportId = reportIdFromRequest(req);
    const report = requireReport(reportId);
    const q = req.query || {};
    const includeEmpty = ['1', 'true', 'yes'].includes(String(q.includeEmpty ?? '0').toLowerCase());
    const sheet = cacheTextKey(q.sheet) || null;
    const building = cacheTextKey(q.building) || null;
    let externalDovnos = null;
    let externalDovnosError = null;
    if (report.settings?.dovnosSource === 'external') {
      try {
        externalDovnos = await resolveExternalCalculation({
          calculationId: report.settings?.dovnosCalculationId || '',
          reportName: report.name || '',
        });
      } catch (error) {
        externalDovnosError = String(error?.message || error || 'внешний сервис недоступен');
        log.warn('внешний источник довносов недоступен', { reportId, error: externalDovnosError });
      }
    }
    const externalKey = externalDovnos
      ? `${externalDovnos.calculationId}@${externalDovnos.version ?? ''}`
      : externalDovnosError
        ? 'unavailable'
        : '';
    const key = `general|${JSON.stringify({
      sheet: sheet || '',
      building: building || '',
      includeEmpty,
      sets: cacheSetIdsKey(q.setIds),
      external: externalKey,
    })}`;
    const result = withReportCache({
      reportId,
      key,
      compute: () => getGeneralReport({
        reportId,
        setIds: q.setIds,
        building,
        includeEmpty,
        sheet,
        externalDovnos,
      }),
    });
    return {
      ...result.value,
      dovnosSource: report.settings?.dovnosSource || result.value.dovnosSource,
      meta: {
        ...result.value.meta,
        dataVersion: result.dataVersion,
        cached: result.cached,
        ...(externalDovnosError ? { externalDovnosError } : {}),
      },
    };
  });

  app.get('/api/reports/:reportId/report/elements', async (req) => {
    const reportId = reportIdFromRequest(req);
    const q = req.query || {};
    return getElementsReport({
      reportId,
      setIds: q.setIds,
      typeId: q.typeId ? String(q.typeId) : null,
      typeIds: parseIdList(q.typeIds),
      pathId: q.pathId ? String(q.pathId) : null,
      articleKey: q.articleKey ? String(q.articleKey) : null,
      building: q.building ? String(q.building) : null,
      limit: q.limit,
      offset: q.offset,
      search: q.search || '',
      filters: q.filters ?? null,
      sort: q.sort ?? null,
      dir: q.dir ?? null,
      sortType: q.sortType ?? null,
      unmatched: ['1', 'true', 'yes'].includes(String(q.unmatched ?? '').toLowerCase()),
      sheet: q.sheet ? String(q.sheet) : null,
    });
  });

  app.get('/api/reports/:reportId/report/elements/ids', async (req) => {
    const reportId = reportIdFromRequest(req);
    const q = req.query || {};
    const params = {
      reportId,
      setIds: q.setIds,
      typeId: q.typeId ? String(q.typeId) : null,
      typeIds: parseIdList(q.typeIds),
      pathId: q.pathId ? String(q.pathId) : null,
      articleKey: q.articleKey ? String(q.articleKey) : null,
      building: cacheTextKey(q.building) || null,
      limit: q.limit,
      offset: q.offset,
      unmatched: cacheBoolKey(q.unmatched),
      volumeOnly: cacheBoolKey(q.volumeOnly),
      sheet: cacheTextKey(q.sheet) || null,
    };
    // NB: typeId/pathId/articleKey в ключе — «как есть» (getElementIds сравнивает их
    // точно, без trim), чтобы ключ не склеивал запросы, которые считаются по-разному.
    const key = `element-ids|${JSON.stringify({
      sheet: params.sheet || '',
      building: params.building || '',
      sets: cacheSetIdsKey(params.setIds),
      typeId: params.typeId ?? '',
      typeIds: [...params.typeIds].sort(),
      pathId: params.pathId ?? '',
      articleKey: params.articleKey ?? '',
      limit: cacheLimitKey(params.limit),
      offset: cacheOffsetKey(params.offset),
      unmatched: params.unmatched,
      volumeOnly: params.volumeOnly,
    })}`;
    const result = withReportCache({
      reportId,
      key,
      compute: () => getElementIds(params),
    });
    return { ...result.value, dataVersion: result.dataVersion, cached: result.cached };
  });

  // Все элементы корпуса для фильтра видимости 3D-вьюера (срез «Корпус»).
  app.get('/api/reports/:reportId/report/building-elements', async (req) => {
    const reportId = reportIdFromRequest(req);
    const q = req.query || {};
    const building = cacheTextKey(q.building) || null;
    if (!building) throw badRequest('bad_request', 'building обязателен');
    const key = `building-elements|${JSON.stringify({
      building,
      sets: cacheSetIdsKey(q.setIds),
    })}`;
    const result = withReportCache({
      reportId,
      key,
      compute: () => getBuildingElementIds({ reportId, setIds: q.setIds, building }),
    });
    return { ...result.value, dataVersion: result.dataVersion, cached: result.cached };
  });

  // Индекс статей «клик в 3D → строка матрицы»: один запрос вместо ~59
  // /report/elements/ids. meta.dataVersion/cached добавляются поверх результата.
  app.get('/api/reports/:reportId/report/selection-index', async (req) => {
    const reportId = reportIdFromRequest(req);
    const q = req.query || {};
    const setIds = q.setIds;
    const building = cacheTextKey(q.building) || null;
    const sheet = cacheTextKey(q.sheet) || null;
    const key = `selection-index|${JSON.stringify({
      sheet: sheet || '',
      building: building || '',
      sets: cacheSetIdsKey(setIds),
    })}`;
    const result = withReportCache({
      reportId,
      key,
      compute: () => getSelectionIndex({ reportId, setIds, building, sheet }),
    });
    return {
      ...result.value,
      meta: { ...result.value.meta, dataVersion: result.dataVersion, cached: result.cached },
    };
  });

  // ---- detail pages (Монолит / Фасад / Двери / Помещения) -----------------
  app.get('/api/reports/:reportId/tangl-plan-elements', async (req) => {
    const reportId = reportIdFromRequest(req);
    if (db.metaGet('active_source', 'tangl') !== 'tangl') return { models: [] };
    const setIds = req.query?.setIds;
    const result = await withReportCache({
      reportId,
      key: `tangl-plan-elements|${cacheSetIdsKey(setIds)}`,
      compute: () => getTanglPlanElements({ reportId, setIds }),
    });
    return result.value;
  });

  app.get('/api/reports/:reportId/pages/:page', async (req) => {
    const reportId = reportIdFromRequest(req);
    const q = req.query || {};
    const page = req.params.page;
    const setIds = q.setIds === 'none' ? [] : q.setIds;
    const source = db.metaGet('active_source', 'tangl');
    const key = `page|${JSON.stringify({
      page: cacheTextKey(page),
      sets: Array.isArray(setIds) ? 'none' : cacheSetIdsKey(setIds),
      source,
    })}`;
    const result = await withReportCache({
      reportId,
      key,
      compute: () => getSemanticPage({ reportId, page, setIds, source }),
    });
    return {
      ...result.value,
      meta: { ...result.value.meta, dataVersion: result.dataVersion, cached: result.cached },
    };
  });

  app.get('/api/reports/:reportId/pages/:page/elements', async (req) => {
    const reportId = reportIdFromRequest(req);
    const q = req.query || {};
    const page = req.params.page;
    const source = db.metaGet('active_source', 'tangl');
    const key = `page-elements|${JSON.stringify({
      page: cacheTextKey(page),
      select: cacheSelectKey(q.select),
      sets: cacheSetIdsKey(q.setIds),
      source,
    })}`;
    const result = await withReportCache({
      reportId,
      key,
      compute: () => getSemanticPageElements({
        reportId,
        page,
        setIds: q.setIds,
        select: q.select,
        source,
      }),
    });
    return { ...result.value, dataVersion: result.dataVersion, cached: result.cached };
  });

  app.get('/api/reports/:reportId/pages/:page/plan', async (req) => {
    const reportId = reportIdFromRequest(req);
    const q = req.query || {};
    const page = req.params.page;
    const source = db.metaGet('active_source', 'tangl');
    const key = `page-plan|${JSON.stringify({
      page: cacheTextKey(page),
      building: cacheTextKey(q.building),
      floor: cacheTextKey(q.floor),
      source,
      sets: source === 'bimcontour' ? cacheSetIdsKey(q.setIds) : '',
    })}`;
    const result = await withReportCache({
      reportId,
      key,
      compute: () => getSemanticPagePlan({
        reportId,
        page,
        building: q.building,
        floor: q.floor,
        setIds: q.setIds,
        source,
      }),
    });
    return { ...result.value, dataVersion: result.dataVersion, cached: result.cached };
  });

  // ---- viewer ------------------------------------------------------------
  // BimContour Viewer: геометрия из BimContour Storage (меши или габаритные боксы,
  // метры). BI проксирует её, чтобы фронтенд ходил только на свой :8790.
  app.get('/api/viewer/bimcontour/geometry', async (req) => {
    const versionId = String(req.query?.versionId || '').trim();
    if (!versionId) throw badRequest('bad_request', 'versionId обязателен');
    try {
      return await bimcontour.getGeometry(versionId, {
        offset: req.query?.offset,
        limit: req.query?.limit,
      });
    } catch (e) {
      if (e instanceof bimcontour.BimContourStorageError && e.extra?.status === 404) {
        throw notFound('version_not_found', `Версия BimContour не найдена: ${versionId}`);
      }
      throw new ApiError(503, 'bimcontour_unavailable', e.message || 'BimContour Storage недоступен');
    }
  });

  app.get('/api/viewer/bimcontour/levels', async (req) => {
    const versionId = String(req.query?.versionId || '').trim();
    if (!versionId) throw badRequest('bad_request', 'versionId обязателен');
    try {
      return { items: await getBimContourViewerLevels(versionId) };
    } catch (e) {
      if (e instanceof bimcontour.BimContourStorageError && e.extra?.status === 404) {
        throw notFound('version_not_found', `Версия BimContour не найдена: ${versionId}`);
      }
      throw new ApiError(503, 'bimcontour_unavailable', e.message || 'Не удалось получить уровни BimContour');
    }
  });

  // Свойства выбранного элемента BimContour для панели свойств вьюера и предпросмотра модели.
  app.get('/api/viewer/bimcontour/element', async (req) => {
    const versionId = String(req.query?.versionId || '').trim();
    if (!versionId) throw badRequest('bad_request', 'versionId обязателен');
    const guid = req.query?.guid ? String(req.query.guid) : undefined;
    const elNum = req.query?.elNum !== undefined && req.query?.elNum !== '' ? req.query.elNum : undefined;
    if (!guid && elNum === undefined) throw badRequest('bad_request', 'Укажите guid или elNum элемента');
    try {
      return await bimcontour.getElement(versionId, { guid, elNum });
    } catch (e) {
      if (e instanceof bimcontour.BimContourStorageError && e.extra?.status === 404) {
        throw notFound(e.code || 'element_not_found', e.message);
      }
      throw new ApiError(503, 'bimcontour_unavailable', e.message || 'BimContour Storage недоступен');
    }
  });

  app.get('/api/viewer/session', async (req) => {
    const requestedVersionId = String(req.query?.versionId || '').trim();
    if (bimcontour.isNativeVersionId(requestedVersionId)) {
      throw conflict('viewer_unsupported', 'Модель BimContour открывается во встроенном BimContour Viewer, а не в Tangl Viewer');
    }
    const token = getTokenInfo();
    if (!token.valid) throw new ApiError(503, 'token_invalid', token.error?.message || 'Токен Tangl недоступен');
    const versionId = String(req.query?.versionId || '').trim();
    if (!versionId) throw badRequest('bad_request', 'versionId обязателен');
    const version = db.getVersion(versionId);
    const model = version ? db.getModel(version.model_id) : null;
    const set = db.findSyncSetByVersion(versionId, 'tangl');
    const info = (await import('./token.mjs')).readToken(false);
    return {
      modelVersionId: versionId,
      modelName: model?.name ?? null,
      modelId: model?.model_id ?? null,
      versionIndex: version?.version_index ?? null,
      elements: set?.elements ?? version?.total_elements_count ?? null,
      token: info.token,
      companyId: token.companyId,
      authServer: TANGL.auth,
      server: TANGL.platform,
      cacheServer: TANGL.cache,
    };
  });
}
