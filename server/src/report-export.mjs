import { getGeneralReport } from './report.mjs';
import { getSemanticPage, PAGES } from './semantic-pages.mjs';
import { buildXlsxWorkbook, safeFileName } from './xlsx.mjs';

function matrixSheet(sheetName, data) {
  return {
    sheetName,
    columnWidths: [12, 52, 18, 12, 16, 16, 16, 16, 20],
    rows: [
      ['Уровень', 'Статья', 'Код', 'Ед. изм.', 'BIM', 'Довнос', 'Итого', 'Элементов', 'Частично заполнено'],
      ...data.flat.map((row) => [row.level, row.path.join(' / '), row.pathId, row.unit,
        row.bimBase, row.dovnos, row.bim, row.elements, row.partialElements]),
    ],
  };
}

function detailSheet(sheetName, data) {
  const tree = ['monolith', 'facade', 'doors'].includes(data.page);
  const rows = [tree
    ? ['Уровень', 'Статья', ...data.columns.map((column) => column.label)]
    : data.columns.map((column) => column.label)];
  function append(items, ancestors) {
    for (const row of items) {
      const path = tree ? [...ancestors, row.label] : [];
      const values = data.columns.map(({ key, kind }) => {
        const value = row.values?.[key] ?? row[key] ?? null;
        return kind === 'percent' && typeof value === 'number' ? Number((value * 100).toFixed(4)) : value;
      });
      rows.push(tree ? [row.level, path.join(' / '), ...values] : values);
      if (row.children?.length) append(row.children, path);
    }
  }
  append(data.rows, []);
  return {
    sheetName, rows,
    columnWidths: tree ? [12, 56, ...data.columns.map(() => 20)] : data.columns.map(() => 22),
  };
}

export async function buildReportDataWorkbook({ report, sets, source, externalDovnos, externalDovnosError }) {
  const setIds = sets.map((set) => set.set_id);
  const sheets = [];
  const warnings = [];
  if (externalDovnosError) warnings.push(['Довносы', externalDovnosError]);
  for (const sheet of report.settings.sheets) {
    const options = { reportId: report.id, setIds, source };
    if (Object.hasOwn(PAGES, sheet.id)) {
      const data = await getSemanticPage({ ...options, page: sheet.id });
      sheets.push(detailSheet(sheet.name, data));
      for (const warning of data.warnings || []) warnings.push([sheet.name, warning]);
    } else {
      const data = getGeneralReport({ ...options, sheet: sheet.id, includeEmpty: true, externalDovnos });
      sheets.push(matrixSheet(sheet.name, data));
    }
  }
  sheets.push({
    sheetName: 'Подключённые модели',
    columnWidths: [40, 18, 46, 14, 26, 16],
    rows: [
      ['Отчёт', 'Источник', 'Модель', 'Версия', 'Дата версии', 'Элементов'],
      ...(sets.length ? sets.map((set) => [report.name, source, set.model_name, set.version_index,
        set.version_date, set.elements]) : [[report.name, source]]),
    ],
  });
  if (warnings.length) {
    sheets.push({ sheetName: 'Предупреждения', rows: [['Лист', 'Сообщение'], ...warnings], columnWidths: [32, 90] });
  }
  return {
    buffer: buildXlsxWorkbook(sheets),
    fileName: `${safeFileName(report.name, 'Отчёт').slice(0, 100)}.xlsx`,
  };
}
