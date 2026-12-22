import { CLASSIFIER_CODE_FIELD, DESCRIPTION_FIELD } from '../domain/classification-gaps.mjs';

export const ROOM_PURPOSE_FIELDS = [
  'Pars.KS_Назначение', 'Pars.Назначение', 'Pars.Department', 'Pars.Отдел',
];
export const DOOR_TYPE_FIELDS = [
  "Pars['KS_Тип помещения']", 'Pars.KS_Тип помещения',
  "Pars.Тип.Pars['KS_Тип помещения']", 'Pars.Тип.Pars.KS_Тип помещения',
];
export const LENGTH_FIELDS = ['Pars.Длина', 'Pars.Length', 'Pars.Тип.Pars.Длина', 'Pars.Тип.Pars.Length'];
export const HEIGHT_FIELDS = ['Pars.Высота', 'Pars.Тип.Pars.Высота', 'Pars.Height', 'Pars.Тип.Pars.Height'];
export const WIDTH_FIELDS = ['Pars.Ширина', 'Pars.Тип.Pars.Ширина', 'Pars.Width', 'Pars.Тип.Pars.Width'];
export const WALL_HEIGHT_FIELDS = ['Pars.Неприсоединенная высота', 'Pars.Неприсоединённая высота',
  'Pars.Unconnected Height', ...HEIGHT_FIELDS];
export const WALL_WIDTH_FIELDS = ['Pars.Толщина', 'Pars.Тип.Pars.Толщина',
  'Pars.Thickness', 'Pars.Тип.Pars.Thickness', ...WIDTH_FIELDS];
export const WALL_DESCRIPTION_FIELDS = [
  DESCRIPTION_FIELD, "Pars['Описание по классификатору']",
  'Pars.Тип.Pars.Описание по классификатору', 'Pars.Описание по классификатору',
];
export const WALL_CODE_FIELDS = [
  CLASSIFIER_CODE_FIELD, "Pars['Код по классификатору']",
  'Pars.Тип.Pars.Код по классификатору', 'Pars.Код по классификатору',
];

export function planNumber(value) {
  const text = String(value ?? '').replace(/\s/g, '').replace(',', '.');
  if (!/^[-+]?(?:\d+\.?\d*|\.\d+)$/.test(text)) return null;
  const number = Number(text);
  return Number.isFinite(number) ? number : null;
}

export function planDimension(row, fields) {
  for (const field of fields) {
    const value = planNumber(row[field]);
    if (value > 0) return value;
  }
  return null;
}

export function planDoorRoomType(row) {
  return planText(row, DOOR_TYPE_FIELDS);
}

export function planText(row, fields) {
  return fields.map((field) => String(row[field] ?? '').trim())
    .find((value) => value && value !== '—' && value !== '-') || '';
}

export function floorText(value) {
  const text = String(value ?? '').trim();
  if (!text) return null;
  if (/^-?\d+(?:[.,]\d+)?$/.test(text)) {
    const number = planNumber(text);
    if (number !== null) return String(Number(number.toFixed(6)));
  }
  return text;
}

export function planLookup(data, building, floor) {
  return data.plan.get(JSON.stringify([building, floorText(floor)])) || null;
}

export function indexPlanRows(rows, warnings) {
  const rooms = [];
  const doorsByKey = new Map();
  const plan = new Map();
  for (const row of rows) {
    const building = row.building || '—';
    const floor = row.floor || '—';
    const key = JSON.stringify([building, floor]);
    if (!plan.has(key)) plan.set(key, { building, floor, items: [], rooms: 0, doors: 0, area: 0 });
    const entry = plan.get(key);
    entry.items.push(row);
    if (row.category === 'Дверь') {
      entry.doors++;
      doorsByKey.set(JSON.stringify([row.setId, row.elNum]), row);
    } else if (row.category === 'Помещение') {
      entry.rooms++;
      entry.area += row.area ?? 0;
      rooms.push(row);
    }
  }
  return { available: Boolean(rows.length), warnings, rows, rooms, doorsByKey, plan };
}

export function modelPlanFloors(data, compareBuilding, compareFloor) {
  return [...data.plan.values()].filter(({ floor }) => floor !== '—')
    .map(({ building, floor, rooms, doors, area }) => ({
      building, floor, rooms, doors, area: Number(area.toFixed(3)),
      label: /^-?\d+(?:\.\d+)?$/.test(floor) ? `Этаж ${floor}` : floor,
    })).sort((a, b) => compareBuilding(a.building, b.building) || compareFloor(a.floor, b.floor));
}
