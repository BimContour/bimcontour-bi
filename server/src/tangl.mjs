// HTTP client for Tangl Cloud API: metaModelsList / columnNames / getTable.
import { TANGL, HTTP } from './config.mjs';
import { readToken, requireToken } from './token.mjs';
import { createLogger } from './log.mjs';

const log = createLogger('tangl');

export class TanglError extends Error {
  constructor(code, message, extra) {
    super(message);
    this.name = 'TanglError';
    this.code = code;
    this.extra = extra || {};
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * JSON request with timeout + retry/backoff. Refreshes token once on 401.
 * Returns { data, attempts, elapsedMs, status }.
 */
export async function requestJson(url, options = {}) {
  const {
    method = 'GET',
    body,
    timeoutMs = HTTP.timeoutMs,
    retries = HTTP.retries,
    retryDelaysMs = HTTP.retryDelaysMs,
    scope = 'tangl',
    label = '',
  } = options;

  let tokenInfo = requireToken();
  let tokenRefreshed = false;
  let attempts = 0;
  const started = Date.now();
  let lastErr = null;

  for (let attempt = 0; attempt <= retries; attempt++) {
    attempts = attempt + 1;
    const attemptStarted = Date.now();
    try {
      const headers = {
        Authorization: `Bearer ${tokenInfo.token}`,
        Accept: 'application/json',
      };
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      const res = await fetch(url, {
        method,
        headers,
        body: body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (res.status === 401 && !tokenRefreshed) {
        tokenRefreshed = true;
        tokenInfo = readToken(true);
        log.warn(`${label || url}: 401, перечитан токен из конфига, повтор`);
        attempt--; // retry without consuming retry budget for the token refresh
        continue;
      }

      if (!res.ok) {
        const text = await res.text().catch(() => '');
        const err = new TanglError('http_error', `Tangl ${method} ${url} → HTTP ${res.status}: ${text.slice(0, 400)}`, {
          status: res.status,
          url,
          body: text.slice(0, 2000),
        });
        // Retry only for transient server errors
        if (res.status >= 500 || res.status === 429) { lastErr = err; throw err; }
        throw err;
      }

      const text = await res.text();
      let data;
      try {
        data = text ? JSON.parse(text) : null;
      } catch (e) {
        throw new TanglError('bad_json', `Tangl ${label || url}: ответ не JSON (${text.slice(0, 200)}…)`, { url });
      }
      const elapsedMs = Date.now() - started;
      log.info(`${scope}: OK ${label || url}`, { status: res.status, attempts, elapsedMs, attemptMs: Date.now() - attemptStarted, bytes: text.length });
      return { data, attempts, elapsedMs, status: res.status };
    } catch (err) {
      lastErr = err;
      const isTransient = err instanceof TanglError
        ? (err.extra?.status >= 500 || err.extra?.status === 429)
        : (err?.name === 'TimeoutError' || err?.name === 'AbortError' || err?.name === 'TypeError' || err?.code === 'UND_ERR_CONNECT_TIMEOUT');
      const isLast = attempt >= retries;
      if (!isTransient || isLast) {
        log.error(`${scope}: запрос не удался ${label || url}`, {
          attempts,
          elapsedMs: Date.now() - started,
          code: err.code || err.name,
          message: String(err.message || err).slice(0, 500),
        });
        throw err;
      }
      const delay = retryDelaysMs[Math.min(attempt, retryDelaysMs.length - 1)];
      log.warn(`${scope}: повтор ${label || url} через ${delay} мс`, {
        attempt: attempt + 1,
        error: String(err.message || err).slice(0, 300),
      });
      await sleep(delay);
    }
  }
  throw lastErr || new TanglError('unknown', 'Запрос к Tangl не удался');
}

/** Normalize metaModelsList response into an array of model objects. */
function normalizeModelsList(data) {
  if (Array.isArray(data)) return data;
  for (const key of ['models', 'items', 'data', 'result']) {
    if (Array.isArray(data?.[key])) return data[key];
  }
  if (data && typeof data === 'object' && Array.isArray(data?.value)) return data.value;
  throw new TanglError('bad_response', 'metaModelsList: неожиданный формат ответа', { keys: data && typeof data === 'object' ? Object.keys(data).slice(0, 20) : typeof data });
}

export async function fetchMetaModelsList(companyId) {
  const id = companyId || requireToken().companyId;
  const url = `${TANGL.platform}/api/app/metaModelsList/${id}`;
  let data;
  let elapsedMs;
  try {
    ({ data, elapsedMs } = await requestJson(url, {
      timeoutMs: HTTP.metaTimeoutMs,
      label: 'metaModelsList',
      scope: 'tangl',
    }));
  } catch (err) {
    if (err instanceof TanglError && err.extra?.status === 403) {
      throw new TanglError(
        'company_forbidden',
        `Нет доступа к компании ${id}: токен Tangl выдан для другой компании/учётной записи — переавторизуйтесь в Revit-плагине Tangl`,
        { companyId: id, status: 403, url },
      );
    }
    throw err;
  }
  const models = normalizeModelsList(data);
  log.info('metaModelsList получен', { models: models.length, elapsedMs, companyId: id });
  return { models, elapsedMs, companyId: id };
}

/** Strip Meta.Element. prefix from column names. */
export function stripColumnPrefix(name) {
  return String(name || '').replace(/^Meta\.Element\./, '');
}

export async function fetchColumnNames(versionId) {
  const url = `${TANGL.cache}/api/app/modelsCache/${versionId}/columnNames`;
  const { data, elapsedMs } = await requestJson(url, {
    timeoutMs: HTTP.columnsTimeoutMs,
    label: `columnNames ${versionId}`,
    scope: 'tangl',
  });
  const raw = Array.isArray(data) ? data : data?.columnNames;
  if (!Array.isArray(raw)) {
    throw new TanglError('bad_response', 'columnNames: неожиданный формат ответа', { keys: data && typeof data === 'object' ? Object.keys(data).slice(0, 20) : typeof data });
  }
  const items = raw.map(stripColumnPrefix);
  log.info('columnNames получен', { versionId, count: items.length, elapsedMs });
  return { items, elapsedMs };
}

/**
 * POST getTable for a batch of property names (<=20 recommended).
 * Returns { rows, elapsedMs, attempts }.
 */
export async function fetchTable(versionId, fields, options = {}) {
  const url = `${TANGL.cache}/api/app/modelsCache/${versionId}/getTable?updateIfError=true`;
  const body = JSON.stringify(fields);
  const { data, elapsedMs, attempts } = await requestJson(url, {
    method: 'POST',
    body,
    timeoutMs: options.timeoutMs || HTTP.timeoutMs,
    retries: options.retries ?? HTTP.retries,
    label: `getTable ${versionId} (${fields.length} полей)`,
    scope: 'tangl',
  });
  let rows;
  if (Array.isArray(data)) rows = data;
  else if (Array.isArray(data?.table)) rows = data.table;
  else throw new TanglError('bad_response', 'getTable: в ответе нет table[]', { keys: data && typeof data === 'object' ? Object.keys(data).slice(0, 20) : typeof data });
  log.info('getTable получен', { versionId, fields: fields.length, rows: rows.length, elapsedMs, attempts });
  return { rows, elapsedMs, attempts, isReady: data?.isReady !== false };
}
