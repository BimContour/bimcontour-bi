import { BUILDING_FIELD, FLOOR_FIELD } from '../config.mjs';
import { ApiError } from '../errors.mjs';
import { fetchTable, getGeometry } from '../sources/bimcontour.mjs';
import { floorText, indexPlanRows, parseCsvNumber } from './revit-csv.mjs';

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
  'Pars.Ширина', 'Pars.Тип.Pars.Ширина', 'Pars.Высота', 'Pars.Тип.Pars.Высота',
  'Pars.Width', 'Pars.Тип.Pars.Width', 'Pars.Height', 'Pars.Тип.Pars.Height',
  "Pars['KS_Тип помещения']", 'Pars.KS_Тип помещения',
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

export async function getBimContourPlanData(sets) {
  const versions = new Map(sets.map((set) => [set.version_id, set]));
  const rows = [];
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
        const category = Object.hasOwn(CATEGORIES, kind) ? CATEGORIES[kind] : null;
        if (!category || !row.Guid) continue;
        const level = levelFor(row);
        const building = buildingFor(row) || defaultBuilding;
        const explicitFloor = floorFor(row);
        const floor = explicitFloor && explicitFloor !== '—'
          ? explicitFloor : floorByLevel.get(JSON.stringify([building, level])) || floorText(level);
        rows.push({
          kind, category, versionId, guid: String(row.Guid).toLowerCase(),
          elementId: `${versionId}:${row.Id || row.Guid}`,
          tanglGuid: String(row.ElementGuid || row.Guid).toLowerCase(),
          building, floor, elevation: parseCsvNumber(row['Plan.Elevation']),
          roomBoundary: text(row['Plan.RoomBoundary']),
          number: text(row['Plan.RoomNumber']), name: text(row['Plan.RoomName'] || row.Name),
          department: text(row['Plan.RoomDepartment']), area: parseCsvNumber(row['Plan.RoomArea']),
          doorType: text(row["Pars['KS_Тип помещения']"] || row['Pars.KS_Тип помещения'] || row.Type),
          doorWidth: parseCsvNumber(row['Plan.DoorWidth'] ?? row['Pars.Ширина'] ?? row['Pars.Тип.Pars.Ширина']
            ?? row['Pars.Width'] ?? row['Pars.Тип.Pars.Width']),
          doorHeight: parseCsvNumber(row['Plan.DoorHeight'] ?? row['Pars.Высота'] ?? row['Pars.Тип.Pars.Высота']
            ?? row['Pars.Height'] ?? row['Pars.Тип.Pars.Height']),
          path: '', viewBoxW: null, viewBoxH: null,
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
  const data = indexPlanRows(rows, warnings);
  // The same element can occur in two selected versions. Door matches are version-local.
  data.doorsByGuid = new Map(data.doorRows.map((row) => [`${row.versionId}:${row.tanglGuid}`, row]));
  return { ...data, native: true };
}

export function bimContourFloors(data, compareBuilding, compareFloor) {
  return [...data.plan.values()].filter(({ floor }) => floor !== '—').map(({ building, floor }) => {
    const doors = data.floorsDoors.get(building)?.get(floor)?.doors ?? 0;
    const rooms = data.floorsRooms.get(building)?.get(floor) ?? { rooms: 0, area: 0 };
    return { building, floor, doors, ...rooms, label: /^-?\d+(?:\.\d+)?$/.test(floor) ? `Этаж ${floor}` : floor };
  }).sort((a, b) => compareBuilding(a.building, b.building) || compareFloor(a.floor, b.floor));
}

function decodeBoundary(textValue) {
  return textValue.split('|').filter(Boolean).map((loop) => loop.split(';').map((point) => point.split(',').map(Number)))
    .filter((loop) => loop.length >= 3 && loop.every((point) => point.length === 2 && point.every(Number.isFinite)))
    .map((points) => ({ points, closed: true }));
}

// Stitch triangle/plane intersections on a 0.1 mm grid. This also handles the
// unindexed triangle lists exported by Revit and retains openings as separate loops.
function meshSection(positions, indices, height) {
  const nodes = new Map();
  const edges = new Map();
  const pointKey = (point) => point.map((n) => Math.round(n * 10_000)).join(',');
  function addSegment(a, b) {
    const start = pointKey(a);
    const end = pointKey(b);
    if (start === end) return;
    const key = start < end ? `${start}|${end}` : `${end}|${start}`;
    if (edges.has(key)) return;
    const edge = { start, end, used: false };
    edges.set(key, edge);
    for (const [id, point] of [[start, a], [end, b]]) {
      if (!nodes.has(id)) nodes.set(id, { point, edges: [] });
      nodes.get(id).edges.push(edge);
    }
  }
  const count = indices?.length || positions.length / 3;
  for (let i = 0; i + 2 < count; i += 3) {
    const triangle = [0, 1, 2].map((j) => 3 * (indices?.length ? indices[i + j] : i + j));
    const intersections = [];
    for (let j = 0; j < 3; j++) {
      const a = triangle[j];
      const b = triangle[(j + 1) % 3];
      const za = positions[a + 2];
      const zb = positions[b + 2];
      if ((za < height) === (zb < height)) continue;
      const ratio = (height - za) / (zb - za);
      const point = [positions[a] + ratio * (positions[b] - positions[a]),
        positions[a + 1] + ratio * (positions[b + 1] - positions[a + 1])];
      if (point.every(Number.isFinite)) intersections.push(point);
    }
    if (intersections.length === 2) addSegment(...intersections);
  }
  const paths = [];
  function follow(start) {
    const points = [nodes.get(start).point];
    let node = start;
    let next;
    while ((next = nodes.get(node).edges.find((edge) => !edge.used))) {
      next.used = true;
      node = next.start === node ? next.end : next.start;
      if (node === start) break;
      points.push(nodes.get(node).point);
    }
    const closed = node === start;
    if (points.length >= (closed ? 3 : 2)) paths.push({ points, closed });
  }
  for (const [key, node] of nodes) {
    if (node.edges.length === 1) follow(key);
  }
  for (const edge of edges.values()) {
    if (!edge.used) follow(edge.start);
  }
  return paths;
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
  if (!Number.isFinite(low) || !Number.isFinite(high) || low > high) return [];
  const cut = height ?? (ownFloor ? Math.min(low + 1.2, (low + high) / 2) : null);
  if (cut === null || cut < low || cut > high) return [];
  if (hasMesh) return meshSection(positions, geometry.indices, cut);
  const { min, max } = geometry.bounds;
  return [{ points: [[min[0], min[1]], [max[0], min[1]], [max[0], max[1]], [min[0], max[1]]], closed: true }];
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
      const paths = decodeBoundary(row.roomBoundary);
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
          const paths = geometrySection(geometry, height, row.floor === entry.floor);
          if (!paths.length) continue;
          boxes ||= !geometry.positions?.length;
          estimatedCut ||= height === null;
          plotted.push({ row, paths });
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
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const { paths } of plotted) {
    for (const { points } of paths) {
      for (const [x, y] of points) {
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
      }
    }
  }
  const scale = 100; // Convert metres to SVG centimetres and invert the vertical axis below.
  const items = plotted.map(({ row, paths }) => ({
    ...row,
    open: paths.some((path) => !path.closed),
    path: paths.map(({ points, closed }) => points.map(([x, y], i) =>
      `${i ? 'L' : 'M'}${((x - minX) * scale).toFixed(2)},${((maxY - y) * scale).toFixed(2)}`
    ).join(' ') + (closed ? ' Z' : '')).join(' '),
  }));
  return { ...entry, items, width: Math.max(1, (maxX - minX) * scale),
    height: Math.max(1, (maxY - minY) * scale), warnings };
}
