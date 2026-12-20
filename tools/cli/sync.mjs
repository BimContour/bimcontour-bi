// Sync one or more Tangl models via the running server.
// Usage: node tools/cli/sync.mjs [ModelName ...] [--force]
// Model names are required: pass them as arguments or via SYNC_MODELS="name1 name2".
const PORT = Number(process.env.PORT || 8790);
const BASE = process.env.BIMCONTOUR_BI_URL || `http://127.0.0.1:${PORT}`;

const argv = process.argv.slice(2);
const force = argv.includes('--force');
const names = argv.filter((a) => !a.startsWith('--'));
const envNames = (process.env.SYNC_MODELS || '').split(/\s+/).filter(Boolean);
const targets = names.length ? names : envNames;

const say = (s = '') => console.log(s);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(pathname, options = {}, timeoutMs = 30000) {
  const res = await fetch(BASE + pathname, { ...options, signal: AbortSignal.timeout(timeoutMs) });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { data = null; }
  if (!res.ok) {
    const code = data?.error?.code || res.status;
    throw new Error(`${code}: ${data?.error?.message || text.slice(0, 200)}`);
  }
  return data;
}

async function ensureServer() {
  try {
    const h = await api('/api/health', {}, 3000);
    if (h?.ok) return;
  } catch { /* fallthrough */ }
  say(`Сервер не отвечает: ${BASE}`);
  say('Запустите: make start   (или make dev)');
  process.exit(1);
}

async function resolveModel(name) {
  const data = await api(`/api/models?search=${encodeURIComponent(name)}&page=1&pageSize=20`);
  const items = data?.items || [];
  const model = items.find((m) => m.name === name) || items.find((m) => m.name.toLowerCase() === name.toLowerCase());
  if (!model) return null;
  const latest = model.latest || (model.versions || [])[0] || null;
  if (!latest?.id) return null;
  return { modelId: model.id, modelName: model.name, versionId: latest.id, versionIndex: latest.versionIndex, elements: latest.totalElementsCount ?? null, synced: !!model.synced };
}

async function main() {
  if (!targets.length) {
    say('Укажите имена моделей Tangl: make sync MODELS="Модель_1 Модель_2"');
    say('или передайте их через SYNC_MODELS="Модель_1 Модель_2".');
    process.exit(1);
  }
  await ensureServer();
  say(`Синхронизация ${targets.length} модель(ей) через ${BASE}`);
  const items = [];
  for (const name of targets) {
    const model = await resolveModel(name);
    if (!model) {
      say(`  ! ${name} — не найдена в каталоге Tangl, пропуск`);
      continue;
    }
    say(`  ${model.modelName} v${model.versionIndex}${model.elements ? ` · ${model.elements} эл.` : ''}${model.synced && !force ? ' (уже есть набор — сервер может пропустить)' : ''}`);
    items.push({ modelId: model.modelId, versionId: model.versionId });
  }
  if (!items.length) {
    say('Нечего синхронизировать.');
    process.exit(1);
  }
  const started = await api('/api/sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ source: 'tangl', items, options: { force } }),
  }, 60000);
  const jobId = started.jobId;
  say(`Задача: ${jobId} (${started.state})`);
  let lastLine = '';
  const deadline = Date.now() + 45 * 60 * 1000;
  while (Date.now() < deadline) {
    await sleep(1500);
    const job = await api(`/api/sync/jobs/${jobId}`, {}, 15000);
    const line = `[${job.state}] ${job.stage || ''} ${job.progress?.done ?? 0}/${job.progress?.total ?? '?'} — ${job.message || ''}`;
    if (line !== lastLine) {
      say(line.replace(/\s+/g, ' '));
      lastLine = line;
    }
    if (['done', 'error', 'cancelled'].includes(job.state)) {
      say('');
      if (job.state === 'done') {
        for (const item of job.items || []) {
          say(`  ${item.modelName} v${item.versionIndex}: ${item.state}${item.elements ? `, ${item.elements} эл.` : ''}${item.error ? ', ошибка: ' + item.error : ''}`);
        }
        for (const set of job.result?.sets || []) say(`  набор #${set.setId}: ${set.elements} элементов, ${set.fields} полей`);
        say('Готово.');
        process.exit(0);
      }
      say(`Синхронизация завершилась: ${job.state}${job.message ? ' — ' + job.message : ''}`);
      process.exit(1);
    }
  }
  say('Превышено время ожидания задачи (45 мин).');
  process.exit(1);
}

main().catch((error) => {
  say(`Ошибка: ${error.message}`);
  process.exit(1);
});
