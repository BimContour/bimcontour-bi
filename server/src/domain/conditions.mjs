// Условия отбора элементов для позиций отчёта (конструктор «Позиции отчёта»).
//
// Дерево условий:
//   { op: 'and' | 'or' | 'not', children: [ … ] }        — логическая группа
//   { field: 'Pars.…', operator: 'eq', value: '…' }      — лист условия
//
// Операторы: eq, neq, in, notIn, contains, notContains, startsWith, notStartsWith,
// endsWith, notEndsWith, gt, gte, lt, lte, between, notBetween.
//
// Числовые операторы (gt/gte/lt/lte/between) работают только с числовыми значениями;
// eq/neq/in сравнивают числа как числа, если обе стороны числовые, иначе — как строки (trim).
// Текстовые операторы (contains/startsWith/endsWith) регистрозависимы, как в исходной логике отчёта.

import { toNumberValue, valuesEqual } from './formula.mjs';

export const CONDITION_OPERATORS = [
  { id: 'eq', label: 'равно', kind: 'text' },
  { id: 'neq', label: 'не равно', kind: 'text' },
  { id: 'in', label: 'входит в список', kind: 'list' },
  { id: 'notIn', label: 'не входит в список', kind: 'list' },
  { id: 'contains', label: 'содержит', kind: 'text' },
  { id: 'notContains', label: 'не содержит', kind: 'text' },
  { id: 'startsWith', label: 'начинается с', kind: 'text' },
  { id: 'notStartsWith', label: 'не начинается с', kind: 'text' },
  { id: 'endsWith', label: 'заканчивается на', kind: 'text' },
  { id: 'notEndsWith', label: 'не заканчивается на', kind: 'text' },
  { id: 'gt', label: 'больше', kind: 'number' },
  { id: 'gte', label: 'больше или равно', kind: 'number' },
  { id: 'lt', label: 'меньше', kind: 'number' },
  { id: 'lte', label: 'меньше или равно', kind: 'number' },
  { id: 'between', label: 'в диапазоне (вкл.)', kind: 'range' },
  { id: 'notBetween', label: 'вне диапазона', kind: 'range' },
];

export const GROUP_OPERATORS = ['and', 'or', 'not'];

const OPERATOR_IDS = new Set(CONDITION_OPERATORS.map((item) => item.id));
const OPERATOR_CANONICAL = new Map(CONDITION_OPERATORS.map((item) => [item.id.toLowerCase(), item.id]));
const NUMERIC_OPS = new Set(['gt', 'gte', 'lt', 'lte', 'between', 'notBetween']);
const LIST_OPS = new Set(['in', 'notIn']);

export const OPERATOR_INFO = Object.fromEntries(CONDITION_OPERATORS.map((item) => [item.id, item]));

function text(v) {
  if (v === null || v === undefined || typeof v === 'object') return '';
  return String(v).trim();
}

/** Нормализует значение листа под оператор. */
function normalizeValue(operator, raw) {
  if (LIST_OPS.has(operator)) {
    const list = Array.isArray(raw) ? raw : raw === null || raw === undefined || raw === '' ? [] : [raw];
    return list
      .filter((item) => item !== null && item !== undefined)
      .map((item) => (typeof item === 'string' ? item.trim() : item))
      .filter((item) => item !== '');
  }
  if (operator === 'between' || operator === 'notBetween') {
    const list = Array.isArray(raw) ? raw : [raw, raw];
    const [lo, hi] = list;
    return [normalizeNumber(lo), normalizeNumber(hi)];
  }
  if (NUMERIC_OPS.has(operator)) return normalizeNumber(raw);
  if (typeof raw === 'string') return raw.trim();
  return raw ?? null;
}

function normalizeNumber(v) {
  const n = toNumberValue(v);
  return n === null ? v ?? null : n;
}

/** Приводит произвольный объект к каноническому дереву условий. Бросает Error на мусор. */
export function normalizeConditionTree(raw, path = 'conditions') {
  if (raw === null || raw === undefined) return { op: 'and', children: [] };
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`${path}: условия должны быть объектом`);
  }
  if (Array.isArray(raw.children)) {
    const op = String(raw.op ?? raw.operator ?? 'and').toLowerCase();
    if (!GROUP_OPERATORS.includes(op)) {
      throw new Error(`${path}: неизвестная логическая операция «${raw.op}» (допустимо: and, or, not)`);
    }
    const children = raw.children.map((child, index) => normalizeConditionTree(child, `${path}.children[${index}]`));
    if (op === 'not' && children.length !== 1) {
      throw new Error(`${path}: группа «НЕ» должна содержать ровно одно условие`);
    }
    return { op, children };
  }
  const field = String(raw.field ?? '').trim();
  if (!field) throw new Error(`${path}: у условия не задано поле Tangl`);
  const rawOperator = String(raw.operator ?? raw.op ?? 'eq').trim();
  const operator = OPERATOR_CANONICAL.get(rawOperator.toLowerCase());
  if (!operator) {
    throw new Error(`${path}: неизвестный оператор «${rawOperator}»`);
  }
  return { field, operator, value: normalizeValue(operator, raw.value) };
}

/** Проверка дерева: ошибки с путями (для 400 validation_error). */
export function validateConditionTree(raw, path = 'conditions') {
  const errors = [];
  let tree;
  try {
    tree = normalizeConditionTree(raw, path);
  } catch (error) {
    return [{ path, message: error.message }];
  }
  walkValidate(tree, path, errors);
  return errors;
}

function walkValidate(node, path, errors) {
  if (Array.isArray(node.children)) {
    if (node.op === 'not' && node.children.length !== 1) {
      errors.push({ path, message: 'группа «НЕ» должна содержать ровно одно условие' });
    }
    node.children.forEach((child, index) => walkValidate(child, `${path}.children[${index}]`, errors));
    return;
  }
  if (!node.field) errors.push({ path, message: 'не задано поле Tangl' });
  if (!OPERATOR_IDS.has(node.operator)) {
    errors.push({ path, message: `неизвестный оператор «${node.operator}»` });
    return;
  }
  const info = OPERATOR_INFO[node.operator];
  if (NUMERIC_OPS.has(node.operator)) {
    if (node.operator === 'between' || node.operator === 'notBetween') {
      if (!Array.isArray(node.value) || node.value.length !== 2) {
        errors.push({ path, message: 'диапазон должен состоять из двух чисел' });
      } else if (node.value.some((v) => toNumberValue(v) === null)) {
        errors.push({ path, message: 'границы диапазона должны быть числами' });
      }
    } else if (toNumberValue(node.value) === null) {
      errors.push({ path, message: `для оператора «${info.label}» нужно число` });
    }
  }
  if (LIST_OPS.has(node.operator) && (!Array.isArray(node.value) || node.value.length === 0)) {
    errors.push({ path, message: 'список значений пуст' });
  }
  if (node.operator === 'eq' || node.operator === 'neq') {
    if (node.value === null || node.value === undefined) {
      errors.push({ path, message: 'не задано значение для сравнения' });
    }
  }
}

/** Все поля Tangl, на которые ссылается дерево. */
export function conditionFields(tree) {
  const out = new Set();
  walkFields(tree, out);
  return [...out];
}

function walkFields(node, out) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node.children)) {
    for (const child of node.children) walkFields(child, out);
    return;
  }
  if (node.field) out.add(node.field);
}

/** Сколько листовых условий в дереве (0 = позиция не настроена и не сработает). */
export function conditionLeafCount(tree) {
  if (!node(tree)) return 0;
  if (Array.isArray(tree.children)) {
    return tree.children.reduce((sum, child) => sum + conditionLeafCount(child), 0);
  }
  return tree.field ? 1 : 0;
}

function node(tree) {
  return tree && typeof tree === 'object' ? tree : null;
}

export function isConditionEmpty(tree) {
  return conditionLeafCount(tree) === 0;
}

/** Вычисление дерева по строке элемента. Пустое дерево = false (позиция не сработает). */
export function evaluateConditionTree(tree, row) {
  const root = node(tree);
  if (!root) return false;
  if (Array.isArray(root.children)) {
    if (root.children.length === 0) return root.op === 'or' ? false : true;
    if (root.op === 'or') return root.children.some((child) => evaluateConditionTree(child, row));
    if (root.op === 'not') return !evaluateConditionTree(root.children[0], row);
    return root.children.every((child) => evaluateConditionTree(child, row));
  }
  return evaluateLeaf(root, row);
}

function evaluateLeaf(leaf, row) {
  const raw = row ? row[leaf.field] : undefined;
  const value = leaf.value;
  switch (leaf.operator) {
    case 'eq':
      return valuesEqual(raw, value);
    case 'neq':
      return !valuesEqual(raw, value);
    case 'in':
      return Array.isArray(value) && value.some((item) => valuesEqual(raw, item));
    case 'notIn':
      return !(Array.isArray(value) && value.some((item) => valuesEqual(raw, item)));
    case 'contains':
      return text(raw).includes(text(value));
    case 'notContains':
      return !text(raw).includes(text(value));
    case 'startsWith':
      return text(raw).startsWith(text(value));
    case 'notStartsWith':
      return !text(raw).startsWith(text(value));
    case 'endsWith':
      return text(raw).endsWith(text(value));
    case 'notEndsWith':
      return !text(raw).endsWith(text(value));
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte': {
      const a = toNumberValue(raw);
      const b = toNumberValue(value);
      if (a === null || b === null) return false;
      if (leaf.operator === 'gt') return a > b;
      if (leaf.operator === 'gte') return a >= b;
      if (leaf.operator === 'lt') return a < b;
      return a <= b;
    }
    case 'between':
    case 'notBetween': {
      const a = toNumberValue(raw);
      const lo = toNumberValue(Array.isArray(value) ? value[0] : null);
      const hi = toNumberValue(Array.isArray(value) ? value[1] : null);
      if (a === null || lo === null || hi === null) return leaf.operator === 'notBetween';
      const inside = a >= lo && a <= hi;
      return leaf.operator === 'between' ? inside : !inside;
    }
    default:
      return false;
  }
}

/** Компилирует дерево: { tree, fields, configured, test(row) }. */
export function compileConditionTree(raw) {
  const tree = normalizeConditionTree(raw);
  const configured = !isConditionEmpty(tree);
  const fields = conditionFields(tree);
  return {
    tree,
    fields,
    configured,
    test: configured ? (row) => evaluateConditionTree(tree, row) : () => false,
  };
}

/** Готовое дерево из одного условия — удобно для сида и тестов. */
export function singleCondition(field, operator, value) {
  return { op: 'and', children: [{ field, operator, value }] };
}

/** AND-группа из набора условий (пустые значения отбрасываются). */
export function andConditions(list) {
  return {
    op: 'and',
    children: (list || []).filter((item) => item && item.field && item.operator),
  };
}
