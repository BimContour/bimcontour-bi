// HTTP-адаптер второго источника данных — BimContour Storage.
//
// Хранилище, приём выгрузок Revit-плагина и 3D-геометрия живут в отдельном
// открытом сервисе BimContour/bimcontour-storage (по умолчанию :8788).
// BI не хранит эти данные у себя: он читает каталог, поля и строки по REST API
// и материализует их в привычные снимки sync_sets / elements для отчётов.
import { BIMCONTOUR_STORAGE_URL, HTTP } from '../config.mjs';
import { createLogger } from '../log.mjs';

const log = createLogger('bimcontour');

export const SOURCE = 'bimcontour';
export const SOURCE_LABEL = 'BimContour';

export class BimContourStorageError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = 'BimContourStorageError';
    this.code = code;
    this.extra = extra;
  }
}

/** Storage model ids and version ids are namespaced, so source selection is unambiguous. */
export function isNativeModelId(modelId) {
  return String(modelId || '').startsWith('bc-');
}

export function isNativeVersionId(versionId) {
  return String(versionId || '').startsWith('bcv-');
}

async function request(pathname, { method = 'GET', body, binary = false, signal, timeoutMs = 60_000 } = {}) {
  const url = `${BIMCONTOUR_STORAGE_URL}${pathname}`;
  let response;
  try {
    response = await fetch(url, {
      method,
      headers: {
        Accept: binary ? 'application/gzip' : 'application/json',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const reason = error?.name === 'TimeoutError'
      ? `таймаут ${Math.round(timeoutMs / 1000)} с`
      : (error?.cause?.code || error?.code || error?.message || 'нет связи');
    throw new BimContourStorageError(
      'storage_unavailable',
      `BimContour Storage недоступен (${BIMCONTOUR_STORAGE_URL}): ${reason}. Запустите сервис хранилища (npm start в репозитории bimcontour-storage).`,
      { url, reason },
    );
  }

  if (binary && response.ok) return Buffer.from(await response.arrayBuffer());
  let data = null;
  const text = await response.text();
  if (text) {
    try { data = JSON.parse(text); } catch { /* non-JSON proxy response */ }
  }
  if (!response.ok) {
    const err = data?.error || {};
    throw new BimContourStorageError(
      err.code || 'storage_http_error',
      err.message || `BimContour Storage ответил HTTP ${response.status}`,
      { status: response.status, url, details: err.details ?? null },
    );
  }
  if (data === null) {
    throw new BimContourStorageError('bad_response', `BimContour Storage вернул некорректный ответ: ${pathname}`, { url });
  }
  return data;
}

/**
 * Короткая проверка доступности хранилища для /api/status и переключателя источника.
 * Никогда не бросает: недоступность — штатное состояние (сервис может быть не запущен).
 */
export async function checkAvailability({ timeoutMs = 2000 } = {}) {
  try {
    const data = await request('/api/summary', { timeoutMs });
    return {
      available: true,
      source: SOURCE,
      models: Number(data.models) || 0,
      versions: Number(data.versions) || 0,
      elements: Number(data.elements) || 0,
      geometryElements: Number(data.geometryElements) || 0,
      uploading: Number(data.uploading) || 0,
      updatedAt: data.updatedAt ?? null,
    };
  } catch (error) {
    return {
      available: false,
      source: SOURCE,
      reason: error.message,
      code: error.code || 'storage_unavailable',
      models: 0,
      versions: 0,
      elements: 0,
      geometryElements: 0,
      uploading: 0,
      updatedAt: null,
    };
  }
}

/** Full catalog with every completed version. */
export async function fetchCatalog({ search = '' } = {}) {
  const query = new URLSearchParams({ allVersions: '1' });
  if (search) query.set('search', search);
  const data = await request(`/api/models?${query.toString()}`, { timeoutMs: 30_000 });
  const items = Array.isArray(data.items) ? data.items : [];
  log.info('каталог BimContour получен', { models: items.length, updatedAt: data.updatedAt ?? null });
  return { updatedAt: data.updatedAt ?? null, items };
}

export async function listVersions(modelId) {
  const data = await request(`/api/models/${encodeURIComponent(modelId)}/versions`, { timeoutMs: 30_000 });
  return Array.isArray(data.items) ? data.items : [];
}

/** Column catalog of a completed version (array of BI field keys). */
export async function columns(versionId) {
  const data = await request(`/api/versions/${encodeURIComponent(versionId)}/columns`, { timeoutMs: 60_000 });
  return Array.isArray(data.items) ? data.items : [];
}

/**
 * Reads the whole stored version in the Tangl getTable-like shape for a batch of fields.
 * The storage service does the projection; BI's sync pipeline stays source-agnostic.
 */
export async function fetchTable(versionId, fields) {
  const data = await request(`/api/versions/${encodeURIComponent(versionId)}/table`, {
    method: 'POST',
    body: { fields },
    timeoutMs: HTTP.timeoutMs,
  });
  return {
    rows: Array.isArray(data.rows) ? data.rows : [],
    isReady: data.isReady !== false,
    attempts: 1,
  };
}

/** Paged viewer geometry (mesh positions/indices or bounds) of a completed version. */
export async function geometryAsset(versionId, part, signal) {
  return request(`/api/versions/${encodeURIComponent(versionId)}/geometry/v2/${part}`, { binary: true, signal });
}

export async function getGeometry(versionId, { offset = 0, limit = 5000 } = {}) {
  const query = new URLSearchParams({ offset: String(offset), limit: String(limit) });
  return request(`/api/versions/${encodeURIComponent(versionId)}/geometry?${query.toString()}`, { timeoutMs: 120_000 });
}

/** One element with all exported BI properties (viewer properties panel). */
export async function getElement(versionId, { guid, elNum } = {}) {
  const query = new URLSearchParams();
  if (guid !== undefined && guid !== null && String(guid).trim()) query.set('guid', String(guid).trim());
  if (elNum !== undefined && elNum !== null && String(elNum).trim() !== '') query.set('elNum', String(elNum));
  return request(`/api/versions/${encodeURIComponent(versionId)}/elements?${query.toString()}`, { timeoutMs: 30_000 });
}
