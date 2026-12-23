import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function freePort() {
  return await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
}

async function waitForHealth(baseUrl, child) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Сервер завершился с кодом ${child.exitCode}`);
    try {
      const response = await fetch(`${baseUrl}/api/health`, { signal: AbortSignal.timeout(1500) });
      if (response.ok) return;
    } catch { /* server still starting */ }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error('Сервер не ответил на /api/health за 20 секунд');
}

test('HTTP API starts on neutral demo data without Tangl credentials', async (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bimcontour-bi-api-'));
  const webDist = path.join(tempDir, 'dist');
  const indexHtml = '<!doctype html><title>BimContour BI</title>';
  fs.mkdirSync(path.join(webDist, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(webDist, 'index.html'), indexHtml);
  fs.writeFileSync(path.join(webDist, 'assets', 'current.js'), 'export {};');
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  let stderr = '';
  const child = spawn(process.execPath, ['server/src/index.mjs'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      BIMCONTOUR_DATA_DIR: tempDir,
      TANGL_CFG_PATH: path.join(tempDir, 'missing-token.cfg'),
      WEB_DIST: webDist,
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  child.stderr.on('data', (chunk) => { stderr += String(chunk); });

  t.after(async () => {
    if (child.exitCode === null) {
      child.kill();
      await Promise.race([
        new Promise((resolve) => child.once('exit', resolve)),
        new Promise((resolve) => setTimeout(resolve, 3000)),
      ]);
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  await waitForHealth(base, child);

  const page = await fetch(`${base}/reports/1`);
  assert.equal(page.status, 200);
  assert.equal(page.headers.get('cache-control'), 'no-cache');
  assert.equal(await page.text(), indexHtml);

  const currentAsset = await fetch(`${base}/assets/current.js`);
  assert.equal(currentAsset.status, 200);
  assert.match(currentAsset.headers.get('content-type'), /javascript/);
  assert.equal(await currentAsset.text(), 'export {};');

  const missingAsset = await fetch(`${base}/assets/previous.js`, { method: 'HEAD' });
  assert.equal(missingAsset.status, 404);
  assert.equal(missingAsset.headers.get('cache-control'), 'no-cache');

  const getJson = async (pathname, options) => {
    const response = await fetch(`${base}/api${pathname}`, options);
    const body = await response.json();
    return { response, body };
  };

  const health = await getJson('/health');
  assert.equal(health.response.status, 200);
  assert.equal(health.body.ok, true);

  const status = await getJson('/status');
  assert.equal(status.response.status, 200);
  assert.equal(status.body.app.name, 'BimContour BI');
  assert.equal(status.body.token.valid, false);
  assert.equal(status.body.token.companyId, null);
  assert.equal(status.body.sources.dwh.available, false);
  assert.equal(status.body.activeSource, 'tangl');
  assert.equal(status.body.db.reports, 1);

  const reports = await getJson('/reports');
  assert.equal(reports.response.status, 200);
  assert.equal(reports.body.items.length, 1);
  assert.equal(reports.body.items[0].type, 'budget');
  assert.deepEqual(reports.body.items[0].settings.sheets.map((sheet) => sheet.id), [
    'general', 'monolith', 'facade', 'doors', 'premises', 'comparison', 'tep',
  ]);

  const positions = await getJson('/reports/1/positions?withStats=0');
  assert.equal(positions.response.status, 200);
  assert.equal(positions.body.positions.length, 10);
  assert.ok(positions.body.positions.every((position) => position.code.startsWith('DEMO-') || position.code.startsWith('TEP-DEMO-')));

  const matrix = await getJson('/reports/1/report/general?sheet=general');
  assert.equal(matrix.response.status, 200);
  assert.equal(matrix.body.kpi.elements, 0);
  assert.equal(matrix.body.meta.positions, 6);

  const tep = await getJson('/reports/1/report/general?sheet=tep&includeEmpty=1');
  assert.equal(tep.response.status, 200);
  const tepLeaves = tep.body.flat.filter((row) => row.level === 3);
  assert.equal(tepLeaves.length, 4);
  assert.ok(tepLeaves.every((row) => row.label.endsWith('(демо)')));

  const sourceSwitch = await getJson('/sources/active', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ source: 'dwh' }),
  });
  assert.equal(sourceSwitch.response.status, 409);
  assert.equal(sourceSwitch.body.error.code, 'dwh_not_available');

  const createSheet = (preset) => getJson('/reports/1/sheets', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ preset }),
  });
  assert.equal((await createSheet('facade')).body.error.code, 'sheet_exists');
  assert.equal((await getJson('/reports/1/sheets/facade', { method: 'DELETE' })).response.status, 200);
  const restored = await createSheet('facade');
  assert.equal(restored.response.status, 200);
  assert.equal(restored.body.sheet.id, 'facade');

  // Startup may emit a non-fatal warning about an empty model catalog in a fresh DB.
  assert.ok(!/uncaughtException|FAILED TO START/i.test(stderr), stderr.slice(0, 1200));
});
