// Tangl token status from the Revit plugin config.
// Usage: node tools/cli/token.mjs [--verbose]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const cfgPath = process.env.TANGL_CFG || path.join(os.homedir(), 'AppData', 'Roaming', 'Tangl', 'Revit', 'TanglExportRevit.cfg');
const verbose = process.argv.includes('--verbose');
const say = (s = '') => console.log(s);

if (!fs.existsSync(cfgPath)) {
  say(`Конфиг Tangl Revit не найден: ${cfgPath}`);
  say('Токен берётся из Revit-плагина Tangl. Установите/запустите плагин и экспортируйте модель.');
  process.exit(1);
}

let cfg;
try {
  cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
} catch (error) {
  say(`Не удалось прочитать конфиг: ${error.message}`);
  process.exit(1);
}

const token = cfg?.Auth?.AccessToken || '';
if (!token) {
  say('В конфиге нет Auth.AccessToken — обновите токен в Revit-плагине Tangl.');
  process.exit(1);
}

let payload = null;
try {
  payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
} catch {
  payload = null;
}

const expMs = payload?.exp ? Number(payload.exp) * 1000 : null;
const exp = expMs ? new Date(expMs) : null;
const leftMs = expMs ? expMs - Date.now() : null;
const valid = leftMs !== null && leftMs > 0;
const fmt = (d) => d.toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', hour12: false });

say(`Конфиг:      ${cfgPath}`);
const claimIds = (Array.isArray(payload?.company_id) ? payload.company_id : [payload?.company_id])
  .map((v) => String(v ?? '').trim())
  .filter((v) => v && !/^[0\-{}]+$/.test(v));
const cfgCompany = String(cfg?.Auth?.SelectedCompanyId || '').trim();
const cfgCompanyValid = !!cfgCompany && !/^[0\-{}]+$/.test(cfgCompany);
const companyId = claimIds.includes(cfgCompany) ? cfgCompany : (claimIds[0] || (cfgCompanyValid ? cfgCompany : '—'));
say(`Компания:    ${companyId}`);
if (!cfgCompanyValid && claimIds.length) say('SelectedCompanyId в конфиге не задан (нулевой GUID) — берётся company_id из токена.');
if (payload?.unique_name || payload?.preferred_username) say(`Пользователь: ${payload.unique_name || payload.preferred_username}`);
say(`Токен:       ${valid ? 'действителен' : 'ИСТЁК'}${exp ? `, до ${fmt(exp)} (МСК)` : ''}`);
if (leftMs !== null) {
  if (valid) {
    const h = Math.floor(leftMs / 3_600_000);
    const m = Math.floor((leftMs % 3_600_000) / 60_000);
    say(`Осталось:    ${h} ч ${m} мин`);
  } else {
    const h = Math.floor(-leftMs / 3_600_000);
    say(`Истёк:       ${h} ч назад — откройте Revit с плагином Tangl, токен обновится.`);
  }
}
if (verbose) {
  say(`Длина:       ${token.length} символов`);
  if (payload) say(`scopes:      ${(payload.scope || []).join(' ')}`);
}
process.exit(valid ? 0 : 1);
