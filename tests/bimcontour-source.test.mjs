import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { readXlsxSheet } from '../server/src/semantic/xlsx-reader.mjs';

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
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('Сервер не ответил на /api/health за 20 секунд');
}

/**
 * A tiny in-process stand-in for BimContour Storage. The real storage service has its
 * own repository and integration tests; here BI checks its HTTP adapter, mapping and sync.
 */
async function startFakeStorage(rows, fields) {
  const port = await freePort();
  const tableRequests = [];
  const versionId = 'bcv-11111111-1111-4111-8111-111111111111';
  const modelId = 'bc-22222222-2222-4222-8222-222222222222';
  const versions = [
    {
      id: versionId, versionIndex: 2, date: '2026-12-21T10:00:00.000Z', totalElementsCount: rows.length,
      status: 'completed', completedAt: '2026-12-21T10:00:00.000Z', elements: rows.length,
      fields: fields.length, geometryElements: 4,
    },
    {
      id: 'bcv-33333333-3333-4333-8333-333333333333', versionIndex: 1, date: '2026-12-20T10:00:00.000Z',
      totalElementsCount: rows.length, status: 'completed', elements: rows.length, fields: fields.length, geometryElements: 0,
    },
  ];
  const catalog = {
    updatedAt: '2026-12-21T10:00:00.000Z',
    source: 'bimcontour',
    total: 1,
    items: [{ id: modelId, name: 'Демо-проект BimContour', externalModelId: 'project-demo-0001', versionsCount: 2, versions, latest: versions[0] }],
  };
  const geometry = {
    versionId,
    modelId,
    total: 4,
    offset: 0,
    limit: 5000,
    items: [
      { guid: rows[0].Guid, elNum: 1, name: rows[0].Name, category: rows[0].Category, triangles: 1, positions: [0, 0, 0, 1, 0, 0, 0, 1, 0] },
      { guid: rows[1].Guid, elNum: 2, name: rows[1].Name, category: rows[1].Category, triangles: 12, bounds: { min: [0, 0, 0], max: [0.4, 0.4, 3] } },
      {
        guid: rows[3].Guid, elNum: 4, name: rows[3].Name, category: rows[3].Category, triangles: 2,
        positions: [0, 0, 0, 1, 0, 0, 1, 0, 2, 0, 0, 2], indices: [0, 1, 2, 0, 2, 3],
      },
      { guid: rows[6].Guid, elNum: 7, name: rows[6].Name, category: rows[6].Category,
        triangles: 12, bounds: { min: [0, 0, 0], max: [5, 0.2, 3] } },
    ],
  };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const json = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.method === 'GET' && url.pathname === '/api/summary') {
      return json(200, {
        name: 'BimContour Storage', models: 1, versions: 2, elements: rows.length * 2,
        geometryElements: 4, uploading: 0, updatedAt: catalog.updatedAt,
      });
    }
    if (req.method === 'GET' && url.pathname === '/api/models') {
      const search = String(url.searchParams.get('search') || '').toLowerCase();
      const items = search ? catalog.items.filter((m) => m.name.toLowerCase().includes(search)) : catalog.items;
      return json(200, { ...catalog, total: items.length, items });
    }
    if (req.method === 'GET' && url.pathname === `/api/models/${modelId}/versions`) {
      return json(200, { modelId, modelName: catalog.items[0].name, items: versions });
    }
    if (req.method === 'GET' && url.pathname === `/api/versions/${versionId}/columns`) {
      return json(200, { versionId, items: fields });
    }
    if (req.method === 'POST' && url.pathname === `/api/versions/${versionId}/table`) {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const requested = JSON.parse(raw || '{}').fields || [];
      tableRequests.push(requested);
      const projected = rows.map((row) => {
        const out = {
          Id: row.Id, Guid: row.Guid, ElementGuid: row.ElementGuid, Name: row.Name, Type: row.Type,
          Category: row.Category, ElNum: row.ElNum, IsRef: row.IsRef,
          ModelId: modelId, ModelName: catalog.items[0].name, ModelVersionId: versionId,
        };
        for (const field of requested) {
          if (Object.hasOwn(row, field)) out[field] = row[field];
        }
        return out;
      });
      return json(200, { rows: projected, isReady: true });
    }
    if (req.method === 'GET' && url.pathname === `/api/versions/${versionId}/geometry`) {
      return json(200, geometry);
    }
    if (req.method === 'GET' && url.pathname === `/api/versions/${versionId}/elements`) {
      const guid = url.searchParams.get('guid');
      const elNum = url.searchParams.get('elNum');
      const row = rows.find((item) => (guid && item.Guid === guid) || (elNum !== null && String(item.ElNum) === elNum));
      if (!row) return json(404, { error: { code: 'element_not_found', message: 'Элемент не найден' } });
      const properties = {};
      for (const [key, value] of Object.entries(row)) {
        if (['Id', 'Guid', 'ElementGuid', 'ElNum', 'IsRef', 'Name', 'Type', 'Category'].includes(key)) continue;
        if (value !== null && value !== undefined) properties[key] = value;
      }
      return json(200, {
        versionId, modelId, guid: row.Guid, elNum: row.ElNum, revitId: row.Id,
        name: row.Name, type: row.Type, category: row.Category, properties,
      });
    }
    return json(404, { error: { code: 'not_found', message: `stub: ${req.method} ${url.pathname}` } });
  });
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${port}`,
    modelId,
    versionId,
    tableRequests,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

test('BimContour source: HTTP storage catalog -> sync -> report and viewer geometry', async (t) => {
  const descriptionField = "Pars.Тип.Pars['Описание по классификатору']";
  const buildingField = "Pars['KS_Номер корпуса']";
  const floorField = "Pars['KS_Номер этажа']";
  const row = (guid, elNum, fields) => ({
    Id: String(1000 + elNum), Guid: guid, ElementGuid: guid, ElNum: elNum, IsRef: 0,
    Name: fields.Name, Type: fields.Name, Category: fields.Category, ...fields,
  });
  const rows = [
    row('11111111-1111-4111-8111-111111111101', 1, {
      Name: 'Демо-плита 1', Category: 'Перекрытия',
      [descriptionField]: 'DEMO_Фундаментная плита', 'Pars.Объем': '12.5', 'Pars.Площадь': '30',
      'Pars.KS_Описание': 'Учебная плита', [buildingField]: 'Корпус A', [floorField]: '1',
    }),
    row('11111111-1111-4111-8111-111111111102', 2, {
      Name: 'Демо-колонна 1', Category: 'Колонны',
      [descriptionField]: 'DEMO_Монолитная колонна', 'Pars.Объем': '4.25', 'Pars.Площадь': '8',
      'Pars.KS_Описание': 'Учебная колонна', [buildingField]: 'Корпус A', [floorField]: '2',
      'Plan.Kind': 'column', 'Plan.Level': 'Уровень 2', 'Plan.Elevation': 0,
    }),
    row('11111111-1111-4111-8111-111111111103', 3, {
      Name: 'Демо-окно 1', Category: 'Окна',
      [descriptionField]: 'DEMO_Оконный блок', 'Pars.Объем': '1', 'Pars.Площадь': '6.5',
      'Pars.KS_Описание': 'Учебное окно', [buildingField]: 'Корпус B', [floorField]: '1',
    }),
    row('11111111-1111-4111-8111-111111111104', 4, {
      Name: 'Демо-дверь 1', Category: 'Двери',
      [descriptionField]: 'DEMO_Дверной блок', 'Pars.Объем': '0.8', 'Pars.Площадь': '2.1',
      'Pars.ADSK_Количество': '1', 'Pars.KS_Описание': 'Учебная дверь', [buildingField]: 'Корпус B', [floorField]: '1',
      'Plan.Kind': 'door', 'Plan.Elevation': 0, 'Plan.DoorWidth': '1000', 'Plan.DoorHeight': '2100',
      'Plan.DoorLength': '120', 'Pars.KS_Тип помещения': 'Техническое',
    }),
    row('11111111-1111-4111-8111-111111111105', 5, {
      Name: 'Демо-прочий элемент', Category: 'Обобщенные модели',
      [descriptionField]: 'Мокрый фасад', 'Pars.Объем': '9', 'Pars.Площадь': '10',
      'Pars.KS_Описание': 'Учебный неопознанный элемент', [buildingField]: 'Корпус A', [floorField]: '3',
    }),
    row('11111111-1111-4111-8111-111111111106', 6, {
      Name: 'Учебное помещение', Category: 'Помещения', [buildingField]: 'Корпус A',
      'Plan.Kind': 'room', 'Plan.Level': 'Уровень 2', 'Plan.Elevation': 0,
      'Plan.RoomNumber': '201', 'Plan.RoomName': 'Учебное помещение', 'Plan.RoomArea': 20,
      'Pars.KS_Назначение': 'МОП (ЛК)',
      'Plan.RoomBoundary': '0,0;5,0;5,4;0,4|1,1;2,1;2,2;1,2',
    }),
    row('11111111-1111-4111-8111-111111111107', 7, {
      Name: 'Учебная стена', Category: 'Стены', [buildingField]: 'Корпус A', [floorField]: '2',
      'Plan.Kind': 'wall', 'Plan.WallWidth': 200, 'Plan.Elevation': 0,
      [descriptionField]: 'Стена наружная',
      "Pars.Тип.Pars['Код по классификатору']": '09.02.03',
    }),
    row('11111111-1111-4111-8111-111111111108', 8, {
      Name: 'А', Category: 'Оси', IsRef: 1, [buildingField]: 'Корпус A',
      'Plan.Kind': 'grid', 'Plan.GridCurves': '-1,0;6,0', 'Plan.Level': 'Уровень 2',
    }),
  ];
  const fields = [...new Set(rows.flatMap((item) => Object.keys(item)).filter((key) => ![
    'Id', 'Guid', 'ElementGuid', 'ElNum', 'IsRef', 'Name', 'Type', 'Category',
  ].includes(key)))];
  const storage = await startFakeStorage(rows, fields);
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bimcontour-bi-native-http-'));
  const refDir = path.join(tempDir, 'ref');
  fs.mkdirSync(refDir);
  fs.writeFileSync(path.join(refDir, 'facade-mapping.json'), JSON.stringify({
    rows: [{ KEY_FASADE: '1', 'Статья затрат (табула)': 'Демо фасад',
      'Уровень 2_ФАСАД': 'Устройство мокрого фасада', 'Уровень 3_ФАСАД': 'Устройство мокрого фасада' }],
  }));
  const legacyDir = path.join(tempDir, 'reports', '1', 'revit-csv');
  fs.mkdirSync(legacyDir, { recursive: true });
  fs.writeFileSync(path.join(legacyDir, 'legacy.csv'), [
    'Building;KSlvlnum;Category;Number;Path_D;ViewBoxW;ViewBoxH',
    'Корпус A;2;Помещение;CSV-201;M0,0 L20,0 L20,20 Z;20;20',
  ].join('\n'));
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
      BIMCONTOUR_STORAGE_URL: storage.url,
      TANGL_CFG_PATH: path.join(tempDir, 'missing-token.cfg'),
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
    await storage.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });
  await waitForHealth(base, child);

  const call = async (pathname, { method = 'GET', body } = {}) => {
    const response = await fetch(`${base}/api${pathname}`, {
      method,
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, body: await response.json() };
  };

  let status = await call('/status');
  assert.equal(status.status, 200);
  assert.equal(status.body.activeSource, 'tangl');
  assert.equal(status.body.sources.bimcontour.available, true);
  assert.equal(status.body.sources.bimcontour.models, 1);
  assert.equal(status.body.sources.bimcontour.versions, 2);
  assert.equal(status.body.sources.tangl.available, false);

  const active = await call('/sources/active');
  assert.equal(active.body.sources.bimcontour.available, true);

  const db = new Database(path.join(tempDir, 'bimcontour-bi.sqlite'));
  try {
    const insert = db.prepare(`INSERT INTO sync_sets
      (source, model_id, model_name, version_id, version_index, version_date, elements, fields, field_names_json, synced_at)
      VALUES ('tangl', ?, ?, ?, 1, ?, 0, 0, '[]', ?)`);
    const tanglSet = insert.run('newer', 'Новая модель', 'tg-newer', '2026-03-01T10:00:00Z', '2026-03-01T10:00:00Z');
    insert.run('older', 'Старая модель', 'tg-older', '2026-02-01T10:00:00Z', '2026-03-02T10:00:00Z');
    db.prepare(`INSERT INTO elements (set_id, guid, element_guid, el_num, category, name, model_version_id, building, floor, data_json)
      VALUES (?, 'tg-room', 'revit-room-id', 7, 'Помещения', 'Помещение Tangl', 'tg-newer', 'Корпус A', '2', ?)`)
      .run(Number(tanglSet.lastInsertRowid), JSON.stringify({
        'Pars.Номер': 'T-201', 'Pars.Площадь': 21, 'Pars.KS_Назначение': 'Кладовая',
      }));
  } finally {
    db.close();
  }
  const tanglModels = await call('/reports/1/models', {
    method: 'PUT', body: { models: ['older', 'newer'] },
  });
  assert.equal(tanglModels.status, 200);
  assert.deepEqual(tanglModels.body.sets.map((set) => set.model_id), ['newer', 'older']);

  // Source switch works without a Tangl token.
  const switched = await call('/sources/active', { method: 'PUT', body: { source: 'bimcontour' } });
  assert.equal(switched.status, 200);
  assert.equal(switched.body.activeSource, 'bimcontour');
  assert.deepEqual((await call('/reports/1')).body.sets, []);

  let models = await call('/models?allVersions=1');
  assert.equal(models.status, 200);
  assert.equal(models.body.source, 'bimcontour');
  assert.equal(models.body.total, 1);
  const model = models.body.items[0];
  assert.equal(model.id, storage.modelId);
  assert.equal(model.versionsCount, 2);
  assert.deepEqual(model.versions.map((item) => item.versionIndex), [2, 1]);
  assert.equal(model.latest.totalElementsCount, rows.length);
  assert.equal(model.latest.geometryElements, 4);
  assert.equal(model.synced, null);

  models = await call('/models?pageSize=1&search=демо');
  assert.equal(models.body.total, 1);
  assert.equal(models.body.items[0].versions.length, 1);
  models = await call('/models?search=несуществующая');
  assert.equal(models.body.total, 0);

  const versions = await call(`/models/${storage.modelId}/versions`);
  assert.equal(versions.status, 200);
  assert.equal(versions.body.modelName, 'Демо-проект BimContour');
  assert.equal(versions.body.items.length, 2);
  assert.equal(versions.body.items[0].synced, false);

  const columns = await call(`/columns?modelVersionId=${storage.versionId}`);
  assert.equal(columns.status, 200);
  const keys = columns.body.items.map((item) => item.key);
  assert.ok(keys.includes('Pars.Объем'));
  assert.ok(keys.includes(descriptionField));
  assert.ok(!keys.includes('Guid'));

  // Sync pulls rows from storage in batches of requested fields.
  const syncStart = await call('/sync', { method: 'POST', body: { source: 'bimcontour', items: [{ modelId: storage.modelId }] } });
  assert.equal(syncStart.status, 200, JSON.stringify(syncStart.body));
  let job = null;
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    job = (await call(`/sync/jobs/${syncStart.body.jobId}`)).body;
    if (['done', 'error', 'cancelled'].includes(job.state)) break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.equal(job?.state, 'done', JSON.stringify(job?.error || job?.log?.slice(-5)));
  const setId = job.result.sets[0].setId;
  assert.equal(job.result.sets[0].versionId, storage.versionId);
  assert.equal(job.result.sets[0].elements, rows.length - 1);
  assert.ok(storage.tableRequests.length >= 1);
  assert.ok(storage.tableRequests[0].includes('Pars.Объем'));

  const sets = await call('/sync/sets');
  const set = sets.body.items.find((item) => item.setId === setId);
  assert.equal(set.source, 'bimcontour');
  assert.equal(set.modelId, storage.modelId);
  assert.equal(set.versionId, storage.versionId);

  // Repeated sync is skipped (source is included in the lookup).
  const again = await call('/sync', { method: 'POST', body: { source: 'bimcontour', items: [{ modelId: storage.modelId }] } });
  let againJob = null;
  for (let i = 0; i < 200; i += 1) {
    againJob = (await call(`/sync/jobs/${again.body.jobId}`)).body;
    if (['done', 'error', 'cancelled'].includes(againJob.state)) break;
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  assert.equal(againJob.state, 'done');
  assert.equal(againJob.result.sets[0].skipped, true);

  models = await call('/models');
  assert.equal(models.body.items[0].synced.setId, setId);
  assert.equal(models.body.items[0].synced.source, 'bimcontour');
  assert.equal(models.body.items[0].latest.synced, true);
  const versionsAfter = await call(`/models/${storage.modelId}/versions`);
  assert.equal(versionsAfter.body.items.find((item) => item.id === storage.versionId).synced, true);
  assert.equal(versionsAfter.body.items.find((item) => item.versionIndex === 1).synced, false);

  // The report is calculated from the BimContour snapshot.
  const attached = await call('/reports/1/models', {
    method: 'PUT', body: { models: [{ modelId: storage.modelId, modelName: 'Демо-проект BimContour' }] },
  });
  assert.equal(attached.status, 200, JSON.stringify(attached.body));
  assert.equal(attached.body.sets.length, 1);
  assert.equal(attached.body.sets[0].source, 'bimcontour');

  const general = await call('/reports/1/report/general?sheet=general');
  assert.equal(general.status, 200);
  assert.equal(general.body.kpi.elements, rows.length - 1);
  assert.equal(general.body.kpi.typesWithData, 4);
  assert.equal(general.body.kpi.volume, 16.75);
  assert.equal(general.body.kpi.area, 6.5);
  assert.equal(general.body.meta.unmatchedElements, 3);
  const leaf = general.body.flat.find((item) => item.level === 3 && item.pathId === 'DEMO-01-01-01');
  assert.equal(leaf.bim, 12.5);
  assert.equal(leaf.elements, 1);
  const elements = await call('/reports/1/report/elements?sheet=general&pathId=DEMO-01-01-01');
  assert.equal(elements.body.total, 1);
  assert.equal(elements.body.items[0].name, 'Демо-плита 1');
  assert.equal(elements.body.items[0].building, 'Корпус A');

  const floorQuery = (building, floor, selected = setId) => new URLSearchParams({
    building, floor, setIds: selected,
  });
  const roomPlan = `/reports/1/pages/premises/plan?${floorQuery('Корпус A', '2')}`;
  const nativePlan = await call(roomPlan);
  assert.equal(nativePlan.status, 200);
  assert.deepEqual(nativePlan.body.items.map((item) => item.category), ['Помещение', 'Колонна', 'Стена']);
  assert.deepEqual(nativePlan.body.axes, [{ name: 'А', path: 'M0.00,400.00 L700.00,400.00', ends: [[0, 400], [700, 400]] }]);
  assert.equal(nativePlan.body.items[0].number, '201');
  assert.equal(nativePlan.body.items[0].department, 'МОП (ЛК)');
  assert.equal(nativePlan.body.items[0].fill, '#D0526D');
  assert.deepEqual(nativePlan.body.legend, [{ purpose: 'МОП (ЛК)', color: '#D0526D' }]);
  assert.equal(nativePlan.body.items[0].modelVersionId, storage.versionId);
  assert.equal(nativePlan.body.items[0].elNum, 6);
  assert.equal(nativePlan.body.items[0].path.match(/ Z/g).length, 2);
  assert.ok(nativePlan.body.items[0].labelPoint.every(Number.isFinite));
  assert.equal(nativePlan.body.items[2].wallHeight, 3000);
  assert.equal(nativePlan.body.items[2].wallWidth, 200);
  assert.equal(nativePlan.body.items[2].wallDescription, 'Стена наружная');
  assert.equal(nativePlan.body.items[2].wallCode, '09.02.03');
  assert.ok(nativePlan.body.warnings.some((warning) => warning.includes('боксам')));
  const premises = await call(`/reports/1/pages/premises?setIds=${setId}`);
  assert.equal(premises.body.rows[0].number, '201');
  assert.equal(premises.body.rows[0].floor, '2');
  assert.equal(premises.body.rows[0].elNum, 6);
  assert.equal(premises.body.rows[0].color, nativePlan.body.items[0].fill);
  assert.equal(premises.body.footprints[0].elNum, 6);
  const comparison = await call(`/reports/1/pages/comparison/plan?${floorQuery('Корпус A', '2')}`);
  assert.deepEqual(comparison.body.items, nativePlan.body.items);
  const doorPlan = await call(`/reports/1/pages/doors/plan?${floorQuery('Корпус B', '1')}`);
  assert.equal(doorPlan.body.items[0].category, 'Дверь');
  assert.equal(doorPlan.body.items[0].doorWidth, 1000);
  assert.equal(doorPlan.body.items[0].doorHeight, 2100);
  assert.equal(doorPlan.body.items[0].doorLength, 120);
  assert.equal(doorPlan.body.items[0].doorRoomType, 'Техническое');
  assert.deepEqual(doorPlan.body.axes, []);
  assert.equal(doorPlan.body.items[0].open, true);
  const excluded = await call(`/reports/1/pages/premises/plan?${floorQuery('Корпус A', '2', 9999)}`);
  assert.deepEqual(excluded.body.items, []);

  const exported = await fetch(`${base}/api/reports/1/export.xlsx`);
  assert.equal(exported.status, 200);
  assert.match(exported.headers.get('content-type'), /spreadsheetml/);
  const workbook = path.join(tempDir, 'report.xlsx');
  fs.writeFileSync(workbook, Buffer.from(await exported.arrayBuffer()));
  const exportedRooms = readXlsxSheet(workbook, { preferredSheets: ['Помещения'] });
  assert.equal(exportedRooms.sheetName, 'Помещения');
  assert.ok(exportedRooms.sheetNames.includes('Общее'));
  assert.equal(exportedRooms.rows[1][2], '201');
  assert.equal(exportedRooms.rows[1][5], 20);
  const exportedModels = readXlsxSheet(workbook, { preferredSheets: ['Подключённые модели'] });
  assert.equal(exportedModels.rows.length, 2);
  assert.equal(exportedModels.rows[1][1], 'bimcontour');
  assert.equal(exportedModels.rows[1][2], model.name);

  await call('/sources/active', { method: 'PUT', body: { source: 'tangl' } });
  const tanglReport = await call('/reports/1');
  assert.deepEqual(tanglReport.body.sets.map((set) => set.model_id), ['newer', 'older']);
  assert.deepEqual(tanglReport.body.report.settings.models.map((item) => item.modelId), ['newer', 'older']);
  const leaked = await call(`/reports/1/report/general?sheet=general&setIds=${setId}`);
  assert.equal(leaked.body.kpi.elements, 0);
  assert.deepEqual((await call(roomPlan)).body.items, []);
  const tanglPremises = await call('/reports/1/pages/premises');
  assert.equal(tanglPremises.body.rows[0].number, 'T-201');
  assert.equal(tanglPremises.body.rows[0].area, 21);
  assert.equal(tanglPremises.body.rows[0].elNum, 7);
  assert.notEqual(tanglPremises.body.rows[0].color, '#D9D9D9');
  assert.deepEqual(tanglPremises.body.legend, [{ purpose: 'Кладовая', color: tanglPremises.body.rows[0].color }]);
  const tanglComparison = await call('/reports/1/pages/comparison');
  assert.equal(tanglComparison.body.rows[0].numberBim, 'T-201');
  assert.equal(tanglComparison.body.rows[0].elements[0].elNum, 7);
  const tanglPlanData = await call('/reports/1/tangl-plan-elements');
  assert.equal(tanglPlanData.body.models[0].items[0].number, 'T-201');
  assert.equal(tanglPlanData.body.models[0].items[0].elNum, 7);
  assert.equal(tanglPlanData.body.models[0].items[0].fill, tanglPremises.body.rows[0].color);
  await call('/sources/active', { method: 'PUT', body: { source: 'bimcontour' } });
  assert.deepEqual((await call(roomPlan)).body.items, nativePlan.body.items);
  const savedWhileInactive = await call('/reports/1/models', {
    method: 'PUT', body: { source: 'tangl', models: ['newer'] },
  });
  assert.equal(savedWhileInactive.status, 200);
  assert.deepEqual(savedWhileInactive.body.sets.map((set) => set.model_id), [storage.modelId]);
  await call('/sources/active', { method: 'PUT', body: { source: 'tangl' } });
  assert.deepEqual((await call('/reports/1')).body.sets.map((set) => set.model_id), ['newer']);
  await call('/sources/active', { method: 'PUT', body: { source: 'bimcontour' } });

  // Viewer proxy returns stored geometry; Tangl viewer session rejects native versions.
  const geometry = await call(`/viewer/bimcontour/geometry?versionId=${storage.versionId}&offset=0&limit=5000`);
  assert.equal(geometry.status, 200);
  assert.equal(geometry.body.total, 4);
  assert.equal(geometry.body.items[0].positions.length, 9);
  assert.deepEqual(geometry.body.items[1].bounds, { min: [0, 0, 0], max: [0.4, 0.4, 3] });
  const levels = await call(`/viewer/bimcontour/levels?versionId=${storage.versionId}`);
  assert.equal(levels.status, 200);
  assert.deepEqual(levels.body.items, [{ name: 'Уровень 2', elevation: 0 }]);
  const element = await call(`/viewer/bimcontour/element?versionId=${storage.versionId}&elNum=1`);
  assert.equal(element.status, 200);
  assert.equal(element.body.guid, rows[0].Guid);
  assert.equal(element.body.name, 'Демо-плита 1');
  assert.equal(element.body.category, 'Перекрытия');
  assert.equal(element.body.properties['Pars.Объем'], '12.5');
  assert.equal(element.body.properties['Guid'], undefined);
  const missingElement = await call(`/viewer/bimcontour/element?versionId=${storage.versionId}&elNum=999`);
  assert.equal(missingElement.status, 404);
  const session = await call(`/viewer/session?versionId=${storage.versionId}`);
  assert.equal(session.status, 409);
  assert.equal(session.body.error.code, 'viewer_unsupported');

  // Unknown native version: storage 404 becomes BI 404 (not a fake 500).
  const unknownGeometry = await call('/viewer/bimcontour/geometry?versionId=bcv-missing');
  assert.equal(unknownGeometry.status, 404);

  const { body: { positions } } = await call('/reports/1/positions?withStats=0');
  const slab = positions.find((position) => position.id === 'demo-01-01-01');
  const door = positions.find((position) => position.conditions?.children?.some((condition) => condition.value === 'DEMO_Дверной блок'));
  slab.sheet = 'monolith';
  slab.path = ['Конструктив выше нуля', 'Монолитные работы выше отметки 0', 'Перекрытия', slab.name];
  door.sheet = 'doors';
  positions.push({
    ...slab, id: 'future-slab', code: 'FUTURE-SLAB', typeId: 'future-slab',
    path: ['СМР ниже нуля', 'Монолитные работы ниже 0', 'Перекрытия', slab.name], enabled: false,
  });
  positions.push({
    ...slab, id: 'room-selection', code: 'ROOM-SELECTION', typeId: 'room-selection',
    name: 'Учебное помещение', sheet: 'premises', unit: 'шт', formula: '1',
    conditions: { op: 'and', children: [{ field: 'Name', operator: 'eq', value: rows[5].Name }] },
  });
  const facadeBase = await call('/reports/1/pages/facade');
  assert.equal(facadeBase.body.meta.mappingRows, 1);
  assert.equal(facadeBase.body.meta.rows, 1);
  const facadePosition = {
    ...slab, id: 'facade-selection', code: 'FACADE-SELECTION', typeId: 'facade-selection',
    name: 'Учебный фасад', sheet: 'facade',
    conditions: { op: 'and', children: [{ field: 'Name', operator: 'eq', value: rows[4].Name }] },
  };
  positions.push(facadePosition);
  const save = () => call('/reports/1/positions', { method: 'PUT', body: { positions } });
  const saved = await save();
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const monolith = (await call('/reports/1/pages/monolith')).body;
  assert.equal(monolith.meta.positions, 1);
  assert.equal(monolith.totals.armature, 1.25);
  assert.ok(monolith.rates.some(({ positionId, enabled }) => positionId === 'future-slab' && !enabled));
  const sameNamedRates = monolith.rates.filter(({ article }) => article === slab.name);
  assert.equal(sameNamedRates.length, 2);
  assert.deepEqual(sameNamedRates.find(({ positionId }) => positionId === slab.id)?.path, slab.path.slice(0, 3));
  assert.equal(sameNamedRates.find(({ code }) => code === 'FUTURE-SLAB')?.path[0], 'СМР ниже нуля');
  const emptyMonolith = (await call('/reports/1/pages/monolith?setIds=none')).body;
  assert.equal(emptyMonolith.activeSets.length, 0);
  assert.deepEqual(emptyMonolith.rates, monolith.rates);
  const saveRates = (rebarRates) => call('/reports/1', { method: 'PUT', body: { settings: { rebarRates } } });
  assert.equal((await saveRates({ [slab.id]: -1 })).status, 400);
  const updatedRates = await saveRates({ [slab.id]: 160, 'future-slab': 140 });
  assert.equal(updatedRates.status, 200);
  const rerated = (await call('/reports/1/pages/monolith')).body;
  assert.notEqual(rerated.meta.dataVersion, monolith.meta.dataVersion);
  assert.equal(rerated.meta.dataVersion, updatedRates.body.dataVersion);
  assert.equal(rerated.totals.armature, 2);
  assert.equal((await saveRates({ [slab.id]: 0 })).body.report.settings.rebarRates['future-slab'], 140);
  assert.equal((await call('/reports/1/pages/monolith')).body.totals.armature, 0);
  assert.equal((await saveRates({ [slab.id]: null })).status, 200);
  assert.equal((await call('/reports/1/pages/monolith')).body.totals.armature, null);
  assert.equal((await call('/reports/1/pages/doors')).body.meta.positions, 1);
  assert.deepEqual((await call('/reports/1/pages/premises')).body.rows.map(({ number }) => number), ['201']);
  assert.equal((await call('/reports/1/pages/premises/elements')).body.total, 1);
  assert.equal((await call('/reports/1/pages/facade/elements')).body.total, 1);
  positions.at(-2).enabled = false;
  facadePosition.enabled = false;
  assert.equal((await save()).status, 200);
  assert.deepEqual((await call('/reports/1/pages/premises')).body.rows, []);
  assert.equal((await call('/reports/1/pages/premises/elements')).body.total, 0);
  assert.equal((await call('/reports/1/pages/facade')).body.meta.rows, 0);
  assert.equal((await call('/reports/1/pages/facade/elements')).body.total, 0);

  const tableRequestsBeforeRefresh = storage.tableRequests.length;
  const refreshSync = await call('/sync', {
    method: 'POST',
    body: { source: 'bimcontour', items: [{ modelId: storage.modelId }], options: { force: true } },
  });
  assert.equal(refreshSync.status, 200);
  let refreshedJob;
  for (let i = 0; i < 200; i += 1) {
    refreshedJob = (await call(`/sync/jobs/${refreshSync.body.jobId}`)).body;
    if (['done', 'error'].includes(refreshedJob.state)) break;
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  assert.equal(refreshedJob.state, 'done');
  const [refreshedSet] = refreshedJob.result.sets;
  assert.equal(refreshedSet.modelId, storage.modelId);
  assert.equal(refreshedSet.versionId, storage.versionId);
  assert.notEqual(refreshedSet.setId, setId);
  assert.ok(storage.tableRequests.length > tableRequestsBeforeRefresh);

  const reportSetIds = async () => (await call('/reports/1')).body.sets.map((item) => item.set_id);
  const saveSnapshot = (models) => call('/reports/1/refresh', {
    method: 'POST', body: { source: 'bimcontour', models },
  });
  assert.deepEqual(await reportSetIds(), [setId]);
  assert.equal((await saveSnapshot([{ modelId: storage.modelId, setId: 9999 }])).status, 409);
  assert.deepEqual(await reportSetIds(), [setId]);
  const committedSnapshot = await saveSnapshot([{ modelId: storage.modelId, setId: refreshedSet.setId }]);
  assert.equal(committedSnapshot.status, 200, JSON.stringify(committedSnapshot.body));
  assert.equal(committedSnapshot.body.report.needsRecalc, false);
  assert.deepEqual(await reportSetIds(), [refreshedSet.setId]);
  assert.equal((await saveSnapshot([{ modelId: storage.modelId, setId }])).status, 200);
  assert.deepEqual(await reportSetIds(), [setId]);
  assert.equal((await saveSnapshot([])).status, 200);
  assert.deepEqual(await reportSetIds(), []);

  assert.ok(!/uncaughtException|FAILED TO START/i.test(stderr), stderr.slice(0, 1500));
});
