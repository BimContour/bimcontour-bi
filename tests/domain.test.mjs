import test from 'node:test';
import assert from 'node:assert/strict';

import {
  compileFormula,
  evaluateFormula,
  formulaError,
  formulaFields,
  formulaMeasure,
} from '../server/src/domain/formula.mjs';
import {
  compileConditionTree,
  evaluateConditionTree,
  normalizeConditionTree,
  validateConditionTree,
} from '../server/src/domain/conditions.mjs';
import {
  FILL_STATUS,
  fillStatusOf,
  missingFillFields,
} from '../server/src/domain/fill-status.mjs';
import { detectPendingData, isPendingValue } from '../server/src/domain/sync-pending.mjs';

test('formula: volume, arithmetic and fields', () => {
  const volume = compileFormula('[Pars.Объем]');
  assert.equal(evaluateFormula(volume, { 'Pars.Объем': 12.5 }), 12.5);
  assert.deepEqual(volume.fields, ['Pars.Объем']);
  assert.equal(formulaMeasure(volume, { 'Pars.Объем': '3,5' }), 3.5);
  assert.equal(formulaMeasure(volume, {}), 0);

  const arithmetic = compileFormula('([Pars.Объем] + 2) * 3');
  assert.equal(evaluateFormula(arithmetic, { 'Pars.Объем': 1.5 }), 10.5);
});

test('formula: IF, ROUND and window-area expression', () => {
  const windowArea = compileFormula(
    "IF([Category]='Окна', ([Boundings.Top] - [Boundings.Bottom]) * [Pars.Ширина] / 1000000, [Pars.Площадь])",
  );
  const row = {
    Category: 'Окна',
    'Boundings.Top': 3000,
    'Boundings.Bottom': 1000,
    'Pars.Ширина': 1500,
    'Pars.Площадь': 99,
  };
  assert.equal(formulaMeasure(windowArea, row), 3);
  assert.equal(formulaMeasure(windowArea, { ...row, Category: 'Стены', 'Pars.Площадь': 8.25 }), 8.25);
  assert.ok(windowArea.fields.includes('Boundings.Top'));
  assert.ok(windowArea.fields.includes('Pars.Ширина'));

  const rounded = compileFormula('ROUND([Pars.Объем] * 1.2345, 2)');
  assert.equal(evaluateFormula(rounded, { 'Pars.Объем': 2 }), 2.47);
});

test('formula: invalid expression is reported without throwing at compile time', () => {
  const broken = compileFormula('[Pars.Объем] +');
  assert.ok(broken.error);
  assert.ok(formulaError('[Pars.Объем] +'));
  assert.equal(evaluateFormula(broken, { 'Pars.Объем': 1 }), null);
  assert.equal(formulaMeasure(broken, { 'Pars.Объем': 1 }), 0);
  assert.deepEqual(formulaFields('[Pars.Объем] * 2'), ['Pars.Объем']);
});

test('conditions: AND/OR/NOT and field operators', () => {
  const tree = normalizeConditionTree({
    op: 'and',
    children: [
      { field: 'Category', operator: 'eq', value: 'Стены' },
      {
        op: 'or',
        children: [
          { field: 'Pars.Объем', operator: 'gt', value: 10 },
          { field: 'Name', operator: 'contains', value: 'демо' },
        ],
      },
      { op: 'not', children: [{ field: 'Pars.Объем', operator: 'between', value: [1, 2] }] },
    ],
  });
  assert.equal(evaluateConditionTree(tree, { Category: 'Стены', 'Pars.Объем': 12, Name: 'Стена' }), true);
  assert.equal(evaluateConditionTree(tree, { Category: 'Стены', 'Pars.Объем': 1.5, Name: 'Стена' }), false);
  assert.equal(evaluateConditionTree(tree, { Category: 'Окна', 'Pars.Объем': 12, Name: 'Окно' }), false);

  const compiled = compileConditionTree(tree);
  assert.equal(compiled.configured, true);
  assert.ok(compiled.fields.includes('Pars.Объем'));
  assert.equal(compiled.test({ Category: 'Стены', 'Pars.Объем': 12, Name: 'Стена' }), true);
});

test('conditions: empty tree never matches, invalid tree is rejected', () => {
  const empty = compileConditionTree({ op: 'and', children: [] });
  assert.equal(empty.configured, false);
  assert.equal(empty.test({ Category: 'Стены' }), false);

  assert.ok(validateConditionTree({ op: 'and', children: [{ field: 'Category', operator: 'unknown', value: 'x' }] }).length > 0);
  assert.ok(validateConditionTree({ op: 'not', children: [] }).length > 0);
  assert.throws(() => normalizeConditionTree('bad'));
});

test('fill status: mandatory building, missing formula fields and labels', () => {
  assert.deepEqual(
    missingFillFields({
      building: '',
      measure: 0,
      data: {},
      formulaFields: ['Pars.Объем'],
    }),
    ['KS_Номер корпуса', 'Объем'],
  );
  assert.deepEqual(
    missingFillFields({
      building: 'Корпус A',
      measure: 2.5,
      data: { 'Pars.Объем': 2.5 },
      formulaFields: ['Pars.Объем'],
    }),
    [],
  );
  assert.equal(fillStatusOf({ elements: 0 }), null);
  assert.equal(fillStatusOf({ elements: 2, partial: false }), FILL_STATUS.filled);
  assert.equal(fillStatusOf({ elements: 2, partial: true }), FILL_STATUS.partial);
});

test('sync pending placeholders are detected only when they dominate a table', () => {
  assert.equal(isPendingValue('PENDING…'), true);
  assert.equal(isPendingValue(' pending... '), true);
  assert.equal(isPendingValue('PENDING данные'), false);
  assert.equal(isPendingValue('ok'), false);

  const fields = ['a', 'b'];
  const pendingRows = [
    { a: 'PENDING…', b: 'PENDING…' },
    { a: 'PENDING…', b: 4 },
  ];
  assert.equal(detectPendingData(pendingRows, fields).pending, true);
  assert.equal(
    detectPendingData([{ a: 'PENDING…', b: 'ok' }, { a: 'ok', b: 4 }, { a: 1, b: 2 }], fields).pending,
    false,
  );
  assert.equal(detectPendingData([], fields).pending, false);
});
