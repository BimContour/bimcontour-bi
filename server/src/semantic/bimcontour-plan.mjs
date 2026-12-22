import { meshSection } from '../../../shared/plan-section.mjs';
import { layoutPlan } from '../../../shared/plan-layout.mjs';
import { BUILDING_FIELD, FLOOR_FIELD } from '../config.mjs';
import { ApiError } from '../errors.mjs';
import { fetchTable, getGeometry } from '../sources/bimcontour.mjs';
import {
  DOOR_TYPE_FIELDS, HEIGHT_FIELDS, LENGTH_FIELDS, ROOM_PURPOSE_FIELDS, WALL_CODE_FIELDS, WALL_DESCRIPTION_FIELDS,
  WALL_HEIGHT_FIELDS, WALL_WIDTH_FIELDS, WIDTH_FIELDS, floorText, indexPlanRows, planDimension, planDoorRoomType,
  planNumber, planText,
} from './model-plan-data.mjs';

const CATEGORIES = { room: 'Помещение', door: 'Дверь', wall: 'Стена', window: 'Окно', column: 'Колонна' };
const LEGACY_CATEGORIES = new Map([
  ['помещения', 'room'], ['rooms', 'room'], ['двери', 'door'], ['doors', 'door'],
  ['стены', 'wall'], ['walls', 'wall'], ['окна', 'window'], ['windows', 'window'],
  ['колонны', 'column'], ['columns', 'column'], ['несущие колонны', 'column'],
  ['structural columns', 'column'],
]);
const FIELDS = [
  BUILDING_FIELD, FLOOR_FIELD, 'Pars.KS_Номер корпуса', 'Pars.KS_Номер этажа',
  'Pars.Уровень.Name', 'Pars.Level.Name', 'Pars.Базовый уровень.Name', 'Pars.Base Constraint.Name',
  'Plan.Kind', 'Plan.Level', 'Plan.Elevation', 'Plan.RoomBoundary', 'Plan.RoomNumber',
  'Plan.RoomName', 'Plan.RoomDepartment', 'Plan.RoomArea', 'Plan.DoorWidth', 'Plan.DoorHeight',
  'Plan.DoorLength', 'Plan.WallHeight', 'Plan.WallWidth', 'Plan.GridCurves',
  ...ROOM_PURPOSE_FIELDS, ...WALL_DESCRIPTION_FIELDS, ...WALL_CODE_FIELDS, ...WALL_HEIGHT_FIELDS, ...WALL_WIDTH_FIELDS,
  ...LENGTH_FIELDS, ...DOOR_TYPE_FIELDS,
];
const text = (value) => String(value ?? '').trim();
const buildingFor = (row) => text(row[BUILDING_FIELD]) || text(row['Pars.KS_Номер корпуса']);
const floorFor = (row) => floorText(text(row[FLOOR_FIELD]) || text(row['Pars.KS_Номер этажа']));
const levelFor = (row) => text(row['Plan.Level'] || row['Pars.Уровень.Name'] || row['Pars.Level.Name']
  || row['Pars.Базовый уровень.Name'] || row['Pars.Base Constraint.Name']);

const tables = new Map();
function versionTable(versionId) {
  const cached = tables.get(versionId);
  if (cached) {
    tables.delete(versionId);
    tables.set(versionId, cached);
    return cached;
  }
  // Storage version IDs identify immutable exports. Share concurrent reads of the same version.
  const pending = fetchTable(versionId, FIELDS).then(({ rows }) => rows).catch((error) => {
    if (tables.get(versionId) === pending) tables.delete(versionId);
    throw error;
  });
  tables.set(versionId, pending);
  if (tables.size > 12) tables.delete(tables.keys().next().value);
  return pending;
}

function storageError(error) {
  return new ApiError(503, 'bimcontour_plan_unavailable', `Не удалось получить данные плана из BimContour Storage: ${error.message}`);
}

export async function getBimContourViewerLevels(versionId) {
  const rows = await versionTable(versionId);
  const levels = new Map();
  for (const row of rows) {
    const name = levelFor(row);
    const elevation = planNumber(row['Plan.Elevation']);
    if (!name || elevation === null) continue;
    levels.set(JSON.stringify([name, elevation]), { name, elevation });
  }
  return [...levels.values()].sort((a, b) => a.elevation - b.elevation || a.name.localeCompare(b.name, 'ru'));
}

export async function getBimContourPlanData(sets) {
  const versions = new Map(sets.map((set) => [set.version_id, set]));
  const rows = [];
  const axes = [];
  try {
    for (const [versionId, set] of versions) {
      const source = await versionTable(versionId);
      const buildings = new Set(source.map(buildingFor).filter(Boolean));
      const defaultBuilding = buildings.size === 1 ? [...buildings][0] : text(set.model_name) || versionId;
      const floorByLevel = new Map();
      for (const row of source) {
        const level = levelFor(row);
        const floor = floorFor(row);
        if (!level || !floor || floor === '—') continue;
        const key = JSON.stringify([buildingFor(row) || defaultBuilding, level]);
        if (!floorByLevel.has(key)) floorByLevel.set(key, floor);
        else if (floorByLevel.get(key) !== floor) floorByLevel.set(key, null);
      }
      for (const row of source) {
        const kind = text(row['Plan.Kind']) || LEGACY_CATEGORIES.get(text(row.Category).toLowerCase());
        if (kind === 'grid') {
          const level = levelFor(row);
          for (const building of buildingFor(row) ? [buildingFor(row)] : buildings.size ? buildings : [defaultBuilding]) {
            const floor = level ? floorByLevel.get(JSON.stringify([building, level])) || floorText(level) : null;
            for (const points of decodePaths(text(row['Plan.GridCurves']), 2)) {
              axes.push({ versionId, building, floor, name: text(row.Name), points });
            }
          }
          continue;
        }
        const category = Object.hasOwn(CATEGORIES, kind) ? CATEGORIES[kind] : null;
        if (!category || !row.Guid) continue;
        const level = levelFor(row);
        const building = buildingFor(row) || defaultBuilding;
        const explicitFloor = floorFor(row);
        const floor = explicitFloor && explicitFloor !== '—'
          ? explicitFloor : floorByLevel.get(JSON.stringify([building, level])) || floorText(level);
        const doorRoomType = kind === 'door' ? planDoorRoomType(row) : null;
        rows.push({
          kind, category, versionId, guid: String(row.Guid).toLowerCase(),
          setId: set.set_id, elNum: planNumber(row.ElNum),
          elementId: `${versionId}:${row.Id || row.Guid}`,
          tanglGuid: String(row.ElementGuid || row.Guid).toLowerCase(),
          building, floor, level, elevation: planNumber(row['Plan.Elevation']),
          roomBoundary: text(row['Plan.RoomBoundary']),
          number: text(row['Plan.RoomNumber']), name: text(row['Plan.RoomName'] || row.Name),
          department: [...ROOM_PURPOSE_FIELDS, 'Plan.RoomDepartment'].map((field) => text(row[field]))
            .find((value) => value && value !== '—' && value !== '-') || '',
          area: planNumber(row['Plan.RoomArea']),
          ...(kind === 'door' ? {
            doorRoomType,
            doorType: doorRoomType || text(row.Type),
            doorWidth: planDimension(row, ['Plan.DoorWidth', ...WIDTH_FIELDS]),
            doorHeight: planDimension(row, ['Plan.DoorHeight', ...HEIGHT_FIELDS]),
            doorLength: planDimension(row, ['Plan.DoorLength', ...LENGTH_FIELDS]),
          } : {}),
          ...(kind === 'wall' ? {
            wallCode: planText(row, WALL_CODE_FIELDS),
            wallDescription: planText(row, WALL_DESCRIPTION_FIELDS),
            wallHeight: planDimension(row, ['Plan.WallHeight', ...WALL_HEIGHT_FIELDS]),
            wallWidth: planDimension(row, ['Plan.WallWidth', ...WALL_WIDTH_FIELDS]),
          } : {}),
        });
      }
    }
  } catch (error) {
    throw storageError(error);
  }
  const warnings = [];
  if (!versions.size) warnings.push('Добавьте и выберите синхронизированную модель BimContour в отчёте.');
  else if (!rows.some((row) => row.floor && row.floor !== '—')) {
    warnings.push('В выбранных моделях BimContour отсутствуют уровни элементов плана. Обновите выгрузку из Revit.');
  } else if (!rows.some((row) => row.roomBoundary)) {
    warnings.push('В выбранных моделях BimContour отсутствуют контуры помещений. Обновите выгрузку из Revit.');
  }
  return { ...indexPlanRows(rows, warnings), axes };
}

function decodePaths(textValue, minPoints) {
  return textValue.split('|').filter(Boolean).map((path) => path.split(';').map((point) => point.split(',').map(Number)))
    .filter((path) => path.length >= minPoints && path.every((point) => point.length === 2 && point.every(Number.isFinite)));
}

function geometrySection(geometry, height, ownFloor) {
  const positions = geometry.positions;
  const hasMesh = Array.isArray(positions) && positions.length >= 9;
  let low = Infinity;
  let high = -Infinity;
  if (hasMesh) {
    for (let i = 2; i < positions.length; i += 3) {
      low = Math.min(low, positions[i]);
      high = Math.max(high, positions[i]);
    }
  } else {
    low = geometry.bounds?.min?.[2];
    high = geometry.bounds?.max?.[2];
  }
  if (!Number.isFinite(low) || !Number.isFinite(high) || low > high) return null;
  const cut = height ?? (ownFloor ? Math.min(low + 1.2, (low + high) / 2) : null);
  if (cut === null || cut < low || cut > high) return null;
  const heightMm = (high - low) * 1000;
  if (hasMesh) return { paths: meshSection(positions, geometry.indices, cut), heightMm };
  const { min, max } = geometry.bounds;
  const points = [[min[0], min[1]], [max[0], min[1]], [max[0], max[1]], [min[0], max[1]]];
  return { paths: [{ points, closed: true }], heightMm };
}

export async function buildBimContourSection(data, entry) {
  const plotted = [];
  const warnings = [...data.warnings];
  let boxes = false;
  let estimatedCut = false;
  const heights = new Map();
  const selectedVersions = new Set(entry.items.map((row) => row.versionId));
  for (const row of entry.items) {
    if (row.roomBoundary) {
      const paths = decodePaths(row.roomBoundary, 3).map((points) => ({ points, closed: true }));
      if (paths.length) plotted.push({ row, paths });
    }
    if (row.elevation !== null && !heights.has(row.versionId)) heights.set(row.versionId, row.elevation + 1.20001);
  }
  try {
    for (const versionId of selectedVersions) {
      const candidates = new Map(data.rows.filter((row) => row.versionId === versionId && row.building === entry.building
        && row.kind !== 'room' && (row.floor === entry.floor || row.kind === 'wall' || row.kind === 'column'))
        .map((row) => [row.guid, row]));
      if (!candidates.size) continue;
      let offset = 0;
      for (;;) {
        const { items, total } = await getGeometry(versionId, { offset, limit: 250 });
        for (const geometry of items) {
          const row = candidates.get(text(geometry.guid).toLowerCase());
          if (!row) continue;
          const height = heights.get(versionId) ?? null;
          const section = geometrySection(geometry, height, row.floor === entry.floor);
          if (!section?.paths.length) continue;
          const { paths, heightMm } = section;
          boxes ||= !geometry.positions?.length;
          estimatedCut ||= height === null;
          plotted.push({ row: {
            ...row,
            ...(heightMm > 0 && row.kind === 'wall' && !row.wallHeight ? { wallHeight: heightMm } : {}),
            ...(heightMm > 0 && row.kind === 'door' && !row.doorHeight ? { doorHeight: heightMm } : {}),
            open: paths.some((path) => !path.closed),
          }, paths });
        }
        offset += items.length;
        if (!items.length || offset >= total) break;
      }
    }
  } catch (error) {
    throw storageError(error);
  }
  if (boxes) warnings.push('Часть элементов показана по габаритным боксам.');
  if (estimatedCut) warnings.push('В старой выгрузке отсутствуют отметки уровней. Высота среза оценена по геометрии элементов.');
  if (!plotted.length) {
    warnings.push('В выгрузке BimContour нет геометрии на выбранном уровне.');
    return { ...entry, items: [], width: 0, height: 0, warnings };
  }
  const axes = data.axes.filter((axis) => axis.building === entry.building && (!axis.floor || axis.floor === entry.floor));
  return { ...entry, ...layoutPlan(plotted, axes), warnings };
}
