// Local project checks: Node version, required files, JSON validity and JS syntax.
// Usage: node tools/cli/check.mjs
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const say = (s = '') => console.log(s);
let failed = 0;
let warned = 0;
const ok = (m) => say(`OK    ${m}`);
const warn = (m) => { warned += 1; say(`WARN  ${m}`); };
const fail = (m) => { failed += 1; say(`FAIL  ${m}`); };
const rel = (p) => path.relative(ROOT, p).replace(/\\/g, '/');

/* 1. Node version */
const major = Number(process.versions.node.split('.')[0]);
major >= 22 ? ok(`Node.js ${process.versions.node}`) : fail(`Node.js ${process.versions.node} — нужен Node.js 22+`);

/* 2. Required files */
const required = [
  'package.json', 'package-lock.json', 'web/package.json', 'web/package-lock.json',
  'server/src/index.mjs', 'server/seed/seed.meta.json', 'server/seed/positions.seed.json',
  'server/seed/positions-tep.seed.json', 'README.md', 'LICENSE',
  'docs/ARCHITECTURE.md', 'docs/API.md', 'site/index.html',
  '.github/workflows/ci.yml', '.github/workflows/pages.yml',
];
for (const file of required) {
  const p = path.join(ROOT, file);
  fs.existsSync(p) ? ok(`файл ${file}`) : fail(`нет файла ${file}`);
}

/* 3. JSON validity */
function walkFiles(dir, predicate, acc = []) {
  if (!fs.existsSync(dir)) return acc;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.git') continue;
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(p, predicate, acc);
    else if (predicate(p)) acc.push(p);
  }
  return acc;
}
const jsonFiles = [
  'package.json', 'web/package.json', 'web/src/api/mock-articles.json',
  ...walkFiles(path.join(ROOT, 'server', 'seed'), (p) => p.endsWith('.json'))
    .map((p) => path.relative(ROOT, p).replace(/\\/g, '/')),
];
for (const file of [...new Set(jsonFiles)]) {
  const p = path.join(ROOT, file);
  if (!fs.existsSync(p)) continue;
  try {
    const data = JSON.parse(fs.readFileSync(p, 'utf8'));
    const info = Array.isArray(data) ? `${data.length} элементов` : `${Object.keys(data).length} ключей`;
    ok(`JSON ${file} (${info})`);
  } catch (error) {
    fail(`JSON ${file}: ${error.message}`);
  }
}

/* 4. JS syntax: server/src, tools, tests, web/src */
const jsFiles = [
  ...walkFiles(path.join(ROOT, 'server', 'src'), (p) => p.endsWith('.mjs')),
  ...walkFiles(path.join(ROOT, 'tools'), (p) => p.endsWith('.mjs')),
  ...walkFiles(path.join(ROOT, 'tests'), (p) => p.endsWith('.mjs')),
  ...walkFiles(path.join(ROOT, 'web', 'src'), (p) => p.endsWith('.js')),
];
let syntaxFailed = 0;
for (const file of jsFiles) {
  const res = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  if (res.status !== 0) {
    syntaxFailed += 1;
    fail(`синтаксис ${rel(file)}: ${(res.stderr || '').split('\n').slice(0, 2).join(' ')}`);
  }
}
syntaxFailed === 0 ? ok(`синтаксис JS: ${jsFiles.length} файлов`) : fail(`синтаксис JS: ${syntaxFailed} ошибок`);

/* 5. Optional local artifacts */
const distIndex = path.join(ROOT, 'web/dist/index.html');
fs.existsSync(distIndex) ? ok('web/dist собран (make build)') : warn('web/dist не собран — make build');
fs.existsSync(path.join(ROOT, 'web/node_modules')) ? ok('web/node_modules') : warn('нет web/node_modules — make install');
fs.existsSync(path.join(ROOT, 'node_modules')) ? ok('node_modules') : warn('нет node_modules — make install');

/* 6. Data DB (optional) */
const dataDir = process.env.BIMCONTOUR_DATA_DIR || path.join(ROOT, 'data');
const dbFile = path.join(dataDir, 'bimcontour-bi.sqlite');
if (fs.existsSync(dbFile)) {
  const mb = (fs.statSync(dbFile).size / 1e6).toFixed(1);
  ok(`БД ${rel(dbFile)} (${mb} МБ)`);
} else {
  warn('локальная БД ещё не создана — запустите сервер (make start)');
}

/* 7. Git status (informational) */
const git = spawnSync('git', ['status', '--porcelain'], { cwd: ROOT, encoding: 'utf8' });
if (git.status === 0) {
  const dirty = (git.stdout || '').trim().split(/\r?\n/).filter(Boolean).length;
  dirty === 0 ? ok('git: рабочее дерево чистое') : warn(`git: ${dirty} изменённых/новых файлов`);
} else {
  warn('git недоступен');
}

say('');
say(`${failed ? 'ПРОВАЛЕНО' : 'OK'}: ${failed} ошибок, ${warned} предупреждений`);
process.exit(failed ? 1 : 0);
