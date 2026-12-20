// Tangl auth token: read from the Revit plugin config file, decode JWT claims.
import fs from 'node:fs';
import { TOKEN_CFG_PATH, TANGL } from './config.mjs';
import { createLogger } from './log.mjs';

const log = createLogger('token');

let cache = { mtimeMs: -1, value: null };

export class TokenError extends Error {
  constructor(code, message, extra) {
    super(message);
    this.name = 'TokenError';
    this.code = code;
    this.extra = extra;
  }
}

function decodeBase64Url(input) {
  const pad = 4 - (input.length % 4);
  const s = input.replace(/-/g, '+').replace(/_/g, '/') + (pad < 4 ? '='.repeat(pad) : '');
  return Buffer.from(s, 'base64').toString('utf8');
}

export function decodeJwt(token) {
  try {
    const parts = String(token || '').split('.');
    if (parts.length < 2) return null;
    return JSON.parse(decodeBase64Url(parts[1]));
  } catch {
    return null;
  }
}

/**
 * True for "no company" placeholders: empty string, null, or the all-zero GUID
 * (with or without dashes/braces). The Revit plugin writes
 * `Auth.SelectedCompanyId = "00000000-0000-0000-0000-000000000000"` for accounts
 * that have no company selected (e.g. a fresh test account in Tangl Space), and
 * Tangl answers metaModelsList for it with an empty array.
 */
export function isUnsetGuid(value) {
  const s = String(value ?? '').trim().replace(/[{}\-\s]/g, '').toLowerCase();
  return s === '' || /^0+$/.test(s);
}

/** Company ids from a JWT `company_id` claim (string or array), skipping unset GUIDs. */
export function normalizeCompanyIds(value) {
  const list = Array.isArray(value) ? value : [value];
  return list
    .map((v) => String(v ?? '').trim())
    .filter((v) => v && !isUnsetGuid(v));
}

function emptyToken(error) {
  return {
    valid: false,
    expiresAt: null,
    expiresInSec: 0,
    user: null,
    companyId: null,
    companySource: null,
    companies: [],
    source: 'revit-cfg',
    cfgPath: TOKEN_CFG_PATH,
    error,
  };
}

/**
 * Read token info from %APPDATA%\Tangl\Revit\TanglExportRevit.cfg.
 * Cached by file mtime; pass force=true to re-read.
 */
export function readToken(force = false) {
  let stat;
  try {
    stat = fs.statSync(TOKEN_CFG_PATH);
  } catch (e) {
    cache = { mtimeMs: -1, value: emptyToken({ code: 'cfg_not_found', message: `Файл конфигурации Tangl не найден: ${TOKEN_CFG_PATH}` }) };
    return cache.value;
  }
  if (!force && cache.value && cache.mtimeMs === stat.mtimeMs) return cache.value;

  let cfg;
  try {
    cfg = JSON.parse(fs.readFileSync(TOKEN_CFG_PATH, 'utf8'));
  } catch (e) {
    log.warn('не удалось прочитать конфиг Tangl', { error: e.message });
    cache = { mtimeMs: stat.mtimeMs, value: emptyToken({ code: 'cfg_parse_error', message: `Не удалось разобрать ${TOKEN_CFG_PATH}: ${e.message}` }) };
    return cache.value;
  }

  const token = cfg?.Auth?.AccessToken || cfg?.Auth?.PersonalAccessToken || null;
  if (!token) {
    cache = { mtimeMs: stat.mtimeMs, value: emptyToken({ code: 'token_missing', message: 'В конфиге Tangl нет Auth.AccessToken' }) };
    return cache.value;
  }

  const claims = decodeJwt(token) || {};
  const expMs = Number(claims.exp) ? Number(claims.exp) * 1000 : null;
  const now = Date.now();
  let valid = true;
  let error = null;
  if (expMs && expMs <= now) {
    valid = false;
    error = { code: 'token_expired', message: 'Срок действия токена Tangl истёк — откройте Revit с плагином Tangl и обновите токен' };
  }

  // Company resolution. The JWT `company_id` claim is authoritative: Tangl
  // authorizes model-list calls against it (a request for any other company id
  // is either empty or 403). `Auth.SelectedCompanyId` in the Revit config can be
  // a real GUID, but it is also written as the all-zero GUID when the plugin has
  // no company selected — which used to produce a silent empty model list.
  const claimCompanyIds = normalizeCompanyIds(claims.company_id);
  const cfgCompanyRaw = String(cfg?.Auth?.SelectedCompanyId ?? '').trim();
  const cfgCompanyValid = !!cfgCompanyRaw && !isUnsetGuid(cfgCompanyRaw);

  let companyId;
  let companySource;
  if (claimCompanyIds.length) {
    if (cfgCompanyValid && claimCompanyIds.includes(cfgCompanyRaw)) {
      companyId = cfgCompanyRaw;
      companySource = 'cfg';
    } else {
      companyId = claimCompanyIds[0];
      companySource = 'claim';
    }
  } else if (cfgCompanyValid) {
    companyId = cfgCompanyRaw;
    companySource = 'cfg';
  } else {
    companyId = TANGL.companyIdFallback || null;
    companySource = companyId ? 'fallback' : null;
  }
  if (cfgCompanyRaw && !cfgCompanyValid && claimCompanyIds.length) {
    log.warn('Auth.SelectedCompanyId не задан (нулевой GUID) — используем company_id из токена', {
      companyId,
      claimCompanies: claimCompanyIds,
    });
  }

  const value = {
    valid,
    token,
    expiresAt: expMs ? new Date(expMs).toISOString() : null,
    expiresInSec: expMs ? Math.max(0, Math.floor((expMs - now) / 1000)) : null,
    user: claims.unique_name || claims.email || claims.name || null,
    companyId,
    companySource,
    companies: claimCompanyIds,
    claims: {
      sub: claims.sub || null,
      clientId: claims.client_id || null,
      issuedAt: claims.iat ? new Date(claims.iat * 1000).toISOString() : null,
    },
    source: 'revit-cfg',
    cfgPath: TOKEN_CFG_PATH,
    error,
  };
  cache = { mtimeMs: stat.mtimeMs, value };
  log.info('токен Tangl прочитан', {
    valid,
    expiresAt: value.expiresAt,
    user: value.user,
    companyId: value.companyId,
    companySource: value.companySource,
  });
  return value;
}

export function getTokenInfo() {
  const info = readToken(false);
  // expose a copy without the secret token string
  const { token, ...rest } = info;
  return rest;
}

export function requireToken() {
  const info = readToken(false);
  if (!info.valid || !info.token) {
    throw new TokenError('token_invalid', info.error?.message || 'Токен Tangl недоступен', info.error || null);
  }
  return info;
}
