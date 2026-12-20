// BimContour BI: установка зависимостей — работает без Visual Studio / C++-тулчейна.
//
// Зачем отдельный скрипт. better-sqlite3@13 поставляется с готовыми бинарниками
// (prebuilds/win32-x64.node, prebuilds/linux-x64.node, …) и не имеет своего
// install-скрипта ("gypfile": false). Но в тарболе лежит binding.gyp, и npm при
// установке из lockfile всё равно синтезирует `node-gyp rebuild` — на машине без
// Visual Studio это падает с "Could not find any Visual Studio installation to use".
// Поэтому root ставится с --ignore-scripts: npm просто распаковывает пакет, а
// better-sqlite3 использует штатный prebuilt. Если бинарник всё-таки не грузится
// (экзотическая платформа/архитектура) — автоматически делаем честный `npm rebuild`
// из исходников и только после этого просим поставить build tools.
//
// Запуск: node tools/cli/install_deps.mjs   (то же, что make install / make setup)
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const NPM_CLI = path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
const IS_WINDOWS = process.platform === 'win32';

const say = (line = '') => console.log(line);
const ok = (m) => say(`OK    ${m}`);
const warn = (m) => say(`WARN  ${m}`);
const rel = (p) => path.relative(ROOT, p).replace(/\\/g, '/') || '.';

/** Run npm as a child process, streaming its output. Returns the exit code. */
function npm(args, cwd) {
  say(`  $ npm ${args.join(' ')}`);
  const res = fs.existsSync(NPM_CLI)
    ? spawnSync(process.execPath, [NPM_CLI, ...args], { cwd, stdio: 'inherit' })
    // npm shims are .cmd on Windows and can only be started through a shell
    : spawnSync('npm', args, { cwd, stdio: 'inherit', shell: IS_WINDOWS });
  return res.status ?? 1;
}

/** Load the native binding in a fresh process (same way the server does). */
function sqliteProbe() {
  const code = "const D=require('better-sqlite3');new D(':memory:').close();";
  const res = spawnSync(process.execPath, ['-e', code], { cwd: ROOT, encoding: 'utf8' });
  if (res.status === 0) return { ok: true, detail: '' };
  const detail = `${res.stderr || res.stdout || ''}`.trim().split(/\r?\n/).slice(0, 3).join(' ');
  return { ok: false, detail: detail || `exit ${res.status}` };
}

function sqliteVersion() {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, 'node_modules/better-sqlite3/package.json'), 'utf8')).version;
  } catch {
    return '?';
  }
}

function fail(message) {
  say(`FAIL  ${message}`);
}

/* 1. Root: fastify + better-sqlite3 (prebuilt, без node-gyp). */
say('== npm install: root (prebuilt better-sqlite3, без node-gyp) ==');
let code = npm(['install', '--no-audit', '--no-fund', '--ignore-scripts'], ROOT);
if (code !== 0) {
  fail(`npm install (root) завершился с кодом ${code}`);
  process.exit(code);
}

/* 2. Самопроверка: бинарник better-sqlite3 должен грузиться и открывать БД. */
let probe = sqliteProbe();
if (!probe.ok) {
  warn(`штатный prebuilt better-sqlite3 не загрузился: ${probe.detail}`);
  say('== npm rebuild better-sqlite3 (сборка из исходников) ==');
  // --ignore-scripts=false нужен, т.к. корневой .npmrc отключает lifecycle-скрипты
  npm(['rebuild', 'better-sqlite3', '--ignore-scripts=false'], ROOT);
  probe = sqliteProbe();
  if (!probe.ok) {
    fail(`better-sqlite3 не работает: ${probe.detail}`);
    say('');
    say('Что делать:');
    say('  1) Поставить "Build Tools for Visual Studio" с workload «Desktop development with C++»');
    say('     https://visualstudio.microsoft.com/visual-cpp-build-tools/ , затем: npm rebuild better-sqlite3');
    say('  2) Или использовать Node.js 22+ на поддерживаемой платформе (win32/linux/darwin, x64/arm64) —');
    say('     там бинарник уже входит в пакет и компиляция не нужна.');
    process.exit(1);
  }
}
ok(`better-sqlite3 ${sqliteVersion()} — загружается, SQLite работает`);

/* 3. Приложение: web/ (vite, vue, tangl-viewer). */
for (const dir of ['web']) {
  say(`== npm install: ${dir} ==`);
  code = npm(['install', '--no-audit', '--no-fund'], path.join(ROOT, dir));
  if (code !== 0) {
    fail(`npm install (${dir}) завершился с кодом ${code}`);
    process.exit(code);
  }
  ok(`${dir}/node_modules`);
}

say('');
say('Dependencies installed. Дальше: make build (или целиком make setup).');
