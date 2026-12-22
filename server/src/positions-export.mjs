// Экспорт конструктора позиций отчёта в двух видах.
//
// 1) JSON семантической модели отчёта (`buildReportModel`): по объекту на позицию, где
//    * article — статья позиции;
//    * classification — чем элемент относится к статье: параметр «Описание по классификатору»
//      и его значения; для помещений (в Revit у них нет типа) — категория «Помещения» и
//      свойства помещения; остальные свойства условий — в properties/conditions;
//    * parameters — конкретные имена параметров, зависящих от классификации и нужных для
//      расчёта (формула + колонки). Поля классификатора сюда не смешиваются.
//    Количества элементов и данные конкретных моделей в модель не попадают.
//
// 2) XLSX «Таблица по заполнению BIM-модели» (`buildPositionsParameterTable`) — совместимый
//    формат для плагинов Revit: «Спецификации по кодам» / CodeSchedules,
//    «Валидатор параметров» / ParameterValidator.
//
// 3) XLSX семантической модели (`buildReportModelWorkbook`) — та же семантическая модель
//    отчёта, что и JSON, одной таблицей: по строке на позицию, классификация и параметры
//    расчёта — отдельными колонками.
//
// Формат первого листа xlsx для таблиц параметров BimContour:
//   Уровень | Статья затрат BIM | Категория Revit | Код по классификатору |
//   Описание по классификатору | <параметр> | <параметр> | …
// В колонках параметров — TRUE/FALSE: TRUE значит «параметр нужен этому коду».
//
// Строки xlsx берутся из фактических элементов моделей отчёта (снимок report_sets):
//   * «Категория Revit» — Category элемента (у позиции категории нет);
//   * «Код по классификатору» / «Описание по классификатору» — параметры типа
//     «Код по классификатору» / «Описание по классификатору» из данных Tangl;
//   * «Уровень» — «ПЧ»/«НЧ» по параметру «KS_Подземная часть (0 или 1)»;
//   * «Статья затрат BIM» — название позиции отчёта, которая отобрала элементы;
//     если ни одна позиция не совпала, — описание классификатора или категория;
//   * колонки параметров — поля Tangl, которые нужны позициям отчёта: колонки
//     «Поля Tangl позиции» + поля условий + поля формулы. Служебные поля
//     классификатора и поля без Revit-параметра (Boundings/Materials/Category)
//     отбрасываются: плагин ищет параметры по имени.
//
// Строка с непустым кодом — это позиция KS-таблицы (код классификатора), поэтому
// она попадает в файл даже без совпавшей статьи отчёта: в таблице должны
// загружаться позиции модели, а не «0 позиций». Галочки при этом остаются пустыми
// (ни одна статья не требует параметров у этого кода).
//
// Группировка повторяет KsTableReader/ScheduleSpecBuilder:
//   * строки с кодом группируются по коду (категории и параметры объединяются);
//   * строки без кода (например, помещения) группируются по категории и попадают
//     в файл только если их отобрала хотя бы одна позиция; имя спецификации
//     берётся из «Статья затрат BIM».
import { BASE_COLUMN_SET } from './config.mjs';
import { getDb } from './db.mjs';
import { conditionFields } from './domain/conditions.mjs';
import { formulaFields } from './domain/formula.mjs';
import { compareSort, compilePositions, getPositions } from './positions.mjs';
import { getActiveReportSets } from './reports.mjs';
import { splitFieldPath } from './seeds.mjs';
import { buildXlsx, safeFileName } from './xlsx.mjs';

const CODE_FIELD = "Pars.Тип.Pars['Код по классификатору']";
const DESCRIPTION_FIELD = "Pars.Тип.Pars['Описание по классификатору']";
const LEVEL_FIELD = "Pars['KS_Подземная часть (0 или 1)']";

const SERVICE_COLUMNS = [
  'Уровень',
  'Статья затрат BIM',
  'Категория Revit',
  'Код по классификатору',
  'Описание по классификатору',
];

/** Служебные поля классификатора: в таблице это отдельные колонки, не параметры. */
const CLASSIFIER_PARAMETER_NAMES = new Set(['Код по классификатору', 'Описание по классификатору']);

const CHECKBOX_TOKENS = new Set(['TRUE', 'FALSE', '1', '0', 'ДА', 'НЕТ', 'ИСТИНА', 'ЛОЖЬ']);
const UNDERGROUND_TOKENS = new Set(['1', 'ПЧ', 'ПОДЗЕМНАЯ', 'ПОДЗЕМНАЯ ЧАСТЬ']);
const ABOVE_GROUND_TOKENS = new Set(['0', 'НЧ', 'НАДЗЕМНАЯ', 'НАДЗЕМНАЯ ЧАСТЬ']);

const GROUP_SEPARATOR = '\u001f';

function parseJson(raw) {
  try {
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function textOf(value) {
  return value === null || value === undefined ? '' : String(value).trim();
}

function levelOf(value) {
  const text = textOf(value).toUpperCase().replace(/\s+/g, ' ');
  if (UNDERGROUND_TOKENS.has(text)) return 'ПЧ';
  if (ABOVE_GROUND_TOKENS.has(text)) return 'НЧ';
  return '';
}

function codeOf(value) {
  const text = textOf(value);
  if (!text) return '';
  return CHECKBOX_TOKENS.has(text.toUpperCase()) ? '' : text;
}

/**
 * Имя Revit-параметра из пути Tangl: `Pars.Тип.Pars['KS_Номер этажа']` → `KS_Номер этажа`.
 * Возвращает null для служебных/непараметрических полей: классификатор, базовые колонки,
 * Boundings/Materials/Level и т.п. — плагин не сможет превратить их в поле спецификации.
 */
export function parameterNameFromField(field) {
  const key = textOf(field);
  if (!key || BASE_COLUMN_SET.has(key)) return null;
  const parts = splitFieldPath(key);
  if (parts[0] !== 'Pars') return null;
  const last = parts[parts.length - 1];
  if (!last || CLASSIFIER_PARAMETER_NAMES.has(last)) return null;
  if (last === 'Тип' || last === 'Профиль') return null;
  return last;
}

/** Параметры, которые нужны одной позиции: колонки, условия и формула. */
function positionParameterNames(position) {
  const names = [];
  const seen = new Set();
  const add = (field) => {
    const name = parameterNameFromField(field);
    if (!name || seen.has(name)) return;
    seen.add(name);
    names.push(name);
  };

  for (const field of position.fields || []) add(field);
  for (const field of conditionFields(position.conditions)) add(field);
  try {
    for (const field of formulaFields(position.formula)) add(field);
  } catch {
    /* формула уже проверена нормализацией; битую просто пропускаем */
  }
  return names;
}

function groupKey(level, category, code, description) {
  return code
    ? [level, category, code, description].join(GROUP_SEPARATOR)
    : [level, category, '', ''].join(GROUP_SEPARATOR);
}

function compareGroups(a, b) {
  const aHasCode = Boolean(a.code);
  const bHasCode = Boolean(b.code);
  if (aHasCode !== bHasCode) return aHasCode ? -1 : 1;
  if (aHasCode) {
    const byCode = a.code.localeCompare(b.code, 'ru', { numeric: true, sensitivity: 'base' });
    if (byCode) return byCode;
  }
  const byCategory = (a.category || '').localeCompare(b.category || '', 'ru', { sensitivity: 'base' });
  if (byCategory) return byCategory;
  const byLevel = (a.level || '').localeCompare(b.level || '', 'ru');
  if (byLevel) return byLevel;
  return (a.description || '').localeCompare(b.description || '', 'ru', { sensitivity: 'base' });
}

/**
 * Собрать таблицу параметров по позициям отчёта и сохранённым элементам его наборов.
 *
 * @param {number|string} reportId
 * @param {object} [options]
 * @param {Array<object>|null} [options.positions] нормализованные позиции (черновик из UI);
 *   без них — сохранённый справочник отчёта
 * @returns {{
 *   reportId: number,
 *   sheetName: string,
 *   header: string[],
 *   parameterNames: string[],
 *   rows: Array<{level: string, costItem: string, category: string, code: string, description: string, checked: Set<string>, elements: number}>,
 *   summary: object
 * }}
 */
export function buildPositionsParameterTable(reportId, { positions = null } = {}) {
  const id = Number(reportId);
  const source = positions === null || positions === undefined ? getPositions(id) : positions;
  const sorted = Array.isArray(source) ? [...source].sort(compareSort) : [];
  const enabled = sorted.filter((position) => position && position.enabled !== false);
  const compiled = compilePositions(enabled);

  const namesByPosition = new Map();
  const parameterNames = [];
  const seenNames = new Set();
  for (const position of enabled) {
    const names = positionParameterNames(position);
    namesByPosition.set(position.id, names);
    for (const name of names) {
      if (seenNames.has(name)) continue;
      seenNames.add(name);
      parameterNames.push(name);
    }
  }

  const sets = getActiveReportSets(id);
  const groups = new Map();
  const matchedPositionIds = new Set();
  let elements = 0;
  let matchedElements = 0;
  let skippedWithoutCategory = 0;

  if (sets.length) {
    const db = getDb();
    const stmt = db.prepare('SELECT guid, el_num, name, category, type, data_json FROM elements WHERE set_id = ?');
    for (const set of sets) {
      for (const element of stmt.iterate(set.set_id)) {
        elements += 1;
        const data = parseJson(element.data_json);
        const category = textOf(element.category);
        if (!category) {
          skippedWithoutCategory += 1;
          continue;
        }

        const row = {
          ...data,
          Guid: element.guid,
          ElNum: element.el_num,
          Name: element.name,
          Category: category,
          Type: element.type,
        };

        const code = codeOf(data[CODE_FIELD]);
        const description = textOf(data[DESCRIPTION_FIELD]);
        const level = levelOf(data[LEVEL_FIELD]);
        const key = groupKey(level, category, code, description);
        const makeGroup = () => ({
          level,
          category,
          code,
          description,
          costItems: new Set(),
          checked: new Set(),
          elements: 0,
        });

        // Код классификатора — это и есть позиция KS-таблицы, поэтому строку
        // заводим даже без совпавшей статьи отчёта: иначе на модели без
        // русских описаний классификатора плагин получал «0 позиций».
        let group = groups.get(key);
        if (!group && code) {
          group = makeGroup();
          groups.set(key, group);
        }

        let hits = 0;
        for (const item of compiled) {
          if (!item.test(row)) continue;
          hits += 1;
          const position = item.position;
          if (!group) {
            group = makeGroup();
            groups.set(key, group);
          }
          matchedPositionIds.add(position.id);
          group.costItems.add(position.name || position.code || position.id);
          for (const name of namesByPosition.get(position.id) || []) group.checked.add(name);
        }
        if (hits) matchedElements += 1;
        if (group) group.elements += 1;
      }
    }
  }

  const rows = [...groups.values()].map((group) => {
    const costItems = [...group.costItems];
    return {
      level: group.level,
      // Для строк без кода плагин делает имя спецификации из статьи — берём первую;
      // для кодовых строк статья справочная, можно перечислить все. Если позиция
      // не совпала, остаётся описание классификатора или категория.
      costItem: group.code
        ? costItems.join('; ') || group.description || group.category
        : costItems[0] || group.description || group.category,
      category: group.category,
      code: group.code,
      description: group.description,
      checked: group.checked,
      elements: group.elements,
    };
  }).sort(compareGroups);

  return {
    reportId: id,
    sheetName: 'Общая',
    header: [...SERVICE_COLUMNS, ...parameterNames],
    parameterNames,
    rows,
    summary: {
      positions: sorted.length,
      enabledPositions: enabled.length,
      configuredPositions: compiled.filter((item) => item.configured).length,
      sets: sets.length,
      elements,
      matchedElements,
      matchedPositions: matchedPositionIds.size,
      rows: rows.length,
      parameters: parameterNames.length,
      skippedWithoutCategory,
    },
  };
}

/** Строки для записи в xlsx: первая — заголовок, дальше TRUE/FALSE в колонках параметров. */
export function tableToXlsxRows(table) {
  const parameterNames = table.parameterNames || [];
  const header = [...SERVICE_COLUMNS, ...parameterNames];
  const body = (table.rows || []).map((row) => [
    row.level,
    row.costItem,
    row.category,
    row.code,
    row.description,
    ...parameterNames.map((name) => Boolean(row.checked?.has(name))),
  ]);
  return [header, ...body];
}

export function tableColumnWidths(table) {
  return [9, 46, 22, 18, 44, ...(table.parameterNames || []).map((name) => Math.min(34, Math.max(14, String(name).length + 2)))];
}

/** Готовый .xlsx для скачивания. */
export function buildPositionsParameterWorkbook(table, reportName = '') {
  const suffix = textOf(reportName) ? ` — ${textOf(reportName)}` : '';
  return {
    buffer: buildXlsx({
      sheetName: table.sheetName,
      rows: tableToXlsxRows(table),
      columnWidths: tableColumnWidths(table),
    }),
    fileName: safeFileName(`[ KS ] Таблица по заполнению BIM-модели${suffix}.xlsx`),
  };
}

/**
 * Имя поля для семантической модели отчёта. Для параметров Tangl — имя параметра
 * (`Pars.Тип.Pars['KS_Номер этажа']` → `KS_Номер этажа`), для базовых колонок —
 * человекочитаемое имя, для вложенных путей (`Boundings.Top`, `Materials.0.Volume`) —
 * полный путь: это тоже входные данные формулы, пусть и не Revit-параметр.
 */
function reportFieldName(field) {
  const key = textOf(field);
  if (!key) return '';
  if (key === 'Category') return 'Категория Revit';
  if (key === 'Name') return 'Имя';
  if (key === 'Type') return 'Тип';
  const name = parameterNameFromField(key);
  if (name) return name;
  const parts = splitFieldPath(key);
  if (parts[0] !== 'Pars') return key;
  return parts[parts.length - 1] || key;
}

function uniquePush(list, value) {
  const text = textOf(value);
  if (text && !list.includes(text)) list.push(text);
}

function conditionLeafValues(leaf) {
  const values = Array.isArray(leaf?.value) ? leaf.value : [leaf?.value];
  return values.map((value) => textOf(value)).filter(Boolean);
}

function walkConditionLeaves(node, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node.children)) {
    for (const child of node.children) walkConditionLeaves(child, out);
    return out;
  }
  if (node.field) out.push(node);
  return out;
}

/** Как позиция собирает элементы: описание по классификатору, категории, все условия. */
function buildClassification(position) {
  const leaves = walkConditionLeaves(position.conditions, []);
  const values = [];
  const categories = [];
  const properties = [];
  let hasDescription = false;
  let isRoom = false;

  for (const leaf of leaves) {
    const name = reportFieldName(leaf.field);
    const lastSegment = splitFieldPath(leaf.field).at(-1) || '';
    properties.push({
      name,
      field: leaf.field,
      operator: leaf.operator,
      value: leaf.value,
    });
    if (lastSegment === 'Описание по классификатору') {
      hasDescription = true;
      for (const value of conditionLeafValues(leaf)) uniquePush(values, value);
    }
    if (leaf.field === 'Category' || name === 'Категория Revit') {
      for (const value of conditionLeafValues(leaf)) {
        uniquePush(categories, value);
        if (value.trim().toLocaleLowerCase('ru') === 'помещения') isRoom = true;
      }
    }
  }

  // Помещения — исключение: в Revit у них нет типа, поэтому «Описание по
  // классификатору» не работает; отбор идёт по категории и параметрам помещения.
  const method = isRoom ? 'category' : hasDescription ? 'classifierDescription' : 'properties';
  const byDescription = method === 'classifierDescription';
  const classification = {
    method,
    parameter: byDescription ? 'Описание по классификатору' : null,
    field: byDescription ? DESCRIPTION_FIELD : null,
    values,
    categories,
    properties,
    conditions: position.conditions || { op: 'and', children: [] },
  };
  if (isRoom) {
    classification.note = 'В Revit у помещений нет типа: классификация по категории «Помещения» и параметрам помещения.';
  }
  return classification;
}

/** Параметры, нужные позиции: формула расчёта и колонки «Элементов статьи». */
function buildPositionParameters(position) {
  let formula = [];
  try {
    formula = formulaFields(position.formula);
  } catch {
    formula = [];
  }

  const calculation = [];
  const columns = [];
  for (const field of formula) {
    const name = parameterNameFromField(field);
    if (name) uniquePush(calculation, name);
  }
  for (const field of position.fields || []) {
    const name = parameterNameFromField(field);
    if (name) uniquePush(columns, name);
  }

  const required = [];
  for (const name of [...calculation, ...columns]) uniquePush(required, name);

  return {
    required,
    calculation,
    columns,
    // Сырые поля формулы оставляем для трассировки: там бывают не параметры,
    // а вычисляемые пути (Boundings.Top, Materials.0.Volume, Category).
    formulaFields: [...new Set(formula.map((field) => textOf(field)).filter(Boolean))],
  };
}

function buildPositionModel(position) {
  return {
    code: textOf(position.code),
    article: textOf(position.name),
    group: textOf(position.group),
    sheet: textOf(position.sheet) || 'general',
    path: Array.isArray(position.path) ? position.path.map((part) => textOf(part)) : [],
    enabled: position.enabled !== false,
    unit: textOf(position.unit),
    measure: textOf(position.measure),
    formula: textOf(position.formula),
    classification: buildClassification(position),
    parameters: buildPositionParameters(position),
  };
}

/**
 * Семантическая модель отчёта: статьи позиций, правила классификации (описание по
 * классификатору, категории и другие свойства условий) и конкретные имена параметров,
 * нужных для расчёта. Не зависит от моделей и элементов снимка — только от позиций.
 */
export function buildReportModel(reportId, { positions = null } = {}) {
  const id = Number(reportId);
  const source = positions === null || positions === undefined ? getPositions(id) : positions;
  const sorted = Array.isArray(source) ? [...source].sort(compareSort) : [];
  const positionsModel = sorted.map(buildPositionModel);

  const parameters = [];
  const classificationParameters = [];
  for (const position of positionsModel) {
    if (!position.enabled) continue;
    for (const name of position.parameters.required) uniquePush(parameters, name);
    if (position.classification.parameter) uniquePush(classificationParameters, position.classification.parameter);
  }

  const notes = [];
  if (positionsModel.some((position) => position.classification.method === 'category')) {
    notes.push('Помещения — исключение: в Revit у них нет типа, поэтому классификация идёт по категории «Помещения» и параметрам помещения, а не по описанию классификатора.');
  }

  return {
    format: 'bimcontour-bi/report-model',
    version: 1,
    generatedAt: new Date().toISOString(),
    report: {
      id: Number.isInteger(id) && id > 0 ? id : null,
      name: null,
    },
    summary: {
      positions: positionsModel.length,
      enabled: positionsModel.filter((position) => position.enabled).length,
      parameters: parameters.length,
      classificationParameters: classificationParameters.length,
    },
    // Отдельно: чем классифицируем элемент, и отдельно: что нужно для расчёта.
    classificationParameters,
    parameters,
    ...(notes.length ? { notes } : {}),
    positions: positionsModel,
  };
}

/** Готовый JSON-файл семантической модели отчёта. */
export function buildReportModelFile(reportId, { positions = null, reportName = '' } = {}) {
  const payload = buildReportModel(reportId, { positions });
  payload.report.name = textOf(reportName) || null;
  const suffix = textOf(reportName) ? ` — ${textOf(reportName)}` : '';
  return {
    body: `${JSON.stringify(payload, null, 2)}\n`,
    payload,
    fileName: safeFileName(`Семантическая модель отчёта${suffix}.json`),
    positions: payload.summary.positions,
    parameters: payload.summary.parameters,
  };
}

/** Колонки xlsx семантической модели: позиция, классификация и параметры расчёта. */
const SEMANTIC_MODEL_COLUMNS = [
  'Код',
  'Статья',
  'Группа',
  'Лист',
  'Включена',
  'Ед. изм.',
  'Измерение',
  'Формула',
  'Метод классификации',
  'Параметр классификации',
  'Значения классификатора',
  'Категории',
  'Свойства условий',
  'Условия (JSON)',
  'Примечание классификации',
  'Параметры расчёта',
  'Параметры колонок',
  'Обязательные параметры',
  'Поля формулы',
  'Путь',
];

function joinTextList(values, separator = '; ') {
  return (Array.isArray(values) ? values : [])
    .map((value) => textOf(value))
    .filter(Boolean)
    .join(separator);
}

/** Свойство классификации одной ячейкой: «Имя оператор значение». */
function classificationPropertyText(property) {
  const name = textOf(property?.name) || textOf(property?.field);
  const operator = textOf(property?.operator);
  const values = Array.isArray(property?.value) ? property.value : [property?.value];
  const value = values.map((item) => textOf(item)).filter(Boolean).join(' | ');
  return [name, operator, value].filter(Boolean).join(' ');
}

function semanticModelRow(position) {
  const classification = position.classification || {};
  const parameters = position.parameters || {};
  return [
    position.code,
    position.article,
    position.group,
    position.sheet,
    Boolean(position.enabled),
    position.unit,
    position.measure,
    position.formula,
    classification.method || '',
    classification.parameter || '',
    joinTextList(classification.values),
    joinTextList(classification.categories),
    (classification.properties || []).map(classificationPropertyText).filter(Boolean).join('; '),
    JSON.stringify(classification.conditions || { op: 'and', children: [] }),
    classification.note || '',
    joinTextList(parameters.calculation, ', '),
    joinTextList(parameters.columns, ', '),
    joinTextList(parameters.required, ', '),
    joinTextList(parameters.formulaFields, '; '),
    joinTextList(position.path, ' / '),
  ];
}

/** Строки xlsx семантической модели: первая — заголовки, дальше по строке на позицию. */
export function semanticModelToXlsxRows(model) {
  return [SEMANTIC_MODEL_COLUMNS, ...(model?.positions || []).map(semanticModelRow)];
}

/** Готовый .xlsx семантической модели отчёта (позиции, классификация и параметры). */
export function buildReportModelWorkbook(reportId, { positions = null, reportName = '' } = {}) {
  const payload = buildReportModel(reportId, { positions });
  payload.report.name = textOf(reportName) || null;
  const suffix = textOf(reportName) ? ` — ${textOf(reportName)}` : '';
  return {
    buffer: buildXlsx({
      sheetName: 'Семантическая модель',
      rows: semanticModelToXlsxRows(payload),
      columnWidths: [14, 42, 26, 12, 10, 10, 14, 34, 22, 24, 42, 22, 52, 52, 40, 34, 34, 34, 42, 44],
    }),
    fileName: safeFileName(`Семантическая модель отчёта${suffix}.xlsx`),
    positions: payload.summary.positions,
    parameters: payload.summary.parameters,
    summary: payload.summary,
  };
}
