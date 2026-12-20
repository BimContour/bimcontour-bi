// Экспликация продукта для листа «Сопоставление помещений».
//
// Порт Power Query `ЭкспликацияПродукт` из исходного отчёта:
//   - лист «Экспликация» (если его нет — первый лист книги);
//   - пропуск пустых строк сверху, первая непустая строка — заголовки;
//   - сопоставление столбцов по алиасам (как RenameByAlias в TMDL);
//   - «кровля» в «Этаж» → номер этажа из номера помещения («20.1» → 20);
//   - числа «Площадь», «Этаж» читаются с запятой или точкой.
//
// Файл читается при каждом изменении (сигнатура путь+mtime+size), ошибки не
// бросаются: `available: false` + понятное предупреждение.
import fs from 'node:fs';
import { PRODUCT_EXPLICATION_PATH } from '../config.mjs';
import { readXlsxSheet } from './xlsx-reader.mjs';
import { createLogger } from '../log.mjs';

const log = createLogger('product-explication');

const REQUIRED_SHEET = 'Экспликация';

const COLUMN_ALIASES = {
  building: ['Корпус', 'Номер корпуса', 'Корпуса', 'Building'],
  floor: ['Этаж', 'Номер этажа', 'Уровень', 'Level'],
  number: ['Номер Помещения', 'Номер помещения', '№ помещения', '№ Помещения', 'Номер', 'Number', 'Помещение'],
  name: ['Наименование', 'Наименование помещения', 'Имя помещения', 'Name'],
  area: ['Площадь', 'Площадь, м2', 'Площадь м2', 'Area', 'Площадь от 2026-11-03', 'Площадь округл до десятых'],
  purpose: ['Назначение продукт', 'Назначение', 'Назначение помещения', 'Department', 'Назначение (экспликация)'],
  purposeFact: ['Назначение факт', 'Назначение (факт)', 'Назначение ОРП'],
  sale: ['Продаваемая'],
  infrastructure: ['Продажа/Инфраструктура', 'Инфраструктура'],
  lot: ['Лот'],
  lotVariation: ['Вариация лота', 'Вариация лотов'],
  comments: ['Комментарии'],
};

const TRIM_KEYS = ['building', 'number', 'name', 'purpose', 'purposeFact', 'sale', 'infrastructure', 'lot', 'lotVariation', 'comments'];

/** Подпись файла для кэша/версии данных отчёта (меняется при изменении файла). */
export function productExplicationSignature({ path = PRODUCT_EXPLICATION_PATH } = {}) {
  if (!String(path ?? '').trim()) return 'empty|';
  try {
    const stat = fs.statSync(path);
    if (!stat.isFile()) return `error|${path}|not_file`;
    return `ok|${path}|${Math.round(stat.mtimeMs)}:${stat.size}`;
  } catch (error) {
    return `error|${path}|${error?.code || error?.message || 'unknown'}`;
  }
}

function trimText(value) {
  if (value === null || value === undefined) return '';
  return String(value).trim();
}

function textOrNull(value) {
  if (value === null || value === undefined) return null;
  return String(value).trim();
}

function numberOrNull(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const text = String(value).replace(/\u00a0/g, ' ').trim();
  if (!text) return null;
  const normalized = text.replace(/\s+/g, '').replace(',', '.');
  if (!/^[-+]?(?:\d+\.?\d*|\.\d+)$/.test(normalized)) return null;
  const num = Number(normalized);
  return Number.isFinite(num) ? num : null;
}

function isEmptyRow(row) {
  if (!Array.isArray(row)) return true;
  for (const value of row) {
    if (value === null || value === undefined) continue;
    if (typeof value === 'string' && value.trim() === '') continue;
    return false;
  }
  return true;
}

/**
 * Сопоставить заголовки столбцов с целевыми полями по алиасам.
 * Как RenameByAlias: если точного имени нет, берём первый столбец таблицы,
 * имя которого совпадает с любым алиасом (без учёта регистра).
 */
function resolveColumns(header) {
  const names = (Array.isArray(header) ? header : []).map((value) => trimText(value));
  const columns = {};
  for (const [key, aliases] of Object.entries(COLUMN_ALIASES)) {
    const targetAliases = aliases.map((alias) => alias.toLowerCase());
    let index = names.findIndex((name) => targetAliases.includes(name.toLowerCase()));
    if (index < 0) index = -1;
    columns[key] = index;
  }
  return { names, columns };
}

/**
 * Нормализовать строки листа экспликации (порт `ЭкспликацияПродукт`).
 * Возвращает строки со всеми полями Power Query; фильтрация пустых
 * этажей/номеров и ключей остаётся расчёту сверки.
 */
function normalizeRows(rawRows) {
  let start = 0;
  while (start < rawRows.length && isEmptyRow(rawRows[start])) start += 1;
  if (start >= rawRows.length) {
    return { rows: [], columns: resolveColumns([]), headerRow: null };
  }
  const header = rawRows[start];
  const { names, columns } = resolveColumns(header);
  const rows = [];
  for (let index = start + 1; index < rawRows.length; index += 1) {
    const raw = rawRows[index];
    if (isEmptyRow(raw)) continue;
    const get = (key) => {
      const columnIndex = columns[key];
      if (columnIndex === undefined || columnIndex < 0) return null;
      const value = raw[columnIndex];
      return value === undefined ? null : value;
    };
    const number = textOrNull(get('number'));
    let floorRaw = get('floor');
    if (floorRaw !== null && floorRaw !== undefined) {
      const floorText = String(floorRaw).trim();
      if (floorText.toLowerCase().includes('кровл')) {
        // «кровля»: в старом формате номер вида «20.1» задаёт этаж, в новом
        // (числовые номера 2401/1901) кровля в BIM — KSlvlnum 99.
        floorRaw = number && number.includes('.') ? number.split('.')[0] : 99;
      }
    }
    const row = {
      building: textOrNull(get('building')),
      floor: numberOrNull(floorRaw),
      number,
      name: textOrNull(get('name')),
      area: numberOrNull(get('area')),
      purpose: textOrNull(get('purpose')),
      purposeFact: textOrNull(get('purposeFact')),
      sale: textOrNull(get('sale')),
      infrastructure: textOrNull(get('infrastructure')),
      lot: textOrNull(get('lot')),
      lotVariation: textOrNull(get('lotVariation')),
      comments: textOrNull(get('comments')),
    };
    for (const key of TRIM_KEYS) {
      if (typeof row[key] === 'string' && row[key] === '') row[key] = null;
    }
    rows.push(row);
  }
  return { rows, columns, headerRow: names };
}

let cache = { signature: null, data: null };

/** Загрузить (или вернуть кэш) экспликацию продукта. Никогда не бросает. */
export function getProductExplication({ path = PRODUCT_EXPLICATION_PATH } = {}) {
  const signature = productExplicationSignature({ path });
  if (cache.signature === signature && cache.data) return cache.data;

  const warnings = [];
  let data;
  if (signature === 'empty|') {
    warnings.push('Экспликация продукта недоступна: файл не загружен для отчёта (Настройки → Источники данных)');
    data = { available: false, path: null, warnings, rows: [], sheetName: null, columns: null };
  } else if (signature.startsWith('error|')) {
    let reason = `файл не найден: ${path}`;
    if (!signature.endsWith('|ENOENT')) {
      const code = signature.split('|').slice(2).join('|');
      reason = `не удалось прочитать файл ${path}: ${code}`;
    }
    warnings.push(`Экспликация продукта недоступна: ${reason}`);
    data = { available: false, path, warnings, rows: [], sheetName: null, columns: null };
  } else {
    try {
      const { sheetName, rows: rawRows } = readXlsxSheet(path, { preferredSheets: [REQUIRED_SHEET] });
      const { rows, columns, headerRow } = normalizeRows(rawRows);
      data = { available: true, path, warnings, rows, sheetName, columns, headerRow };
    } catch (error) {
      warnings.push(`Экспликация продукта недоступна: ${error?.message || error}`);
      data = { available: false, path, warnings, rows: [], sheetName: null, columns: null };
    }
  }
  if (!data.available) log.warn('экспликация продукта не загружена', { path, warnings: data.warnings });
  cache = { signature, data };
  return data;
}

/** For tests/dev: сбросить кэш экспликации. */
export function resetProductExplicationCache() {
  cache = { signature: null, data: null };
}
