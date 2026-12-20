// Tangl отдаёт строки модели до завершения расчёта свойств со значением «PENDING…».
// Такие данные нельзя сохранять в sync_sets: иначе отчёт получает строку «PENDING…»
// вместо данных модели.

const PENDING_VALUE_RE = /^PENDING(?:\.{2,}|…)?$/i;

/** true, если значение — placeholder Tangl «PENDING…» (без учёта регистра и пробелов). */
export function isPendingValue(value) {
  return typeof value === 'string' && PENDING_VALUE_RE.test(value.trim());
}

/**
 * Проверить выборку строк на системный placeholder «PENDING…».
 * Возвращает статистику и флаг pending: данных ещё нет, если placeholder стоит
 * в большинстве строк и в большинстве запрошенных ячеек (одиночное значение
 * «PENDING…» в осмысленном текстовом поле не блокирует синхронизацию).
 */
export function detectPendingData(rows, fields) {
  const list = Array.isArray(rows) ? rows : [];
  const names = Array.isArray(fields) ? fields : [];
  const totalRows = list.length;
  const totalCells = totalRows * names.length;
  let pendingRows = 0;
  let pendingCells = 0;

  for (const row of list) {
    let rowPending = 0;
    for (const field of names) {
      if (isPendingValue(row?.[field])) rowPending += 1;
    }
    if (rowPending > 0) pendingRows += 1;
    pendingCells += rowPending;
  }

  const pending = totalRows > 0
    && totalCells > 0
    && pendingRows / totalRows >= 0.5
    && pendingCells / totalCells >= 0.5;

  return { pending, pendingRows, pendingCells, totalRows, totalCells };
}
