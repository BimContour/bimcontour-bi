/**
 * API конструктора позиций отчёта (docs/API.md, раздел /api/reports/:id/positions).
 *
 * Позиция = строка матрицы отчёта: условия отбора по полям Tangl + формула количества.
 * Каждый отчёт хранит свой независимый справочник позиций.
 */
import { request, requestFile } from './client'

function query(params = {}) {
  const sp = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue
    sp.set(key, String(value))
  }
  const s = sp.toString()
  return s ? `?${s}` : ''
}

function base(reportId) {
  return `/reports/${encodeURIComponent(reportId)}/positions`
}

export const positionsApi = {
  /** Справочник позиций отчёта; `withStats=1` + `modelVersionId` дают совпадения по версии. */
  getPositions: (reportId, { modelVersionId, withStats = true } = {}) =>
    request(base(reportId) + query({ modelVersionId, withStats: withStats ? 1 : 0 }), {
      timeout: 120000,
    }),

  /** Сохранить полный справочник; сервер пересчитывает report_matches по снимку наборов. */
  savePositions: (reportId, positions) =>
    request(base(reportId), { method: 'PUT', body: { positions }, timeout: 600000 }),

  /** Предпросмотр на версии из снимка отчёта (без сохранения). */
  previewPositions: (reportId, { modelVersionId, positions } = {}) =>
    request(`${base(reportId)}/preview`, {
      method: 'POST',
      body: {
        modelVersionId,
        ...(Array.isArray(positions) && positions.length ? { positions } : {}),
      },
      timeout: 600000,
    }),

  /**
   * Семантическая модель отчёта: статьи позиций, правила классификации и конкретные
   * имена параметров, нужных для расчёта. Не зависит от моделей и элементов.
   */
  exportReportModel: (reportId, positions = null) =>
    requestFile(`${base(reportId)}/export?format=json`, {
      method: 'POST',
      body: Array.isArray(positions) && positions.length ? { positions } : {},
      timeout: 600000,
      fileName: 'Семантическая модель отчёта.json',
    }),

  /** Семантическая модель отчёта в .xlsx: позиции, классификация и параметры расчёта. */
  exportReportModelXlsx: (reportId, positions = null) =>
    requestFile(`${base(reportId)}/export?format=xlsx-model`, {
      method: 'POST',
      body: Array.isArray(positions) && positions.length ? { positions } : {},
      timeout: 600000,
      fileName: 'Семантическая модель отчёта.xlsx',
    }),

  /**
   * XLSX «Таблица по заполнению BIM-модели» для CodeSchedules/ParameterValidator.
   * Дополнительный совместимый формат, не семантическая модель.
   */
  exportParametersXlsx: (reportId, positions = null) =>
    requestFile(`${base(reportId)}/export`, {
      method: 'POST',
      body: Array.isArray(positions) && positions.length ? { positions } : {},
      timeout: 600000,
      fileName: '[ KS ] Таблица по заполнению BIM-модели.xlsx',
    }),

  /** Сброс справочника из демо-сида (server/seed/positions.seed.json) + пересчёт. */
  resetPositions: (reportId) =>
    request(`${base(reportId)}/seed`, { method: 'POST', body: {}, timeout: 600000 }),

  /** Удалить позицию (её тип-лист отключается) и пересчитать совпадения. */
  deletePosition: (reportId, id) =>
    request(`${base(reportId)}/${encodeURIComponent(id)}`, { method: 'DELETE', timeout: 600000 }),

  /** Каталог параметров Tangl версии. */
  getColumns: (modelVersionId) =>
    request('/columns' + query({ modelVersionId }), { timeout: 180000 }),
}
