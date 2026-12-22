import { getDb } from '../db.mjs';
import { BUILDING_FIELD, FLOOR_FIELD } from '../config.mjs';
import { createLogger } from '../log.mjs';
import { fetchTable } from '../tangl.mjs';
import {
  DOOR_TYPE_FIELDS, HEIGHT_FIELDS, LENGTH_FIELDS, ROOM_PURPOSE_FIELDS, WALL_CODE_FIELDS, WALL_DESCRIPTION_FIELDS,
  WALL_HEIGHT_FIELDS, WALL_WIDTH_FIELDS, WIDTH_FIELDS, floorText, indexPlanRows, planDimension, planDoorRoomType,
  planNumber, planText,
} from './model-plan-data.mjs';

const log = createLogger('snapshot-plan-data');
const CATEGORY = new Map([
  ['помещения', 'Помещение'], ['помещение', 'Помещение'], ['rooms', 'Помещение'], ['ifcspace', 'Помещение'],
  ['стены', 'Стена'], ['стена', 'Стена'], ['walls', 'Стена'], ['ifcwall', 'Стена'], ['ifcwallstandardcase', 'Стена'],
  ['двери', 'Дверь'], ['дверь', 'Дверь'], ['doors', 'Дверь'], ['ifcdoor', 'Дверь'],
  ['окна', 'Окно'], ['окно', 'Окно'], ['windows', 'Окно'], ['ifcwindow', 'Окно'],
  ['колонны', 'Колонна'], ['несущие колонны', 'Колонна'], ['columns', 'Колонна'],
  ['structural columns', 'Колонна'], ['ifccolumn', 'Колонна'],
]);
const NUMBER_FIELDS = ['Pars.Номер', 'Pars.Number', "Pars['Номер помещения']", "Pars['KS_Номер помещения']", 'Pars.KS_Number'];
const NAME_FIELDS = ['Pars.Имя', 'Pars.Name', "Pars['Имя помещения']"];
const AREA_FIELDS = ['Pars.Площадь', 'Pars.Area'];
const LEVEL_FIELDS = ['Level.Name', 'Pars.Уровень', 'Pars.Level'];
export const SNAPSHOT_PLAN_FIELDS = [
  ...NUMBER_FIELDS, ...NAME_FIELDS, ...ROOM_PURPOSE_FIELDS, ...AREA_FIELDS, ...DOOR_TYPE_FIELDS,
  ...WALL_DESCRIPTION_FIELDS, ...WALL_CODE_FIELDS,
  ...WALL_HEIGHT_FIELDS, ...WALL_WIDTH_FIELDS, ...LENGTH_FIELDS, ...LEVEL_FIELDS, 'Boundings.Top', 'Boundings.Bottom',
];

const text = (value) => String(value ?? '').trim();
const first = (row, fields) => fields.map((field) => row[field]).find((value) => text(value) && text(value) !== '—');
const supplements = new Map();
function roomNameAndNumber(row, data) {
  const explicitName = text(first(data, NAME_FIELDS));
  const explicitNumber = text(first(data, NUMBER_FIELDS));
  // Tangl's Revit room display name combines the name and room number.
  const label = /^(.*?)\s+(\d+(?:[.-]\d+)*[\p{L}]?)$/u.exec(text(row.name));
  const hasNumber = /^(rooms|помещения|помещение)$/iu.test(text(row.category))
    && label && label[2] !== text(row.revit_id) && (!explicitNumber || explicitNumber === label[2]);
  return {
    name: explicitName || (hasNumber ? label[1] : text(row.name)),
    number: explicitNumber || (hasNumber ? label[2] : ''),
  };
}

async function loadSupplement(set, fields) {
  const key = `${set.version_id}|${fields.join('|')}`;
  if (!supplements.has(key)) {
    const pending = fetchTable(set.version_id, fields, { retries: 0, timeoutMs: 12000 })
      .then(({ rows, isReady }) => {
        if (!isReady) throw new Error('Выгрузка Tangl ещё готовится');
        return new Map(rows.filter((item) => item.Guid).map((item) => [text(item.Guid).toLowerCase(), item]));
      }).catch((error) => {
        log.warn('дополнительные поля модели недоступны', { setId: set.set_id, code: error.code });
        const timer = setTimeout(() => {
          if (supplements.get(key) === pending) supplements.delete(key);
        }, 60000);
        timer.unref();
        return new Map();
      });
    supplements.set(key, pending);
    if (supplements.size > 24) supplements.delete(supplements.keys().next().value);
  }
  return supplements.get(key);
}

async function readModel(set, query) {
  const rows = [];
  for (const row of query.iterate(set.set_id)) {
    const category = CATEGORY.get(text(row.category).toLowerCase());
    if (!category) continue;
    let data;
    try { data = JSON.parse(row.data_json); } catch { data = {}; }
    rows.push({ row, category, data: data || {} });
  }
  const needsRoomNumbers = rows.some(({ row, category, data }) => (
    category === 'Помещение' && !roomNameAndNumber(row, data).number
  ));
  const requested = new Set(JSON.parse(set.field_names_json || '[]'));
  const olderFields = [...NUMBER_FIELDS, ...NAME_FIELDS, ...ROOM_PURPOSE_FIELDS, ...LEVEL_FIELDS]
    .filter((field) => !requested.has(field));
  const supplement = needsRoomNumbers && olderFields.length && set.source === 'tangl'
    && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(set.version_id)
    ? await loadSupplement(set, olderFields)
    : new Map();
  const knownBuildings = [...new Set(rows.map(({ row, data }) => text(row.building || data[BUILDING_FIELD])).filter(Boolean))];
  const defaultBuilding = knownBuildings.length === 1 ? knownBuildings[0] : text(set.model_name) || set.version_id;
  const items = rows.map(({ row, category, data }) => {
    const extra = supplement.get(text(row.guid).toLowerCase());
    if (extra) data = { ...extra, ...data };
    const level = text(first(data, LEVEL_FIELDS));
    const top = planNumber(data['Boundings.Top']);
    const bottom = planNumber(data['Boundings.Bottom']);
    const boundsHeight = top !== null && bottom !== null && top > bottom ? top - bottom : null;
    const room = category === 'Помещение' ? roomNameAndNumber(row, data) : null;
    const doorRoomType = category === 'Дверь' ? planDoorRoomType(data) : null;
    return {
      setId: set.set_id, versionId: set.version_id, elNum: row.el_num, guid: row.guid,
      elementId: `${set.version_id}:${row.revit_id || row.guid}`,
      tanglGuid: row.element_guid || row.guid, category,
      building: text(row.building || data[BUILDING_FIELD]) || defaultBuilding,
      floor: floorText(row.floor || data[FLOOR_FIELD] || level), level,
      name: room?.name || row.name,
      department: text(first(data, ROOM_PURPOSE_FIELDS)), number: room?.number || '',
      area: planNumber(first(data, AREA_FIELDS)),
      ...(category === 'Дверь' ? {
        doorRoomType,
        doorType: doorRoomType || text(row.type),
        doorWidth: planDimension(data, WIDTH_FIELDS),
        doorHeight: planDimension(data, HEIGHT_FIELDS) ?? boundsHeight,
        doorLength: planDimension(data, LENGTH_FIELDS),
      } : {}),
      ...(category === 'Стена' ? {
        wallCode: planText(data, WALL_CODE_FIELDS),
        wallDescription: planText(data, WALL_DESCRIPTION_FIELDS),
        wallHeight: planDimension(data, WALL_HEIGHT_FIELDS) ?? boundsHeight,
        wallWidth: planDimension(data, WALL_WIDTH_FIELDS),
      } : {}),
    };
  });
  return { setId: set.set_id, versionId: set.version_id, modelName: set.model_name, items };
}

export async function getSnapshotPlanData(sets) {
  const query = getDb().prepare(`
    SELECT el_num, element_guid, guid, revit_id, name, type, category, building, floor, data_json FROM elements
    WHERE set_id = ? AND COALESCE(is_ref, 0) = 0 AND el_num IS NOT NULL
  `);
  const models = await Promise.all(sets.map((set) => readModel(set, query)));
  const rows = models.flatMap((model) => model.items);
  const warnings = rows.some((row) => row.category === 'Помещение' && !row.number)
    ? ['Для части помещений в данных модели нет номера. Такие помещения отображаются в перечне без номера.']
    : [];
  return { ...indexPlanRows(rows, warnings), models };
}
