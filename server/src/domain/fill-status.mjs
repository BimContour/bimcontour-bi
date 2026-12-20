// Статус заполнения элемента статьи: «Заполнен» / «Частично заполнен».
//
// Классификация элемента (по «Описанию по классификатору» или, для помещений,
// по категории/свойствам) присуждает ему статью — позицию отчёта. Элемент
// «Заполнен», если его объём рассчитан (мера > 0) и заполнены обязательные для
// всех элементов параметры. Сейчас такой параметр один — «Номер корпуса»: это
// измерение отчёта (срез «Корпус»), без него элемент нельзя отнести к корпусу,
// поэтому он обязателен для всех элементов, независимо от статьи и листа.
// Остальные пустые «Поля Tangl позиции» расчёту не мешают и статус не меняют.
//
// Частично заполненным элемент остаётся, если:
//   * мера = 0;
//   * мера не посчитана (null);
//   * не заполнен обязательный параметр (например, пуст «KS_Номер корпуса»).
//
// Для колонки «Не заполнено» функция missingFillFields перечисляет
// человекочитаемые имена параметров, которых не хватает элементу: пустые
// обязательные параметры и — если объём не рассчитан — пустые параметры формулы.
import { BUILDING_FIELD } from '../config.mjs';
import { classificationParameterName } from './classification-gaps.mjs';

export const FILL_STATUS = {
  filled: 'filled',
  partial: 'partial',
};

export const FILL_STATUS_LABELS = {
  filled: 'Заполнен',
  partial: 'Частично заполнен',
};

export const FILL_STATUS_VALUES = new Set(Object.values(FILL_STATUS));

/**
 * Обязательные параметры, общие для всех элементов и статей. «Номер корпуса» —
 * измерение отчёта: элемент без него не попадает в срез «Корпус».
 */
export const MANDATORY_FIELDS = [BUILDING_FIELD];

function text(value) {
  if (value === null || value === undefined || typeof value === 'object') return '';
  return String(value).trim();
}

/**
 * Незаполненные параметры элемента для колонки «Не заполнено»:
 *   * пустые обязательные для всех элементов параметры (сейчас — «KS_Номер корпуса»);
 *   * если объём не рассчитан (мера <= 0 / null) — пустые поля формулы позиции.
 * Возвращает человекочитаемые имена параметров без повторов.
 * `data` — значения элемента (data_json + базовые колонки Category/Name/Type/…),
 * `building` — денормализованный корпус из строки совпадения (как в partialElementSql).
 */
export function missingFillFields({ building, measure, data = {}, formulaFields = [] } = {}) {
  const names = [];
  const add = (field) => {
    const name = classificationParameterName(field);
    if (name && !names.includes(name)) names.push(name);
  };
  for (const field of MANDATORY_FIELDS) {
    if (field === BUILDING_FIELD) {
      if (!text(building)) add(field);
    } else if (!text(data?.[field])) {
      add(field);
    }
  }
  if (!(Number(measure) > 0)) {
    for (const field of formulaFields || []) {
      if (!text(data?.[field])) add(field);
    }
  }
  return names;
}

/**
 * SQL-условие «элемент частично заполнен»: объём не рассчитан (`measure <= 0`
 * или `NULL`) либо пуст обязательный параметр (`building`).
 * `measureExpr` — выражение меры (`m.measure`), `buildingExpr` — выражение корпуса
 * (`m.building`; в агрегате по `report_matches` без алиаса — `building`).
 * Возвращает `{ sql, params }`, где sql — boolean-выражение (1 — частично).
 */
export function partialElementSql({ measureExpr = 'm.measure', buildingExpr = 'm.building' } = {}) {
  return {
    sql: `(${measureExpr} IS NULL OR ${measureExpr} <= 0 OR ${buildingExpr} IS NULL OR TRIM(${buildingExpr}) = '')`,
    params: [],
  };
}

/** Статус по уже известному признаку частичного заполнения и наличию объёма. */
export function fillStatusOf({ partial = false, elements = 0 } = {}) {
  if (!Number(elements)) return null;
  return partial ? FILL_STATUS.partial : FILL_STATUS.filled;
}
