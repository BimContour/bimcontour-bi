// BimContour BI server lifecycle CLI: start | stop | restart | health | logs
// Usage: node tools/cli/server.mjs <action> [--lines N]
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const DATA = path.join(ROOT, 'data');
const LOG = path.join(DATA, 'server-live.log');
const PID_FILE = path.join(DATA, 'server.pid');
const PORT = Number(process.env.PORT || 8790);
const BASE = process.env.BIMCONTOUR_BI_URL || `http://127.0.0.1:${PORT}`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (s = '') => console.log(s);

async function getJson(pathname, timeoutMs = 2500) {
  const res = await fetch(BASE + pathname, { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${pathname}`);
  return res.json();
}

async function health() {
  try {
    const data = await getJson('/api/health');
    return data?.ok ? data : null;
  } catch {
    return null;
  }
}

async function waitHealth(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const h = await health();
    if (h) return h;
    await sleep(400);
  }
  return null;
}

function readPid() {
  try {
    return Number(fs.readFileSync(PID_FILE, 'utf8').trim()) || null;
  } catch {
    return null;
  }
}

function removePid() {
  try { fs.unlinkSync(PID_FILE); } catch { /* noop */ }
}

async function cmdStart() {
  const h = await health();
  if (h) {
    say(`Сервер уже запущен: ${BASE} (uptime ${h.uptimeSec ?? '?'} c)`);
    return 0;
  }
  fs.mkdirSync(DATA, { recursive: true });
  const logFd = fs.openSync(LOG, 'a');
  fs.writeSync(logFd, `\n=== start ${new Date().toISOString()} ===\n`);
  const child = spawn(process.execPath, [path.join('server', 'src', 'index.mjs')], {
    cwd: ROOT,
    detached: true,
    stdio: ['ignore', logFd, logFd],
    env: { ...process.env },
  });
  child.unref();
  fs.writeFileSync(PID_FILE, String(child.pid));
  const hh = await waitHealth(15000);
  if (!hh) {
    say(`НЕ УДАЛОСЬ дождаться сервера на ${BASE}. Смотрите лог: ${path.relative(ROOT, LOG)}`);
    return 1;
  }
  say(`Сервер запущен: ${BASE} (pid ${child.pid}, uptime ${hh.uptimeSec ?? 0} c)`);
  say(`Лог: ${path.relative(ROOT, LOG)} (make logs)`);
  return 0;
}

function findPidOnPort() {
  if (process.platform !== 'win32') return null;
  try {
    const out = spawnSync('netstat', ['-ano', '-p', 'tcp'], { encoding: 'utf8' });
    if (out.status !== 0) return null;
    for (const line of (out.stdout || '').split(/\r?\n/)) {
      if (!line.includes(`:${PORT}`)) continue;
      const cols = line.trim().split(/\s+/);
      if (cols.length >= 5 && cols[3] === 'LISTENING') return Number(cols[4]) || null;
    }
  } catch {
    /* noop */
  }
  return null;
}

async function cmdStop() {
  const h = await health();
  let pid = readPid();
  if (!h && !pid) {
    say('Сервер не запущен (нет health и pid-файла).');
    removePid();
    return 0;
  }
  if (!pid && h) {
    pid = findPidOnPort();
    if (pid) say(`pid-файл отсутствует, найден процесс на порту ${PORT}: pid ${pid}`);
  }
  if (pid) {
    try {
      process.kill(pid);
      say(`Отправлен stop процессу pid ${pid}`);
    } catch (error) {
      if (error.code === 'ESRCH') {
        say(`Процесс pid ${pid} уже завершён.`);
      } else {
        say(`Не удалось остановить pid ${pid}: ${error.message}`);
        return 1;
      }
    }
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      if (!(await health())) break;
      await sleep(300);
    }
    removePid();
  } else {
    say('Не удалось определить pid сервера. Остановите процесс вручную:');
    say(`  Get-NetTCPConnection -State Listen -LocalPort ${PORT} | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force }`);
    return 1;
  }
  if (await health()) {
    say('Сервер всё ещё отвечает — потребуется принудительная остановка вручную.');
    return 1;
  }
  say('Сервер остановлен.');
  return 0;
}

async function cmdRestart() {
  await cmdStop();
  await sleep(500);
  return cmdStart();
}

async function cmdHealth() {
  const h = await health();
  if (!h) {
    say(`Сервер НЕ доступен: ${BASE}`);
    say('Запуск: make start   (или make dev — в переднем плане)');
    return 1;
  }
  const status = await getJson('/api/status', 30000).catch(() => null);
  const sets = await getJson('/api/sync/sets', 5000).catch(() => null);
  say(`Сервер: ${BASE} — ok, uptime ${h.uptimeSec ?? '?'} c`);
  if (status) {
    const t = status.token || {};
    say(`Токен Tangl: ${t.valid ? 'действителен' : 'ИСТЁК'}${t.expiresAt ? ', до ' + fmtLocal(t.expiresAt) : ''}${t.user ? ', ' + t.user : ''}`);
    if (t.companyId) {
      const src = t.companySource === 'claim' ? 'из токена' : t.companySource === 'cfg' ? 'из конфига Revit' : 'fallback';
      say(`Компания:     ${t.companyId} (${src})`);
    }
    const src = status.sources || {};
  const native = src.bimcontour?.available
    ? `ok — моделей ${src.bimcontour.models}, версий ${src.bimcontour.versions}`
    : 'недоступен — ' + (src.bimcontour?.reason || '?');
  say(`Источник: ${status.activeSource || '?'} (Tangl: ${src.tangl?.available ? 'ok' : 'нет'}, BimContour: ${native}, DWH: ${src.dwh?.available ? 'ok' : 'нет — ' + (src.dwh?.reason || '?')})`);
    const d = status.db || {};
    say(`БД: моделей ${d.models ?? '?'}, версий ${d.versions ?? '?'}, наборов ${d.syncedSets ?? '?'}, элементов ${d.elements ?? '?'}, отчётов ${d.reports ?? '?'}, совпадений отчётов ${d.reportMatches ?? '?'}`);
  }
  if (sets?.items?.length) {
    for (const s of sets.items) say(`  набор #${s.setId}: ${s.modelName} v${s.versionIndex} — ${s.elements} эл. (${s.source})`);
  }
  return 0;
}

function fmtLocal(iso) {
  try {
    return new Date(iso).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', hour12: false });
  } catch {
    return iso;
  }
}

function cmdLogs() {
  const linesArg = process.argv.indexOf('--lines');
  const n = linesArg > 0 ? Number(process.argv[linesArg + 1]) || 40 : 40;
  const file = fs.existsSync(LOG) ? LOG : path.join(DATA, 'server.log');
  if (!fs.existsSync(file)) {
    say(`Лог не найден: ${path.relative(ROOT, file)} (сервер ещё не запускался?)`);
    return 1;
  }
  const text = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  say(text.slice(-n).join('\n'));
  say('');
  say(`… ${path.relative(ROOT, file)}: последние ${n} строк (make logs LINES=200)`);
  return 0;
}

const [action = 'health'] = process.argv.slice(2);
const handlers = { start: cmdStart, stop: cmdStop, restart: cmdRestart, health: cmdHealth, status: cmdHealth, logs: cmdLogs };
const handler = handlers[action];
if (!handler) {
  say(`Неизвестное действие: ${action}. Доступно: ${Object.keys(handlers).join(' | ')}`);
  process.exit(2);
}
process.exit(await handler());
