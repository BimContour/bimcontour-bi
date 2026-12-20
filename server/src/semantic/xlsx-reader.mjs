// Минимальный читатель .xlsx (ZIP + SpreadsheetML) без внешних зависимостей.
//
// Нужен листу «Сопоставление помещений»: экспликация продукта ведётся в Excel,
// а сервер должен читать её напрямую (как Revit CSV) и подхватывать изменения
// без перезапуска. Поддерживаются общие строки (sharedStrings), inline-строки,
// числа, булевы значения, формулы с закэшированным значением, пропущенные
// строки/ячейки; стили и даты не разбираются — они не нужны для экспликации.
import fs from 'node:fs';
import zlib from 'node:zlib';

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;

function findEocd(buffer) {
  const minOffset = Math.max(0, buffer.length - 22 - 0xffff);
  for (let offset = buffer.length - 22; offset >= minOffset; offset -= 1) {
    if (buffer.readUInt32LE(offset) === EOCD_SIGNATURE) return offset;
  }
  return -1;
}

/** Прочитать все записи ZIP в Map(имя → Buffer). Ошибки битого файла пробрасываются. */
function readZipEntries(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 22) {
    throw new Error('файл не является ZIP-архивом');
  }
  const eocd = findEocd(buffer);
  if (eocd < 0) throw new Error('не найден конец ZIP-архива');
  const total = buffer.readUInt16LE(eocd + 10);
  const centralOffset = buffer.readUInt32LE(eocd + 16);
  if (centralOffset >= buffer.length) throw new Error('повреждён ZIP-архив');

  const entries = new Map();
  let offset = centralOffset;
  for (let index = 0; index < total; index += 1) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== CENTRAL_SIGNATURE) {
      throw new Error('повреждён центральный каталог ZIP');
    }
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.subarray(offset + 46, offset + 46 + nameLength).toString('utf8');
    offset += 46 + nameLength + extraLength + commentLength;

    if (name.endsWith('/')) continue;
    if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== LOCAL_SIGNATURE) {
      throw new Error(`повреждён локальный заголовок ZIP: ${name}`);
    }
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    if (dataStart + compressedSize > buffer.length) {
      throw new Error(`повреждены данные ZIP: ${name}`);
    }
    const raw = buffer.subarray(dataStart, dataStart + compressedSize);
    if (method === 0) entries.set(name, Buffer.from(raw));
    else if (method === 8) entries.set(name, zlib.inflateRawSync(raw));
    else throw new Error(`неподдерживаемый метод сжатия ZIP (${method}): ${name}`);
  }
  return entries;
}

export function decodeXmlEntities(value) {
  return String(value ?? '').replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (match, entity) => {
    if (entity === 'amp') return '&';
    if (entity === 'lt') return '<';
    if (entity === 'gt') return '>';
    if (entity === 'quot') return '"';
    if (entity === 'apos') return "'";
    if (entity.startsWith('#x')) {
      const code = Number.parseInt(entity.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    if (entity.startsWith('#')) {
      const code = Number.parseInt(entity.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    return match;
  });
}

function parseAttributes(raw) {
  const attrs = {};
  const re = /([A-Za-z_][\w.-]*(?::[A-Za-z_][\w.-]*)?)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match;
  while ((match = re.exec(String(raw ?? ''))) !== null) {
    attrs[match[1]] = decodeXmlEntities(match[2] ?? match[3] ?? '');
  }
  return attrs;
}

function columnIndexFromRef(ref) {
  const match = /^([A-Za-z]+)/.exec(String(ref ?? ''));
  if (!match) return -1;
  let index = 0;
  for (const char of match[1].toUpperCase()) {
    index = index * 26 + (char.charCodeAt(0) - 64);
  }
  return index - 1;
}

function parseSharedStrings(xml) {
  if (!xml) return [];
  const strings = [];
  const itemRe = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  let match;
  while ((match = itemRe.exec(xml)) !== null) {
    const content = match[1].replace(/<rPh\b[\s\S]*?<\/rPh>/g, '');
    const texts = [];
    const textRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
    let textMatch;
    while ((textMatch = textRe.exec(content)) !== null) {
      texts.push(decodeXmlEntities(textMatch[1]));
    }
    strings.push(texts.join(''));
  }
  return strings;
}

function resolveTarget(baseDir, target) {
  const raw = String(target ?? '').trim();
  if (!raw) return '';
  if (raw.startsWith('/')) return raw.slice(1);
  const parts = `${baseDir}/${raw}`.split('/');
  const safe = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') safe.pop();
    else safe.push(part);
  }
  return safe.join('/');
}

function parseWorkbookSheets(entries) {
  const workbookXml = entries.get('xl/workbook.xml')?.toString('utf8') || '';
  const relsXml = entries.get('xl/_rels/workbook.xml.rels')?.toString('utf8') || '';
  const relTargets = new Map();
  const relRe = /<Relationship\b([^>]*?)\/?>/g;
  let relMatch;
  while ((relMatch = relRe.exec(relsXml)) !== null) {
    const attrs = parseAttributes(relMatch[1]);
    if (attrs.Id && attrs.Target) {
      relTargets.set(attrs.Id, resolveTarget('xl', attrs.Target));
    }
  }
  const sheets = [];
  const sheetRe = /<sheet\b([^>]*?)\/?>/g;
  let sheetMatch;
  while ((sheetMatch = sheetRe.exec(workbookXml)) !== null) {
    const attrs = parseAttributes(sheetMatch[1]);
    const relId = attrs['r:id'] || attrs.id || '';
    const path = relTargets.get(relId) || '';
    if (attrs.name && path) sheets.push({ name: attrs.name, path });
  }
  return sheets;
}

function parseCellValue(cellAttrs, cellInner, sharedStrings) {
  const type = cellAttrs.t || '';
  if (type === 'inlineStr') {
    const texts = [];
    const textRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
    let match;
    while ((match = textRe.exec(cellInner)) !== null) texts.push(decodeXmlEntities(match[1]));
    return texts.join('');
  }
  const valueMatch = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(cellInner);
  const rawValue = valueMatch ? decodeXmlEntities(valueMatch[1]) : '';
  if (type === 's') {
    const index = Number.parseInt(rawValue, 10);
    return Number.isInteger(index) ? (sharedStrings[index] ?? null) : null;
  }
  if (type === 'str') return rawValue;
  if (type === 'b') return rawValue === '1';
  if (type === 'e') return null;
  if (rawValue.trim() === '') return null;
  const num = Number(rawValue);
  return Number.isFinite(num) ? num : rawValue;
}

function parseWorksheetRows(xml, sharedStrings) {
  const sheetDataMatch = /<sheetData\b[^>]*>([\s\S]*?)<\/sheetData>/.exec(xml);
  const body = sheetDataMatch ? sheetDataMatch[1] : '';
  const rowsByNumber = new Map();
  let maxRow = 0;
  const rowRe = /<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g;
  let rowMatch;
  while ((rowMatch = rowRe.exec(body)) !== null) {
    const rowAttrs = parseAttributes(rowMatch[1]);
    const rowNumber = Number.parseInt(rowAttrs.r, 10);
    const rowIndex = Number.isInteger(rowNumber) && rowNumber > 0 ? rowNumber - 1 : rowsByNumber.size;
    if (rowIndex > maxRow) maxRow = rowIndex;
    const inner = rowMatch[2] || '';
    const cells = [];
    let nextColumn = 0;
    const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    let cellMatch;
    while ((cellMatch = cellRe.exec(inner)) !== null) {
      const cellAttrs = parseAttributes(cellMatch[1]);
      const refColumn = cellAttrs.r ? columnIndexFromRef(cellAttrs.r) : -1;
      const columnIndex = refColumn >= 0 ? refColumn : nextColumn;
      nextColumn = columnIndex + 1;
      const value = parseCellValue(cellAttrs, cellMatch[2] || '', sharedStrings);
      if (value !== null && value !== undefined) cells[columnIndex] = value;
    }
    rowsByNumber.set(rowIndex, cells);
  }
  const rows = [];
  for (let index = 0; index <= maxRow; index += 1) {
    rows.push(rowsByNumber.get(index) || []);
  }
  return rows;
}

/**
 * Прочитать лист .xlsx в массив строк (массивы значений по индексу столбца).
 * Лист выбирается по имени из `preferredSheets` (без учёта регистра), иначе первый.
 * Пустые ячейки → undefined/отсутствуют; пустые строки сохраняются как [].
 */
export function readXlsxSheet(filePath, { preferredSheets = [] } = {}) {
  const buffer = fs.readFileSync(filePath);
  const entries = readZipEntries(buffer);
  const sheets = parseWorkbookSheets(entries);
  if (!sheets.length) throw new Error('в книге Excel нет листов');
  const preferred = (Array.isArray(preferredSheets) ? preferredSheets : [])
    .map((name) => String(name ?? '').trim().toLowerCase())
    .filter(Boolean);
  let sheet = null;
  for (const wanted of preferred) {
    sheet = sheets.find((item) => item.name.trim().toLowerCase() === wanted) || null;
    if (sheet) break;
  }
  if (!sheet) sheet = sheets[0];
  const sheetXml = entries.get(sheet.path)?.toString('utf8');
  if (!sheetXml) throw new Error(`не найден файл листа Excel: ${sheet.path}`);
  const sharedStrings = parseSharedStrings(entries.get('xl/sharedStrings.xml')?.toString('utf8') || '');
  const rows = parseWorksheetRows(sheetXml, sharedStrings);
  return { sheetName: sheet.name, sheetNames: sheets.map((item) => item.name), rows };
}

/** Список имён листов книги (для диагностики/тестов). */
export function readXlsxSheetNames(filePath) {
  const buffer = fs.readFileSync(filePath);
  const entries = readZipEntries(buffer);
  return parseWorkbookSheets(entries).map((item) => item.name);
}
