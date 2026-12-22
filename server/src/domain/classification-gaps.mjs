// Элементы, которым не хватает параметров классификации.
//
// Классификация элемента (описание по классификатору + свойства позиции) назначает
// ему статью — позицию отчёта. Если «Описание по классификатору» заполнено валидным
// значением, но другого обязательного для классификации параметра нет (например,
// `Pars['KS_Подземная часть (0 или 1)']`), элемент не попадает ни в одну статью и
// теряется среди «Элементов без статьи». Такие элементы показываются отдельной
// синтетической строкой матрицы «Не хватает параметров классификации».
//
// Правило «почти подошёл»: позиция не сработала только потому, что пуст (или не
// числовой там, где ждут 0/1) один из классификационных параметров её условий, при
// этом описание по классификатору уже совпало со значением позиции. Это трёхзначная
// логика условий: yes / no / maybe, где maybe — лист на пустом классификационном
// параметре.

import { evaluateConditionTree } from './conditions.mjs';
import { toNumberValue } from './formula.mjs';

/** Синтетическая строка матрицы «Не хватает параметров классификации». */
export const CLASSIFICATION_GAP_PATH_ID = '__classification_gap__';
export const CLASSIFICATION_GAP_LABEL = 'Не хватает параметров классификации';
export const CLASSIFICATION_GAP_HINT =
  'Элементы с заполненным «Описанием по классификатору», у которых не хватает другого параметра классификации: без него они не попадают ни в одну статью';

/** Виртуальная колонка «Элементов статьи»: каких параметров не хватает. */
export const CLASSIFICATION_GAP_COLUMN_KEY = 'classificationGap';
export const CLASSIFICATION_GAP_COLUMN_LABEL = 'Не хватает';

/** Канонический параметр классификации. */
export const DESCRIPTION_FIELD = "Pars.Тип.Pars['Описание по классификатору']";
export const CLASSIFIER_CODE_FIELD = "Pars.Тип.Pars['Код по классификатору']";

/**
 * Параметры, которые относятся к классификации элемента (а не к расчёту объёма).
 * Только для них пустое значение трактуется как «не хватает параметра».
 */
export const CLASSIFICATION_FIELDS = [
  'Category',
  DESCRIPTION_FIELD,
  CLASSIFIER_CODE_FIELD,
  'Pars.KS_Описание',
  'Pars.KS_Назначение',
  "Pars['KS_Подземная часть (0 или 1)']",
  "Pars['KS_Тип помещения']",
];

const CLASSIFICATION_FIELD_SET = new Set(CLASSIFICATION_FIELDS);

/** Операторы, при которых заполнение параметра может сделать условие истинным. */
const FILLABLE_OPERATORS = new Set([
  'eq', 'in', 'contains', 'startsWith', 'endsWith',
  'gt', 'gte', 'lt', 'lte', 'between',
]);

/** Операторы сравнения с конкретным числом/диапазоном: нечисловое значение — «не заполнено». */
const NUMERIC_OPERATORS = new Set(['eq', 'in', 'gt', 'gte', 'lt', 'lte', 'between']);

function textOf(value) {
  if (value === null || value === undefined || typeof value === 'object') return '';
  return String(value).trim();
}

function isBlank(value) {
  return textOf(value) === '';
}

function expectsNumber(leaf) {
  const values = Array.isArray(leaf.value) ? leaf.value : [leaf.value];
  if (!values.length) return false;
  return values.every((value) => toNumberValue(value) !== null);
}

/**
 * Параметр считается отсутствующим, если он пуст. Для полей, где условие ждёт
 * 0/1 (например «Подземная часть»), нечисловая строка («ПЧ», «да») — тоже не
 * значение: без числа элемент не классифицируется.
 */
function isMissingValue(raw, leaf) {
  if (isBlank(raw)) return true;
  if (NUMERIC_OPERATORS.has(leaf.operator) && expectsNumber(leaf) && toNumberValue(raw) === null) return true;
  return false;
}

/** Есть ли у элемента заполненное «Описание по классификатору». */
export function hasClassifierDescription(row) {
  return !isBlank(row?.[DESCRIPTION_FIELD]);
}

/**
 * Значения «Описания по классификатору», по которым позиция отбирает элементы
 * (листья eq/in). Пустой массив — позиция не ограничивает описание явным списком.
 */
export function descriptionValuesOf(tree) {
  const values = new Set();
  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node.children)) {
      node.children.forEach(walk);
      return;
    }
    if (node.field !== DESCRIPTION_FIELD) return;
    if (node.operator !== 'eq' && node.operator !== 'in') return;
    const list = Array.isArray(node.value) ? node.value : [node.value];
    for (const value of list) {
      const text = textOf(value);
      if (text) values.add(text);
    }
  };
  walk(tree);
  return [...values];
}

/**
 * Трёхзначная оценка дерева условий:
 *   yes   — условие выполнено;
 *   no    — не выполнено, и заполнение классификационных параметров не поможет;
 *   maybe — не выполнено только из-за пустых классификационных параметров.
 * `fields` — каких параметров не хватает, `descriptionMatched` — совпало ли
 * «Описание по классификатору» с условием позиции.
 */
function evaluateGapNode(node, row) {
  const none = { state: 'no', fields: new Set(), descriptionMatched: false };
  if (!node || typeof node !== 'object') return none;
  if (Array.isArray(node.children)) {
    if (!node.children.length) {
      return { state: node.op === 'or' ? 'no' : 'yes', fields: new Set(), descriptionMatched: false };
    }
    if (node.op === 'or') {
      let maybe = null;
      for (const child of node.children) {
        const result = evaluateGapNode(child, row);
        if (result.state === 'yes') return result;
        if (result.state === 'maybe' && (!maybe || (result.descriptionMatched && !maybe.descriptionMatched))) {
          maybe = result;
        }
      }
      return maybe || none;
    }
    if (node.op === 'not') {
      const result = evaluateGapNode(node.children[0], row);
      // Под «НЕ» пустой параметр нельзя дозаполнить однозначно — условие не считаем.
      return {
        state: result.state === 'yes' ? 'no' : result.state === 'no' ? 'yes' : 'no',
        fields: new Set(),
        descriptionMatched: false,
      };
    }
    const fields = new Set();
    let maybe = false;
    let descriptionMatched = false;
    for (const child of node.children) {
      const result = evaluateGapNode(child, row);
      if (result.state === 'no') return none;
      if (result.state === 'maybe') {
        maybe = true;
        for (const field of result.fields) fields.add(field);
      }
      if (result.descriptionMatched) descriptionMatched = true;
    }
    return { state: maybe ? 'maybe' : 'yes', fields, descriptionMatched };
  }
  if (evaluateConditionTree(node, row)) {
    return { state: 'yes', fields: new Set(), descriptionMatched: node.field === DESCRIPTION_FIELD };
  }
  if (!CLASSIFICATION_FIELD_SET.has(node.field)) return none;
  if (!FILLABLE_OPERATORS.has(node.operator)) return none;
  if (!isMissingValue(row?.[node.field], node)) return none;
  return { state: 'maybe', fields: new Set([node.field]), descriptionMatched: false };
}

/**
 * Параметры классификации, которых не хватает элементу, чтобы подойти под условия
 * позиции. `null` — позиция не «почти подошла» (описание не совпало или мешает
 * что-то ещё, кроме пустого классификационного параметра).
 */
export function missingClassificationFields(tree, row) {
  if (!tree || !hasClassifierDescription(row)) return null;
  const result = evaluateGapNode(tree, row);
  if (result.state !== 'maybe' || !result.fields.size || !result.descriptionMatched) return null;
  return [...result.fields];
}

/**
 * Срезы классификации элемента по листам: `Map<sheet, string[]>`.
 * `items` — включённые позиции вида `{ sheet, tree }`.
 */
export function classificationGapsOf(row, items = []) {
  const result = new Map();
  if (!hasClassifierDescription(row)) return result;
  const description = textOf(row?.[DESCRIPTION_FIELD]);
  for (const item of items) {
    if (!item?.tree) continue;
    const values = item.descriptionValues || null;
    if (values && values.length && !values.includes(description)) continue;
    const missing = missingClassificationFields(item.tree, row);
    if (!missing) continue;
    const sheet = item.sheet || 'general';
    let fields = result.get(sheet);
    if (!fields) {
      fields = new Set();
      result.set(sheet, fields);
    }
    for (const field of missing) fields.add(field);
  }
  return result;
}

/** Человекочитаемое имя параметра из пути Tangl: `Pars['KS_…']` → `KS_…`. */
export function classificationParameterName(field) {
  const key = textOf(field);
  if (!key) return '';
  if (key === 'Category') return 'Категория Revit';
  if (key === 'Name') return 'Имя';
  const bracket = /\[['"]([^'"]+)['"]\]\s*$/.exec(key);
  if (bracket) return bracket[1];
  const parts = key.split('.');
  return parts[parts.length - 1] || key;
}

/** Текст для колонки «Не хватает»: `KS_Подземная часть (0 или 1), KS_Тип помещения`. */
export function classificationGapText(fields = []) {
  const names = [];
  for (const field of fields) {
    const name = classificationParameterName(field);
    if (name && !names.includes(name)) names.push(name);
  }
  return names.join(', ');
}
