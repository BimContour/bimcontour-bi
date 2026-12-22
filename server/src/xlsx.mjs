// Минимальный писатель .xlsx без внешних зависимостей.
//
// Плагины Revit («Спецификации по кодам», «Валидатор параметров») читают таблицу
// через DocumentFormat.OpenXml: первый лист, первая строка с «Код по классификатору» —
// заголовки, дальше строки. Поэтому нужен настоящий xlsx (ZIP + SpreadsheetML), а не CSV.
// Пакет собирается без сжатия (ZIP method 0): файл небольшой, зато нет зависимостей
// и zlib-настроек, а Excel/LibreOffice/OpenXml читают stored-записи так же, как deflate.
//
// Ячейки: строка → inline string, число → number, boolean → t="b" (TRUE/FALSE),
// null/undefined → пустая ячейка. Заголовок — полужирным (styles.xml, s="1").

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function dosDateTime(date = new Date()) {
  const time = (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
  const day = ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  return { time: time & 0xffff, date: day & 0xffff };
}

/** ZIP без сжатия: локальные заголовки + центральный каталог + EOCD. */
function zipStored(files) {
  const { time, date } = dosDateTime();
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const file of files) {
    const name = Buffer.from(file.name, 'utf8');
    const data = Buffer.isBuffer(file.data) ? file.data : Buffer.from(file.data, 'utf8');
    const crc = crc32(data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(date, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);

    localParts.push(local, name, data);
    centralParts.push(central, name);
    offset += local.length + name.length + data.length;
  }

  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

function escapeXml(value) {
  return String(value ?? '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** A → 1, Z → 26, AA → 27… */
function columnName(index) {
  let n = index + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function sheetNameSafe(name) {
  const cleaned = String(name || 'Общая').replace(/[\[\]:*?/\\]/g, ' ').trim().slice(0, 31);
  return cleaned || 'Общая';
}

function cellXml(value, ref, styleId = 0) {
  if (value === null || value === undefined) return '';
  const style = styleId ? ` s="${styleId}"` : '';
  if (typeof value === 'boolean') {
    return `<c r="${ref}" t="b"${style}><v>${value ? 1 : 0}</v></c>`;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return `<c r="${ref}"${style}><v>${value}</v></c>`;
  }
  const text = escapeXml(value);
  if (!text) return '';
  return `<c r="${ref}" t="inlineStr"${style}><is><t xml:space="preserve">${text}</t></is></c>`;
}

function headerRowXml(row, columns) {
  const cells = columns
    .map((_, index) => cellXml(row[index], `${columnName(index)}1`, 1))
    .filter(Boolean);
  return `<row r="1" ht="16" customHeight="1">${cells.join('')}</row>`;
}

function dataRowXml(row, rowNumber, columns) {
  const cells = columns
    .map((_, index) => cellXml(row[index], `${columnName(index)}${rowNumber}`))
    .filter(Boolean);
  if (!cells.length) return '';
  return `<row r="${rowNumber}">${cells.join('')}</row>`;
}

function colsXml(widths) {
  if (!Array.isArray(widths) || !widths.length) return '';
  const cols = widths.map((width, index) => {
    const w = Number(width);
    if (!Number.isFinite(w) || w <= 0) return '';
    return `<col min="${index + 1}" max="${index + 1}" width="${w}" customWidth="1"/>`;
  });
  const body = cols.filter(Boolean).join('');
  return body ? `<cols>${body}</cols>` : '';
}

const contentTypes = (sheets) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
${sheets.map((sheet) => `<Override PartName="/xl/worksheets/sheet${sheet.id}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('\n')}
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`;

const ROOT_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

const workbookRelationships = (sheets) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
${sheets.map((sheet) => `<Relationship Id="rId${sheet.id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${sheet.id}.xml"/>`).join('\n')}
<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<fonts count="2">
<font><sz val="11"/><color theme="1"/><name val="Calibri"/><family val="2"/></font>
<font><b/><sz val="11"/><color theme="1"/><name val="Calibri"/><family val="2"/></font>
</fonts>
<fills count="2">
<fill><patternFill patternType="none"/></fill>
<fill><patternFill patternType="gray125"/></fill>
</fills>
<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="2">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

/**
 * Собрать .xlsx: первый лист, строка 1 — заголовки (полужирным), ниже — данные.
 *
 * @param {object} options
 * @param {string} [options.sheetName]
 * @param {Array<Array<string|number|boolean|null>>} options.rows первая строка — заголовки
 * @param {number[]} [options.columnWidths] ширины колонок в символах
 * @returns {Buffer}
 */
export function buildXlsx({ sheetName = 'Общая', rows = [], columnWidths = [] } = {}) {
  return buildXlsxWorkbook([{ sheetName, rows, columnWidths }]);
}

function worksheetXml({ rows = [], columnWidths = [], id }) {
  const safeRows = Array.isArray(rows) ? rows.filter(Array.isArray) : [];
  const columns = safeRows.reduce((max, row) => Math.max(max, row.length), 0) || 1;
  const lastColumn = columnName(columns - 1);
  const lastRow = Math.max(safeRows.length, 1);
  const columnIndexes = Array.from({ length: columns });
  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
    `<dimension ref="A1:${lastColumn}${lastRow}"/>`,
    `<sheetViews><sheetView tabSelected="${id === 1 ? 1 : 0}" workbookViewId="0">`,
    '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>',
    '<selection pane="bottomLeft" activeCell="A2" sqref="A2"/>',
    '</sheetView></sheetViews>',
    '<sheetFormatPr defaultRowHeight="15"/>',
    colsXml(columnWidths),
    '<sheetData>',
    safeRows.length ? headerRowXml(safeRows[0], columnIndexes) : '',
    ...safeRows.slice(1).map((row, index) => dataRowXml(row, index + 2, columnIndexes)),
    '</sheetData>',
    safeRows.length ? `<autoFilter ref="A1:${lastColumn}${lastRow}"/>` : '',
    '</worksheet>',
  ].join('');
}

export function buildXlsxWorkbook(sheets) {
  const usedNames = new Set();
  const entries = sheets.map((sheet, index) => {
    const base = sheetNameSafe(sheet.sheetName);
    let name = base;
    for (let number = 2; usedNames.has(name.toLowerCase()); number++) {
      const suffix = ` (${number})`;
      name = base.slice(0, 31 - suffix.length) + suffix;
    }
    usedNames.add(name.toLowerCase());
    return { ...sheet, id: index + 1, name };
  });
  const workbook = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"',
    ' xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">',
    '<sheets>',
    ...entries.map((sheet) => `<sheet name="${escapeXml(sheet.name)}" sheetId="${sheet.id}" r:id="rId${sheet.id}"/>`),
    '</sheets>',
    '</workbook>',
  ].join('');

  return zipStored([
    { name: '[Content_Types].xml', data: contentTypes(entries) },
    { name: '_rels/.rels', data: ROOT_RELS },
    { name: 'xl/workbook.xml', data: workbook },
    { name: 'xl/_rels/workbook.xml.rels', data: workbookRelationships(entries) },
    { name: 'xl/styles.xml', data: STYLES },
    ...entries.map((sheet) => ({ name: `xl/worksheets/sheet${sheet.id}.xml`, data: worksheetXml(sheet) })),
  ]);
}

/** Имя файла, безопасное для Windows/macOS/Linux. */
export function safeFileName(name, fallback = 'Таблица параметров.xlsx') {
  const cleaned = String(name || '')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^\.+|\.+$/g, '')
    .trim()
    .slice(0, 120);
  return cleaned || fallback;
}
