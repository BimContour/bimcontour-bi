// Facade calculation model: three classifier levels, main facade metrics and
// the insulation expansion table (base rows + extra insulation rows).
//
// DAX comparisons of strings are case-insensitive; we compare normalized (trim+lower)
// values while returning the exact canonical labels from the DAX/mapping.
import { facadeMappingRaw } from './reference.mjs';

// ---- lvl3 labels (Меппинг_Фасад_3ур) ---------------------------------------
const L3 = {
  NFS_STONE_INSUL: 'утеплитель за панелями из камня',
  NFS_STONE_FINISH: 'облицовка фасада из камня',
  NFS_FIBER_INSUL: 'утеплитель за панелями из фибробетона',
  NFS_FIBER_FINISH: 'облицовка фасада из фибробетона',
  NFS_METAL_INSUL: 'утеплитель за панелями из металла',
  NFS_METAL_FINISH: 'облицовка фасада из металла (панели)',
  NFS_METAL_PROFILE: 'облицовка фасада из металла (профиль) [ м2 ]',
  INSUL_STEMALIT: 'утеплитель за стемалитом',
  GLAZING_WALL_FIRST: 'витражные конструкции (площадь стены): первые этажи',
  GLAZING_WALL_TYPICAL: 'витражные конструкции (площадь стены): типовые этажи',
  STRUCT_GLAZING_FIRST: 'структурное остекление: первые этажи',
  STRUCT_GLAZING_TYPICAL: 'структурное остекление: типовые этажи',
  FILL_VENT: 'заполнение витражей: вентстворки',
  FILL_WINDOW: 'заполнение витражей: окна с открыванием',
  FILL_GRILLE: 'заполнение витражей: вентрешетки',
  FILL_OPAQUE: 'заполнение витражей: непрозрачные части/стемалит',
  FILL_GLASS_FLAT: 'заполнение витражей: стеклопакеты (плоские участки)',
  FILL_GLASS_LOUVERED_CLAMP: 'заполнение витражей (прижимная планка): стеклопакеты (моллированные)',
  FILL_GLASS_LOUVERED_STRUCT: 'заполнение витражей (структурный): стеклопакеты (моллированные)',
  FILL_DOOR_DOUBLE: 'заполнение витражей: двустворчатые двери',
  FILL_DOOR_SINGLE: 'заполнение витражей: одностворчатые двери',
  WET_FACADE: 'Устройство мокрого фасада',
  PARAPET_CAP: 'площадь развертки парапетной крышки',
  ROOF_FENCE: 'площадь ограждений на кровле',
  DRUM_DOOR: 'Барабанная дверь',
  GATE: 'Ворота',
  FIRE_CURTAIN: 'Противопожарные шторы',
};

// ---- lvl2 labels (Меппинг_Фасад_2ур) ---------------------------------------
const L2 = {
  GLAZING_FIRST: 'Витражные конструкции: первые этажи',
  GLAZING_TYPICAL: 'Витражные конструкции: типовые этажи',
  CLAMP_FIRST: 'Заполнение витражей (прижимная планка): первые этажи',
  CLAMP_TYPICAL: 'Заполнение витражей (прижимная планка): типовые этажи',
  STRUCT_FIRST: 'Заполнение витражей (структурное): первые этажи',
  STRUCT_TYPICAL: 'Заполнение витражей (структурное): типовые этажи',
  STRUCT_GLAZING_FIRST: 'Структурное остекление: первые этажи',
  STRUCT_GLAZING_TYPICAL: 'Структурное остекление: типовые этажи',
  NFS_STONE: 'НФС с облицовкой из камня (или аналог)',
  NFS_FIBER: 'НФС с облицовкой из фибробетона (или аналог)',
  NFS_METAL: 'НФС с металлической облицовкой (ламели/панели/кассеты и т.п.)',
  PARAPET: 'Парапетная крышка и ограждение кровли',
  DRUM_DOOR: 'Барабанная дверь',
  GATE: 'Въездные ворота',
  FIRE_CURTAIN: 'Противопожарные шторы',
  WET_FACADE: 'Устройство мокрого фасада',
};

const NFS_L2 = new Set([L2.NFS_STONE, L2.NFS_FIBER, L2.NFS_METAL]);

// Mapping table labels (Справочник_Фасады → ФАСАДЫ_Сводная); row lookup only.
// Base rows match on Уровень 3_ФАСАД (+ Уровень 2_ФАСАД unless NFS), so values match L3/L2.
// Insulation rows: Уровень 3_ФАСАД = "утеплитель за стемалитом", Уровень 2_ФАСАД = target.

const INSUL_TARGETS = {
  FIRST_CLAMP: 'Утеплитель в составе витража  (прижимная планка): первые этажи',
  TYPICAL_CLAMP: 'Утеплитель в составе витража  (прижимная планка): типовые этажи',
  FIRST_STRUCT: 'Утеплитель в составе витража  (структурное): первые этажи',
  TYPICAL_STRUCT: 'Утеплитель в составе витража  (структурное): типовые этажи',
};

const BASE = 'Конструкции каркаса витражного фасада';
const STRUCT_BASE = 'Структурное остекление';

const L3_BY_OPIS = new Map([
  ['Утеплитель НФС (за камнем)', L3.NFS_STONE_INSUL],
  ['Облицовка НФС (из камня)', L3.NFS_STONE_FINISH],
  ['Утеплитель НФС (за фибробетоном)', L3.NFS_FIBER_INSUL],
  ['Облицовка НФС (из фибробетона)', L3.NFS_FIBER_FINISH],
  ['Утеплитель НФС (за панелями из металла)', L3.NFS_METAL_INSUL],
  ['Облицовка НФС (профиль из металла)', L3.NFS_METAL_PROFILE],
  ['Утеплитель непрозрачной зоны витражного фасада', L3.INSUL_STEMALIT],
  ['Конструкция каркаса витражного фасада из алюминиевого профиля вертикальная с вентиляционными створками', L3.FILL_VENT],
  ['Конструкция каркаса витражного фасада из алюминиевого профиля вертикальная с встроенным оконным блоком с открыванием', L3.FILL_WINDOW],
  ['Решетка металлическая', L3.FILL_GRILLE],
  ['Стемалит в составе стеклопакета', L3.FILL_OPAQUE],
  ['Конструкция каркаса витражного фасада из алюминиевого профиля вертикальная с дверным блоком (двустворчатая)', L3.FILL_DOOR_DOUBLE],
  ['Конструкция каркаса витражного фасада из алюминиевого профиля вертикальная с дверным блоком (одностворчатая)', L3.FILL_DOOR_SINGLE],
  ['Мокрый фасад', L3.WET_FACADE],
  ['Крышка парапета', L3.PARAPET_CAP],
  ['Ограждение на плоской кровле', L3.ROOF_FENCE],
  ['Двери револьверные', L3.DRUM_DOOR],
  ['Ворота', L3.GATE],
  ['Шторы противопожарные', L3.FIRE_CURTAIN],
]);

const METAL_FINISH_OPIS = 'Облицовка НФС (панели из металла)';
const GLASS_OPIS = 'Стеклопакеты';
const LOUVERED_TYPICAL = 'Моллированный (типовой витраж)';
const LOUVERED_STRUCT = 'Моллированный (структурное)';

const FILL_OPAQUE_SET = new Set([
  L3.FILL_VENT, L3.FILL_WINDOW, L3.FILL_OPAQUE, L3.FILL_GLASS_FLAT, L3.FILL_GRILLE,
  L3.FILL_DOOR_SINGLE, L3.FILL_DOOR_DOUBLE,
]);
const FILL_TYPICAL_SET = new Set([
  L3.FILL_VENT, L3.FILL_WINDOW, L3.FILL_OPAQUE, L3.FILL_GRILLE, L3.FILL_GLASS_FLAT,
  L3.FILL_GLASS_LOUVERED_CLAMP, L3.FILL_GLASS_LOUVERED_STRUCT, L3.FILL_DOOR_SINGLE, L3.FILL_DOOR_DOUBLE,
]);
const FILL_STRUCT_TYPICAL_SET = new Set([
  L3.FILL_VENT, L3.FILL_WINDOW, L3.FILL_GRILLE, L3.FILL_OPAQUE, L3.FILL_GLASS_FLAT,
  L3.FILL_DOOR_SINGLE, L3.FILL_DOOR_DOUBLE,
]);

// ФАСАДЫ_ОснПок1: ветка «ПЛОЩАДЬ» (Pars.Площадь).
const AREA_L3_SET = new Set([
  L3.GLAZING_WALL_FIRST, L3.FILL_VENT, L3.FILL_WINDOW, L3.FILL_GRILLE, L3.FILL_OPAQUE,
  L3.FILL_GLASS_FLAT, L3.FILL_GLASS_LOUVERED_CLAMP, L3.FILL_GLASS_LOUVERED_STRUCT,
  L3.INSUL_STEMALIT, L3.GLAZING_WALL_TYPICAL, L3.STRUCT_GLAZING_FIRST, L3.STRUCT_GLAZING_TYPICAL,
  L3.NFS_STONE_INSUL, L3.NFS_STONE_FINISH, L3.NFS_FIBER_INSUL, L3.NFS_FIBER_FINISH,
  L3.NFS_METAL_INSUL, L3.NFS_METAL_FINISH, L3.WET_FACADE,
]);
const PROFILE_L3_SET = new Set([L3.NFS_METAL_PROFILE, L3.PARAPET_CAP]);
const OSN2_L3_SET = new Set([L3.NFS_METAL_PROFILE, L3.PARAPET_CAP, L3.ROOF_FENCE]);
const OSN3_L3_SET = new Set([L3.FILL_DOOR_DOUBLE, L3.FILL_DOOR_SINGLE, L3.GATE, L3.FIRE_CURTAIN, L3.DRUM_DOOR]);
const DOOR_L3_SET = new Set([L3.FILL_DOOR_DOUBLE, L3.FILL_DOOR_SINGLE]);

const low = (value) => (value === null || value === undefined ? '' : String(value)).trim().toLowerCase();
const lowSet = (values) => new Set(values.map((v) => low(v)));

const L3_FILL_OPAQUE_LOW = low(L3.FILL_OPAQUE);
const L3_INSUL_STEMALIT_LOW = low(L3.INSUL_STEMALIT);
const L2_MAP = new Map([
  [low(L2.GLAZING_FIRST), L2.GLAZING_FIRST],
  [low(L2.GLAZING_TYPICAL), L2.GLAZING_TYPICAL],
  [low(L2.CLAMP_FIRST), L2.CLAMP_FIRST],
  [low(L2.CLAMP_TYPICAL), L2.CLAMP_TYPICAL],
  [low(L2.STRUCT_FIRST), L2.STRUCT_FIRST],
  [low(L2.STRUCT_TYPICAL), L2.STRUCT_TYPICAL],
  [low(L2.STRUCT_GLAZING_FIRST), L2.STRUCT_GLAZING_FIRST],
  [low(L2.STRUCT_GLAZING_TYPICAL), L2.STRUCT_GLAZING_TYPICAL],
  [low(L2.NFS_STONE), L2.NFS_STONE],
  [low(L2.NFS_FIBER), L2.NFS_FIBER],
  [low(L2.NFS_METAL), L2.NFS_METAL],
  [low(L2.PARAPET), L2.PARAPET],
  [low(L2.DRUM_DOOR), L2.DRUM_DOOR],
  [low(L2.GATE), L2.GATE],
  [low(L2.FIRE_CURTAIN), L2.FIRE_CURTAIN],
  [low(L2.WET_FACADE), L2.WET_FACADE],
]);
const NFS_L2_LOW = lowSet([...NFS_L2]);
const AREA_L3_LOW = lowSet([...AREA_L3_SET]);
const PROFILE_L3_LOW = lowSet([...PROFILE_L3_SET]);
const OSN2_L3_LOW = lowSet([...OSN2_L3_SET]);
const OSN3_L3_LOW = lowSet([...OSN3_L3_SET]);
const DOOR_L3_LOW = lowSet([...DOOR_L3_SET]);
const FILL_OPAQUE_LOW = lowSet([...FILL_OPAQUE_SET]);
const FILL_TYPICAL_LOW = lowSet([...FILL_TYPICAL_SET]);
const FILL_STRUCT_TYPICAL_LOW = lowSet([...FILL_STRUCT_TYPICAL_SET]);
const L3_BY_OPIS_LOW = new Map([...L3_BY_OPIS.entries()].map(([k, v]) => [low(k), v]));
const METAL_FINISH_OPIS_LOW = low(METAL_FINISH_OPIS);
const GLASS_OPIS_LOW = low(GLASS_OPIS);
const LOUVERED_TYPICAL_LOW = low(LOUVERED_TYPICAL);
const LOUVERED_STRUCT_LOW = low(LOUVERED_STRUCT);
const BASE_LOW = low(BASE);
const STRUCT_BASE_LOW = low(STRUCT_BASE);
const FIRST_LOW = low('Первые этажи');
const TYPICAL_LOW = low('Типовые этажи');

// Правила lvl3 без прямого словаря (ветвления по Opisanie/Osnova/Kommentarii).
const L3_FIRST_VITRAGE_OPIS = 'Конструкции каркаса витражного фасада';
const L3_STRUCT_OPIS = 'Структурное остекление';

/** Поля элемента, нужные для порта (все — как в data_json, могут быть null/число/строка). */
export function facadeFieldsFromRow(row) {
  return {
    opis: row.opis,
    opisanie: row.opisanie,
    osnova: row.osnova,
    komm: row.komm,
    shirina: row.shirina,
    tipShirina: row.tipShirina,
    top: row.top,
    bottom: row.bottom,
    dlina: row.dlina,
    perim: row.perim,
    ploschad: row.ploschad,
  };
}

// ---- Меппинг_Фасад_3ур -----------------------------------------------------
export function fasadLevel3(f) {
  const opis = low(f?.opis);
  const opisanie = low(f?.opisanie);
  const komm = low(f?.komm);

  const direct = L3_BY_OPIS_LOW.get(opis);
  if (direct) return direct;

  // /*облицовка фасада из металла (панели)*/
  if (opis === METAL_FINISH_OPIS_LOW || opisanie === METAL_FINISH_OPIS_LOW) return L3.NFS_METAL_FINISH;

  // ВИТРАЖИ: конструкции каркаса / структурное остекление по описанию этажей
  if (opis === low(L3_FIRST_VITRAGE_OPIS)) {
    if (opisanie === FIRST_LOW) return L3.GLAZING_WALL_FIRST;
    if (opisanie === TYPICAL_LOW) return L3.GLAZING_WALL_TYPICAL;
    return null;
  }
  if (opis === low(L3_STRUCT_OPIS)) {
    if (opisanie === FIRST_LOW) return L3.STRUCT_GLAZING_FIRST;
    if (opisanie === TYPICAL_LOW) return L3.STRUCT_GLAZING_TYPICAL;
    return null;
  }

  // Стеклопакеты: плоские / моллированные (прижимная планка / структурный)
  if (opis === GLASS_OPIS_LOW) {
    if (komm === LOUVERED_TYPICAL_LOW) return L3.FILL_GLASS_LOUVERED_CLAMP;
    if (komm === LOUVERED_STRUCT_LOW) return L3.FILL_GLASS_LOUVERED_STRUCT;
    return L3.FILL_GLASS_FLAT;
  }
  return null;
}

// ---- Меппинг_Фасад_2ур -----------------------------------------------------
export function fasadLevel2(f, lvl3) {
  const l3 = low(lvl3);
  const opisanie = low(f?.opisanie);
  const osnova = low(f?.osnova);

  if (l3 === low(L3.GLAZING_WALL_FIRST)) return L2.GLAZING_FIRST;
  if (FILL_OPAQUE_LOW.has(l3) && opisanie === FIRST_LOW && osnova === BASE_LOW) return L2.CLAMP_FIRST;
  if (l3 === low(L3.FILL_GLASS_LOUVERED_CLAMP) && opisanie === FIRST_LOW) return L2.CLAMP_FIRST;
  if (l3 === low(L3.FILL_GLASS_LOUVERED_STRUCT) && opisanie === FIRST_LOW) return L2.STRUCT_FIRST;

  if (l3 === low(L3.GLAZING_WALL_TYPICAL)) return L2.GLAZING_TYPICAL;
  if (FILL_TYPICAL_LOW.has(l3) && opisanie === TYPICAL_LOW && osnova === BASE_LOW) return L2.CLAMP_TYPICAL;
  if (l3 === low(L3.FILL_GLASS_LOUVERED_CLAMP) && opisanie === TYPICAL_LOW) return L2.CLAMP_TYPICAL;

  if (l3 === low(L3.STRUCT_GLAZING_FIRST)) return L2.STRUCT_GLAZING_FIRST;
  if (FILL_OPAQUE_LOW.has(l3) && opisanie === FIRST_LOW && osnova === STRUCT_BASE_LOW) return L2.STRUCT_FIRST;
  if (l3 === low(L3.STRUCT_GLAZING_TYPICAL)) return L2.STRUCT_GLAZING_TYPICAL;
  if (FILL_STRUCT_TYPICAL_LOW.has(l3) && opisanie === TYPICAL_LOW && osnova === STRUCT_BASE_LOW) return L2.STRUCT_TYPICAL;
  if (l3 === low(L3.FILL_GLASS_LOUVERED_STRUCT) && opisanie === TYPICAL_LOW) return L2.STRUCT_TYPICAL;

  if (l3 === low(L3.NFS_STONE_INSUL) || l3 === low(L3.NFS_STONE_FINISH)) return L2.NFS_STONE;
  if (l3 === low(L3.NFS_FIBER_INSUL) || l3 === low(L3.NFS_FIBER_FINISH)) return L2.NFS_FIBER;
  if (l3 === low(L3.NFS_METAL_INSUL) || l3 === low(L3.NFS_METAL_FINISH) || l3 === low(L3.NFS_METAL_PROFILE)) return L2.NFS_METAL;

  if (l3 === low(L3.PARAPET_CAP) || l3 === low(L3.ROOF_FENCE)) return L2.PARAPET;
  if (l3 === low(L3.DRUM_DOOR)) return L2.DRUM_DOOR;
  if (l3 === low(L3.GATE)) return L2.GATE;
  if (l3 === low(L3.FIRE_CURTAIN)) return L2.FIRE_CURTAIN;
  if (l3 === low(L3.WET_FACADE)) return L2.WET_FACADE;
  return null;
}

// ---- Меппинг_Фасад_1ур: для расчёта нужен только признак НФС -----------------
export function fasadIsNfs(lvl2) {
  return NFS_L2_LOW.has(low(lvl2));
}

// ---- ФАСАДЫ_ОснПок1/2/3 ----------------------------------------------------
function toNumber(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const s = String(value).replace(/\u00a0/g, ' ').trim();
  if (s === '') return null;
  // DAX: VALUE(SUBSTITUTE(text, ".", ",")) в ru-локали → запятая как десятичный разделитель.
  const normalized = s.replace(/\s+/g, '').replace(',', '.');
  if (!/^[-+]?(?:\d+\.?\d*|\.\d+)$/.test(normalized)) return null;
  const num = Number(normalized);
  return Number.isFinite(num) ? num : null;
}

function mul(a, b) {
  if (a === null || a === undefined || b === null || b === undefined) return null;
  const x = Number(a);
  const y = Number(b);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return x * y;
}

/** ФАСАДЫ_ОснПок1/2/3 для элемента по его lvl3. Возвращает { osn1, osn2, osn3 }. */
export function fasadOsn(f, lvl3) {
  const l3 = low(lvl3);
  const top = toNumber(f?.top);
  const bottom = toNumber(f?.bottom);
  const delta = (top ?? 0) - (bottom ?? 0); // ФАСАДЫ_BoundingsDelta
  const ploschad = toNumber(f?.ploschad);
  const dlina = toNumber(f?.dlina);

  let osn1 = null;
  if (DOOR_L3_LOW.has(l3)) {
    const instanceWidth = toNumber(f?.shirina);
    const doorWidth = instanceWidth !== null ? instanceWidth : toNumber(f?.tipShirina);
    osn1 = delta > 0 && doorWidth !== null && doorWidth > 0
      ? (delta * doorWidth) / 1_000_000
      : ploschad;
  } else if (AREA_L3_LOW.has(l3)) {
    osn1 = ploschad;
  } else if (PROFILE_L3_LOW.has(l3)) {
    const product = mul(toNumber(f?.perim), dlina);
    osn1 = product === null ? null : product / 1_000_000;
  } else if (l3 === low(L3.ROOF_FENCE)) {
    osn1 = dlina === null ? null : (delta * dlina) / 1_000_000;
  }

  let osn2 = null;
  if (OSN2_L3_LOW.has(l3)) osn2 = dlina === null ? null : dlina / 1000;
  const osn3 = OSN3_L3_LOW.has(l3) ? 1 : null;
  return { osn1, osn2, osn3 };
}

/** Дополнительные строки утеплителя: target Level 2 (или null). */
export function fasadInsulationTarget(f, lvl3) {
  if (low(lvl3) !== L3_FILL_OPAQUE_LOW) return null;
  const opisanie = low(f?.opisanie);
  const osnova = low(f?.osnova);
  if (opisanie === FIRST_LOW && osnova === BASE_LOW) return INSUL_TARGETS.FIRST_CLAMP;
  if (opisanie === TYPICAL_LOW && osnova === BASE_LOW) return INSUL_TARGETS.TYPICAL_CLAMP;
  if (opisanie === FIRST_LOW && osnova === STRUCT_BASE_LOW) return INSUL_TARGETS.FIRST_STRUCT;
  if (opisanie === TYPICAL_LOW && osnova === STRUCT_BASE_LOW) return INSUL_TARGETS.TYPICAL_STRUCT;
  return null;
}

// ---- Справочник_Фасады (mapping) -------------------------------------------
let mappingCache = null;

function normLvl2(value) {
  return low(value);
}

/**
 * Mapping table indexed for the ФасадыРасчет logic.
 * Returns:
 *   rows: [{ key, num, num2, num3, article, lvl2, lvl3, order }]
 *   byKey: Map(KEY_FASADE → row)
 *   byLvl3: Map(norm(lvl3) → rows[])
 *   insulationByLvl2: Map(norm(lvl2) → rows[]) — rows with lvl3 "утеплитель за стемалитом"
 *   byLvl2Lvl3: Map(`${norm(lvl2)}\u0001${norm(lvl3)}` → rows[])
 */
export function getFacadeMapping() {
  if (mappingCache) return mappingCache;
  const raw = facadeMappingRaw();
  const rows = raw.rows.map((r, index) => ({
    key: String(r?.KEY_FASADE ?? '').trim(),
    num: Number(r?.['№']) || 0,
    num2: Number(r?.['№№']) || 0,
    num3: Number(r?.['№№№']) || 0,
    article: String(r?.['Статья затрат (табула)'] ?? '').trim(),
    lvl1: String(r?.['Уровень 1_ФАСАД'] ?? '').trim(),
    lvl2: String(r?.['Уровень 2_ФАСАД'] ?? '').trim(),
    lvl3: String(r?.['Уровень 3_ФАСАД'] ?? '').trim(),
    order: index,
  }));
  const byKey = new Map();
  const byLvl3 = new Map();
  const insulationByLvl2 = new Map();
  const byLvl2Lvl3 = new Map();
  for (const row of rows) {
    if (row.key) byKey.set(row.key, row);
    const k3 = low(row.lvl3);
    if (!byLvl3.has(k3)) byLvl3.set(k3, []);
    byLvl3.get(k3).push(row);
    const k2 = normLvl2(row.lvl2);
    if (!byLvl2Lvl3.has(`${k2}\u0001${k3}`)) byLvl2Lvl3.set(`${k2}\u0001${k3}`, []);
    byLvl2Lvl3.get(`${k2}\u0001${k3}`).push(row);
    if (k3 === L3_INSUL_STEMALIT_LOW) {
      if (!insulationByLvl2.has(k2)) insulationByLvl2.set(k2, []);
      insulationByLvl2.get(k2).push(row);
    }
  }
  mappingCache = { rows, byKey, byLvl3, byLvl2Lvl3, insulationByLvl2 };
  return mappingCache;
}

/** For tests/dev: drop the normalized mapping cache. */
export function resetFacadeCache() {
  mappingCache = null;
}

/**
 * Base rows ФасадыРасчет for one element:
 * mapping rows with lvl3 === element lvl3 and (isNfs || mapping lvl2 === element lvl2).
 */
export function fasadBaseRows(mapping, lvl3, lvl2, isNfs) {
  const candidates = mapping.byLvl3.get(low(lvl3)) || [];
  if (isNfs) return candidates;
  const k2 = normLvl2(lvl2);
  return candidates.filter((row) => normLvl2(row.lvl2) === k2);
}

/** Insulation extra rows: mapping rows with lvl2 === targetLevel2 and lvl3 === "утеплитель за стемалитом". */
export function fasadInsulationRows(mapping, targetLevel2) {
  if (targetLevel2 === null || targetLevel2 === undefined || targetLevel2 === '') return [];
  return mapping.insulationByLvl2.get(low(targetLevel2)) || [];
}

export const FACADE_LABELS = { L3, L2, INSUL_TARGETS };
