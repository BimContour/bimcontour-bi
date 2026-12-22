// Revit rooms/doors CSV loader for the detail pages.
//
// Mirrors the Power Query source of `Revit_Rooms_And_Doors_Data` (TMDL):
//   - read all *.csv in config.REVIT_ROOMS_DIR (';' delimiter, UTF-8, BOM allowed);
//   - normalize ElementID: last segment after '|', trim, lower;
//   - dedupe: files sorted by name descending, then Table.Distinct(ElementID);
//   - TanglGuid = baseGuid[0..28] + hex8(XOR(baseGuid[-8:], elementId[-8:]));
//   - numeric columns Area, KSlvlnum, Door Height, Door Width (comma → dot, empty → null).
//
// The whole dataset is cached by folder mtime/size signature: repeated page/plan requests
// do not reread ~4 MB of CSV. Missing folder/files never throw: `available: false` plus a
// human-readable warning is returned instead.
import fs from 'node:fs';
import path from 'node:path';
import { REVIT_ROOMS_DIR } from '../config.mjs';

const EMPTY_MAPS = () => ({
  available: false,
  dir: null,
  warnings: [],
  files: [],
  rows: [],
  rooms: [],
  doorRows: [],
  doorsByGuid: new Map(),
  plan: new Map(),
  floorsDoors: new Map(),
  floorsRooms: new Map(),
  counts: { total: 0, rows: 0, byCategory: {}, duplicatesRemoved: 0 },
});

let cache = { signature: null, data: null };

function text(value) {
  if (value === null || value === undefined) return '';
  return String(value).trim();
}

/** Число из CSV: запятая → точка, пробелы/NBSP убираются, пусто → null. */
export function parseCsvNumber(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const s = String(value).replace(/\u00a0/g, ' ').trim();
  if (s === '') return null;
  const normalized = s.replace(/\s+/g, '').replace(',', '.');
  if (!/^[-+]?(?:\d+\.?\d*|\.\d+)$/.test(normalized)) return null;
  const num = Number(normalized);
  return Number.isFinite(num) ? num : null;
}

/** Каноническая подпись этажа: число → без лишних нулей (`-2.0` → `-2`, `1.5` → `1.5`). */
export function floorText(value) {
  if (value === null || value === undefined) return null;
  const s = String(value).trim();
  if (s === '') return null;
  if (/^-?\d+(?:[.,]\d+)?$/.test(s)) {
    const num = Number(s.replace(',', '.'));
    if (Number.isFinite(num)) {
      if (Number.isInteger(num)) return String(num);
      return String(Number(num.toFixed(6)));
    }
  }
  return s;
}

/** ElementID нормализация как в TMDL: последний сегмент после '|', trim, lower. */
export function normalizeElementId(value) {
  if (value === null || value === undefined) return '';
  const parts = String(value).trim().split('|');
  return String(parts[parts.length - 1] ?? '').trim().toLowerCase();
}

/** TanglGuid по алгоритму TMDL (XOR последних 8 hex GUID-части и ElementId). */
export function computeTanglGuid(elementId) {
  const eid = String(elementId ?? '').trim().toLowerCase();
  if (eid.length < 44) return null;
  const base = eid.slice(0, 36);
  const guidLast = base.slice(-8);
  const elemHex = eid.slice(-8);
  if (!/^[0-9a-f]{8}$/.test(guidLast) || !/^[0-9a-f]{8}$/.test(elemHex)) return null;
  const x = (parseInt(guidLast, 16) ^ parseInt(elemHex, 16)) >>> 0;
  return base.slice(0, 28) + x.toString(16).padStart(8, '0');
}

function splitCsvLine(line) {
  return line.split(';');
}

function parseCsvText(rawText, fileName) {
  const textValue = rawText.replace(/^\uFEFF/, '');
  const lines = textValue.split(/\r?\n/);
  let header = null;
  const out = [];
  for (const line of lines) {
    if (line === '' || (header && line.trim() === '')) continue;
    const cells = splitCsvLine(line);
    if (!header) {
      header = cells.map((cell) => cell.trim());
      continue;
    }
    const raw = {};
    for (let i = 0; i < header.length; i += 1) raw[header[i]] = cells[i] ?? '';
    const elementId = normalizeElementId(raw.ElementID);
    const kslvlnum = parseCsvNumber(raw.KSlvlnum);
    out.push({
      sourceFile: fileName,
      elementId,
      tanglGuid: computeTanglGuid(elementId),
      building: text(raw.Building),
      level: text(raw.Level),
      kslvlnum,
      floor: floorText(kslvlnum),
      number: text(raw.Number),
      name: text(raw.Name),
      department: text(raw.Department),
      area: parseCsvNumber(raw.Area),
      path: raw.Path_D === null || raw.Path_D === undefined ? '' : String(raw.Path_D),
      viewBoxW: parseCsvNumber(raw.ViewBoxW),
      viewBoxH: parseCsvNumber(raw.ViewBoxH),
      doorType: text(raw['door type']),
      doorHeight: parseCsvNumber(raw['Door Height']),
      doorWidth: parseCsvNumber(raw['Door Width']),
      wallHeight: parseCsvNumber(raw['Wall Height']),
      wallWidth: parseCsvNumber(raw['Wall Width']),
      wallVolume: parseCsvNumber(raw['Wall Volume']),
      wallArea: parseCsvNumber(raw['Wall Area']),
      category: text(raw.Category),
      ksNumber: text(raw.KS_Number),
      classifier: text(raw['Описание по классификатору']),
    });
  }
  return out;
}

function buildDataset(dir, files, rawByFile, warnings) {
  // Power Query: Table.Sort(ИсточникФайл, Descending) → Table.Distinct(ElementID).
  const sortedFiles = [...files].sort((a, b) => (a < b ? 1 : a > b ? -1 : 0));
  const seen = new Set();
  const rows = [];
  let rawTotal = 0;
  let duplicatesRemoved = 0;
  for (const fileName of sortedFiles) {
    const list = rawByFile.get(fileName) || [];
    rawTotal += list.length;
    for (const row of list) {
      if (row.elementId) {
        if (seen.has(row.elementId)) {
          duplicatesRemoved += 1;
          continue;
        }
        seen.add(row.elementId);
      }
      rows.push(row);
    }
  }

  const byCategory = {};
  for (const row of rows) byCategory[row.category] = (byCategory[row.category] || 0) + 1;
  return {
    ...indexPlanRows(rows, warnings),
    dir,
    files: sortedFiles,
    counts: { total: rawTotal, rows: rows.length, byCategory, duplicatesRemoved },
  };
}

export function indexPlanRows(rows, warnings) {
  const doorsByGuid = new Map();
  const doorRows = [];
  const rooms = [];
  const plan = new Map();
  const floorsDoors = new Map(); // building → Map(floor → { doors })
  const floorsRooms = new Map(); // building → Map(floor → { rooms, area })
  const bump = (map, building, floor, field, amount) => {
    let byFloor = map.get(building);
    if (!byFloor) { byFloor = new Map(); map.set(building, byFloor); }
    let entry = byFloor.get(floor);
    if (!entry) { entry = { doors: 0, rooms: 0, area: 0 }; byFloor.set(floor, entry); }
    entry[field] += amount;
  };

  for (const row of rows) {
    const building = row.building || '—';
    const floor = row.floor === null ? '—' : row.floor;
    if (row.category === 'Дверь') {
      doorRows.push(row);
      if (row.tanglGuid && !doorsByGuid.has(row.tanglGuid)) doorsByGuid.set(row.tanglGuid, row);
      bump(floorsDoors, building, floor, 'doors', 1);
    } else if (row.category === 'Помещение') {
      rooms.push(row);
      bump(floorsRooms, building, floor, 'rooms', 1);
      bump(floorsRooms, building, floor, 'area', row.area ?? 0);
    }

    const planKey = `${building}\u0001${floor}`;
    let entry = plan.get(planKey);
    if (!entry) {
      entry = { building, floor, items: [], width: null, height: null };
      plan.set(planKey, entry);
    }
    entry.items.push(row);
    // ViewBoxW/H в выгрузке одинаковы для корпуса/этажа; берём первое непустое значение,
    // максимум — на случай разнородных строк.
    if (row.viewBoxW !== null && (entry.width === null || row.viewBoxW > entry.width)) entry.width = row.viewBoxW;
    if (row.viewBoxH !== null && (entry.height === null || row.viewBoxH > entry.height)) entry.height = row.viewBoxH;
  }

  // Детерминированный порядок строк плана: помещения, двери, окна, колонны, стены —
  // стены поверх остальных (как в отчёте SVG-визуале: комнаты/двери рисуются первыми).
  const CATEGORY_ORDER = { Помещение: 0, Дверь: 1, Окно: 2, Колонна: 3, Стена: 4 };
  for (const entry of plan.values()) {
    entry.items.sort((a, b) => {
      const ca = CATEGORY_ORDER[a.category] ?? 9;
      const cb = CATEGORY_ORDER[b.category] ?? 9;
      if (ca !== cb) return ca - cb;
      return (a.elementId < b.elementId ? -1 : a.elementId > b.elementId ? 1 : 0);
    });
  }

  return {
    available: true,
    warnings,
    rows,
    rooms,
    doorRows,
    doorsByGuid,
    plan,
    floorsDoors,
    floorsRooms,
  };
}

function listCsvFiles(dir) {
  // NB: on Windows network/mapped drives Dirent.isFile()/isDirectory() may both be false,
  // so never rely on Dirent — stat every name explicitly.
  const names = fs.readdirSync(dir);
  const files = [];
  for (const name of names) {
    if (!name.toLowerCase().endsWith('.csv')) continue;
    if (name.startsWith('~$') || name.startsWith('.')) continue;
    const full = path.join(dir, name);
    let stat;
    try { stat = fs.statSync(full); } catch { continue; }
    if (!stat.isFile()) continue;
    files.push({ name, full, mtimeMs: stat.mtimeMs, size: stat.size });
  }
  files.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return files;
}

/**
 * Прочитать папку выгрузки и построить подпись её состояния.
 * Формат подписи (используется и как ключ кэша getRevitData, и в dataVersion отчёта):
 *   ok|dir|name:mtime:size|...  — есть CSV-файлы;
 *   empty|dir                   — папка есть, CSV нет;
 *   error|dir|code              — папку не удалось прочитать.
 * Никогда не бросает: ошибка папки отражается в подписи и listError.
 */
function inspectRevitDir(dir) {
  let fileEntries = [];
  let listError = null;
  try {
    fileEntries = listCsvFiles(dir);
  } catch (error) {
    listError = error;
  }

  let signature;
  if (listError) {
    signature = `error|${dir}|${listError.code || listError.message}`;
  } else if (!fileEntries.length) {
    signature = `empty|${dir}`;
  } else {
    signature = `ok|${dir}|` + fileEntries.map((f) => `${f.name}:${Math.round(f.mtimeMs)}:${f.size}`).join('|');
  }
  return { fileEntries, listError, signature };
}

/**
 * Подпись текущего экспорта Revit CSV (та же логика, что в getRevitData):
 * меняется при добавлении/удалении CSV или изменении mtime/размера файлов.
 * Используется в reportDataVersion, чтобы смена выгрузки инвалидировала кэш.
 */
export function revitDataSignature({ dir = REVIT_ROOMS_DIR } = {}) {
  if (!String(dir ?? '').trim()) return 'empty|';
  try {
    return inspectRevitDir(dir).signature;
  } catch (error) {
    return `error|${dir}|${error?.code || error?.message || 'unknown'}`;
  }
}

/**
 * Load (or return cached) deduped Revit dataset.
 * Cache key includes file names, mtimes and sizes, so an updated export is picked up
 * on the next request without a server restart.
 */
export function getRevitData({ dir = REVIT_ROOMS_DIR } = {}) {
  if (!String(dir ?? '').trim()) {
    const data = {
      ...EMPTY_MAPS(),
      dir: null,
      warnings: ['Revit CSV недоступны: файлы не загружены для отчёта (Настройки → Источники данных)'],
    };
    cache = { signature: 'empty|', data };
    return data;
  }
  const { fileEntries, listError, signature } = inspectRevitDir(dir);

  if (cache.signature === signature && cache.data) return cache.data;

  const warnings = [];
  let data;
  if (listError) {
    const reason = listError.code === 'ENOENT'
      ? `папка не найдена: ${dir}`
      : `не удалось прочитать папку ${dir}: ${listError.message}`;
    warnings.push(`Revit CSV недоступны: ${reason}`);
    data = { ...EMPTY_MAPS(), dir, warnings };
  } else if (!fileEntries.length) {
    warnings.push(`Revit CSV недоступны: в папке нет CSV-файлов: ${dir}`);
    data = { ...EMPTY_MAPS(), dir, warnings };
  } else {
    const rawByFile = new Map();
    for (const file of fileEntries) {
      try {
        rawByFile.set(file.name, parseCsvText(fs.readFileSync(file.full, 'utf8'), file.name));
      } catch (error) {
        warnings.push(`Revit CSV: не удалось прочитать ${file.name}: ${error.message}`);
        rawByFile.set(file.name, []);
      }
    }
    data = buildDataset(dir, fileEntries.map((f) => f.name), rawByFile, warnings);
  }

  cache = { signature, data };
  return data;
}

/** For tests/dev: drop the memoized CSV dataset. */
export function resetRevitCache() {
  cache = { signature: null, data: null };
}

/** Параметры плана: строка/этаж из query → канонические значения. */
export function planLookup(revit, building, floor) {
  if (!revit?.available) return null;
  const b = text(building) || '—';
  const f = floorText(floor);
  if (f === null) return null;
  return revit.plan.get(`${b}\u0001${f}`) || null;
}

/** Список этажей для плана дверей: из CSV-строк дверей (плюс число помещений). */
export function doorFloorPlanEntries(revit, compareBuilding, compareFloor) {
  if (!revit?.available) return [];
  const out = [];
  for (const [building, byFloor] of revit.floorsDoors) {
    const roomFloors = revit.floorsRooms.get(building) || new Map();
    for (const [floor, counts] of byFloor) {
      const roomCounts = roomFloors.get(floor);
      out.push({
        building,
        floor,
        label: floor === '—' ? '—' : `Этаж ${floor}`,
        doors: counts.doors,
        rooms: roomCounts ? roomCounts.rooms : 0,
      });
    }
  }
  out.sort((a, b) => compareBuilding(a.building, b.building) || compareFloor(a.floor, b.floor));
  return out;
}

/** Список этажей помещений: из CSV-строк помещений. */
export function roomFloorEntries(revit, compareBuilding, compareFloor) {
  if (!revit?.available) return [];
  const out = [];
  for (const [building, byFloor] of revit.floorsRooms) {
    for (const [floor, counts] of byFloor) {
      out.push({
        building,
        floor,
        label: floor === '—' ? '—' : `Этаж ${floor}`,
        rooms: counts.rooms,
        area: Math.round((counts.area || 0) * 1000) / 1000,
      });
    }
  }
  out.sort((a, b) => compareBuilding(a.building, b.building) || compareFloor(a.floor, b.floor));
  return out;
}
