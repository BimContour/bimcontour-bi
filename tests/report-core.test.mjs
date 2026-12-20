import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('neutral demo report: seed, stored snapshot, calculation, slices and export', async (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bimcontour-bi-core-'));
  process.env.BIMCONTOUR_DATA_DIR = tempDir;
  process.env.TANGL_CFG_PATH = path.join(tempDir, 'no-token.cfg');

  const config = await import('../server/src/config.mjs');
  const db = await import('../server/src/db.mjs');
  const reports = await import('../server/src/reports.mjs');
  const positions = await import('../server/src/positions.mjs');
  const report = await import('../server/src/report.mjs');
  const exporter = await import('../server/src/positions-export.mjs');
  const seeds = await import('../server/src/seeds.mjs');
  const { closeLog } = await import('../server/src/log.mjs');
  const BUILDING_FIELD = config.BUILDING_FIELD;

  t.after(async () => {
    try { db.closeDb(); } catch { /* ignore */ }
    try { await closeLog(); } catch { /* ignore */ }
    delete process.env.BIMCONTOUR_DATA_DIR;
    delete process.env.TANGL_CFG_PATH;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  assert.equal(path.dirname(config.DB_PATH), tempDir);
  db.openDb();
  const first = reports.ensureDefaultReport();
  const reportId = first.reportId;
  assert.ok(reportId > 0);

  const seeded = positions.ensureReportPositionsSeeded(reportId);
  assert.equal(seeded.seeded, true);
  assert.equal(seeded.count, 10);

  const stored = positions.getPositions(reportId);
  assert.equal(stored.filter((item) => item.sheet === 'general').length, 6);
  assert.equal(stored.filter((item) => item.sheet === 'tep').length, 4);
  assert.ok(stored.every((item) => item.code.startsWith('DEMO-') || item.code.startsWith('TEP-DEMO-')));
  assert.ok(stored.every((item) => item.name.includes('демо')));

  const types = seeds.getTypes(reportId);
  assert.equal(types.length, 10);
  assert.equal(types.filter((item) => item.enabled).length, 10);

  const generalTypes = types.filter((item) => item.sheet === 'general');
  assert.equal(generalTypes.length, 6);

  const descriptionField = "Pars.Тип.Pars['Описание по классификатору']";
  const data = {
    slab: {
      Name: 'Демо-плита 1',
      Category: 'Перекрытия',
      [descriptionField]: 'DEMO_Фундаментная плита',
      'Pars.Объем': 12.5,
      'Pars.Площадь': 30,
      'Pars.KS_Описание': 'Учебная плита',
      [BUILDING_FIELD]: 'Корпус A',
      "Pars['KS_Номер этажа']": '1',
    },
    column: {
      Name: 'Демо-колонна 1',
      Category: 'Колонны',
      [descriptionField]: 'DEMO_Монолитная колонна',
      'Pars.Объем': 4.25,
      'Pars.Площадь': 8,
      'Pars.KS_Описание': 'Учебная колонна',
      [BUILDING_FIELD]: 'Корпус A',
      "Pars['KS_Номер этажа']": '2',
    },
    window: {
      Name: 'Демо-окно 1',
      Category: 'Окна',
      [descriptionField]: 'DEMO_Оконный блок',
      'Pars.Объем': 1,
      'Pars.Площадь': 6.5,
      'Pars.KS_Описание': 'Учебное окно',
      [BUILDING_FIELD]: 'Корпус B',
      "Pars['KS_Номер этажа']": '1',
    },
    door: {
      Name: 'Демо-дверь 1',
      Category: 'Двери',
      [descriptionField]: 'DEMO_Дверной блок',
      'Pars.Объем': 0.8,
      'Pars.Площадь': 2.1,
      'Pars.ADSK_Количество': 1,
      'Pars.KS_Описание': 'Учебная дверь',
      [BUILDING_FIELD]: 'Корпус B',
      "Pars['KS_Номер этажа']": '1',
    },
    unmatched: {
      Name: 'Демо-прочий элемент',
      Category: 'Обобщенные модели',
      [descriptionField]: 'DEMO_Неизвестный тип',
      'Pars.Объем': 9,
      'Pars.KS_Описание': 'Учебный неопознанный элемент',
      [BUILDING_FIELD]: 'Корпус A',
      "Pars['KS_Номер этажа']": '3',
    },
  };

  const now = new Date().toISOString();
  const fields = [...new Set([...config.BASE_COLUMNS, descriptionField, BUILDING_FIELD, "Pars['KS_Номер этажа']", 'Pars.Объем', 'Pars.Площадь', 'Pars.ADSK_Количество', 'Pars.KS_Описание'])];
  const connection = db.getDb();
  const setInfo = connection.prepare(`INSERT INTO sync_sets
    (source, model_id, model_name, version_id, version_index, version_date, elements, fields, field_names_json, synced_at)
    VALUES ('tangl', ?, ?, ?, 1, ?, ?, ?, ?, ?)`).run(
    'demo-model',
    'DEMO-01',
    'demo-version',
    now,
    Object.keys(data).length,
    fields.length,
    JSON.stringify(fields),
    now,
  );
  const setId = Number(setInfo.lastInsertRowid);

  const insertElement = connection.prepare(`INSERT INTO elements
    (set_id, guid, element_guid, revit_id, el_num, name, type, category, is_ref, model_version_id, building, floor, data_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 'demo-version', ?, ?, ?)`);
  Object.values(data).forEach((row, index) => {
    insertElement.run(
      setId,
      `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
      null,
      String(1000 + index),
      index,
      row.Name,
      row[descriptionField],
      row.Category,
      row[BUILDING_FIELD],
      row["Pars['KS_Номер этажа']"],
      JSON.stringify(row),
    );
  });
  connection.prepare('INSERT INTO report_sets(report_id, set_id, added_at) VALUES (?, ?, ?)').run(reportId, setId, now);

  const applied = positions.recalculateReport(reportId);
  assert.equal(applied.positions, 10);
  assert.equal(applied.configured, 6);
  assert.equal(applied.matchesTotal, 4);
  assert.equal(applied.matchedElementsTotal, 4);
  assert.equal(applied.overlapElementsTotal, 0);
  assert.equal(applied.gapElementsTotal, 0);

  const general = report.getGeneralReport({ reportId, sheet: 'general' });
  assert.equal(general.kpi.elements, 5);
  assert.equal(general.kpi.typesWithData, 4);
  assert.equal(general.kpi.volume, 16.75);
  assert.equal(general.kpi.area, 6.5);
  assert.deepEqual(general.buildings, ['Корпус A', 'Корпус B']);
  assert.equal(general.meta.positions, 6);
  assert.equal(general.meta.unmatchedElements, 1);

  const leaf = (id) => general.flat.find((row) => row.level === 3 && row.pathId === id);
  assert.equal(leaf('DEMO-01-01-01').bim, 12.5);
  assert.equal(leaf('DEMO-01-01-01').elements, 1);
  assert.equal(leaf('DEMO-01-01-01').fillStatus, 'filled');
  assert.equal(leaf('DEMO-01-01-02').bim, 4.25);
  assert.equal(leaf('DEMO-02-01-01').bim, 6.5);
  assert.equal(leaf('DEMO-02-02-01').bim, 1);
  assert.equal(leaf('DEMO-02-02-01').unit, 'шт');

  const sliceA = report.getGeneralReport({ reportId, sheet: 'general', building: 'Корпус A' });
  assert.equal(sliceA.kpi.elements, 3);
  assert.equal(sliceA.kpi.volume, 16.75);
  assert.equal(sliceA.kpi.area, 0);
  assert.equal(sliceA.scope, 'Корпус A');
  assert.equal(sliceA.dovnosEditable, true);
  assert.equal(sliceA.dovnosScope, 'Корпус A');

  const elements = report.getElementsReport({ reportId, sheet: 'general', pathId: 'DEMO-01-01-01' });
  assert.equal(elements.total, 1);
  assert.equal(elements.items[0].name, 'Демо-плита 1');
  assert.equal(elements.items[0].building, 'Корпус A');

  const tep = report.getGeneralReport({ reportId, sheet: 'tep', includeEmpty: true });
  assert.equal(tep.kpi.elements, 0);
  assert.equal(tep.meta.positions, 4);
  const tepLeaves = tep.flat.filter((row) => row.level === 3);
  assert.equal(tepLeaves.length, 4);
  assert.ok(tepLeaves.some((row) => row.pathId === 'TEP-DEMO-01' && row.label === 'Общая площадь здания (демо)'));

  const exported = exporter.buildReportModelFile(reportId, { reportName: 'Демо-отчёт' });
  assert.equal(exported.payload.format, 'bimcontour-bi/report-model');
  assert.equal(exported.payload.summary.positions, 10);
  assert.ok(exported.body.includes('DEMO-01-01-01'));
  const workbook = exporter.buildReportModelWorkbook(reportId, { reportName: 'Демо-отчёт' });
  assert.ok(Buffer.isBuffer(workbook.buffer));
  assert.equal(workbook.buffer.subarray(0, 2).toString(), 'PK');
});
