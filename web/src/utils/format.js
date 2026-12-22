/** Форматирование чисел/дат/статусов в стиле Power BI (ru-RU). */

const NBSP = '\u00a0'

/** Число с фиксированной точностью; null/undefined -> «—». */
export function fmtNumber(value, digits = 3) {
  if (value === null || value === undefined || value === '') return '—'
  const n = Number(value)
  if (!Number.isFinite(n)) return '—'
  return n.toLocaleString('ru-RU', {
    maximumFractionDigits: digits,
    minimumFractionDigits: 0,
  })
}

export function formatDistance(metres) {
  return metres < 1 ? `${fmtNumber(metres * 1000, 0)} мм` : `${fmtNumber(metres, 3)} м`
}

/** Целое число с разделителями разрядов. */
export function fmtInt(value) {
  if (value === null || value === undefined || value === '') return '—'
  const n = Number(value)
  if (!Number.isFinite(n)) return '—'
  return Math.round(n).toLocaleString('ru-RU')
}

/** «12 345.678» без лишних нулей; для нуля — «0». */
export function fmtValue(value, digits = 3) {
  if (value === null || value === undefined || value === '') return '—'
  return fmtNumber(value, digits)
}

/** ДД.ММ.ГГГГ (локальное время). */
export function fmtDate(value) {
  if (!value) return '—'
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return '—'
  const p = (x) => String(x).padStart(2, '0')
  return `${p(d.getDate())}.${p(d.getMonth() + 1)}.${d.getFullYear()}`
}

/** ДД.ММ.ГГГГ ЧЧ:ММ. */
export function fmtDateTime(value) {
  if (!value) return '—'
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return '—'
  const p = (x) => String(x).padStart(2, '0')
  return `${p(d.getDate())}.${p(d.getMonth() + 1)}.${d.getFullYear()}${NBSP}${p(d.getHours())}:${p(d.getMinutes())}`
}

/** Сколько осталось до даты (для чипа токена). */
export function fmtTimeLeft(expiresAt) {
  if (!expiresAt) return '—'
  const ms = new Date(expiresAt).getTime() - Date.now()
  if (!Number.isFinite(ms)) return '—'
  if (ms <= 0) return 'истёк'
  const sec = Math.floor(ms / 1000)
  const days = Math.floor(sec / 86400)
  const hours = Math.floor((sec % 86400) / 3600)
  const minutes = Math.floor((sec % 3600) / 60)
  if (days > 0) return `${days}${NBSP}д ${hours}${NBSP}ч`
  if (hours > 0) return `${hours}${NBSP}ч ${minutes}${NBSP}мин`
  return `${minutes}${NBSP}мин`
}

/** Осталось секунд в виде «2 д 03 ч» (из expiresInSec). */
export function fmtSecondsLeft(seconds) {
  const sec = Number(seconds)
  if (!Number.isFinite(sec)) return '—'
  if (sec <= 0) return 'истёк'
  const days = Math.floor(sec / 86400)
  const hours = Math.floor((sec % 86400) / 3600)
  const minutes = Math.floor((sec % 3600) / 60)
  if (days > 0) return `${days}${NBSP}д ${hours}${NBSP}ч`
  if (hours > 0) return `${hours}${NBSP}ч ${minutes}${NBSP}мин`
  return `${minutes}${NBSP}мин`
}

/** «1 234 элемента» с правильным падежом. */
export function plural(n, one, few, many) {
  const num = Math.abs(Math.round(Number(n) || 0))
  const mod10 = num % 10
  const mod100 = num % 100
  if (mod10 === 1 && mod100 !== 11) return one
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) return few
  return many
}

export function fmtCount(n, one, few, many) {
  return `${fmtInt(n)}${NBSP}${plural(n, one, few, many)}`
}

export const STAGE_LABELS = {
  queued: 'В очереди',
  models: 'Подготовка моделей',
  prepare: 'Подготовка',
  fetch: 'Загрузка данных Tangl',
  join: 'Склейка полей',
  derive: 'Расчёт показателей',
  save: 'Сохранение',
  skipped: 'Пропущено (уже синхронизировано)',
  done: 'Готово',
}

export function stageLabel(stage) {
  return STAGE_LABELS[stage] || stage || '—'
}

export const JOB_STATE_LABELS = {
  queued: 'В очереди',
  running: 'Выполняется',
  done: 'Готово',
  error: 'Ошибка',
  cancelled: 'Отменено',
}

export function jobStateLabel(state) {
  return JOB_STATE_LABELS[state] || state || '—'
}

export const ITEM_STATE_LABELS = {
  queued: 'В очереди',
  running: 'Загрузка',
  done: 'Готово',
  error: 'Ошибка',
  skipped: 'Пропущено',
}

export function itemStateLabel(state) {
  return ITEM_STATE_LABELS[state] || state || '—'
}

/** Процент 0..100 с одним знаком после запятой не нужен — целые. */
export function fmtPercent(value) {
  const n = Number(value)
  if (!Number.isFinite(n)) return '0%'
  return `${Math.max(0, Math.min(100, Math.round(n)))}%`
}

/** Склонение по числу: 1 запрос / 2 запроса / 5 запросов. */
export function requestsWord(n) {
  return plural(n, 'запрос', 'запроса', 'запросов')
}

/**
 * Короткая подпись модели для чипов/селекторов: «DEMO-01_AR_K01_R01» → «K01».
 * Если блока Kxx в имени нет — обрезаем длинное имя.
 */
export function shortModelName(name) {
  if (!name) return '—'
  const value = String(name)
  const match = value.match(/K\d{2}/)
  if (match) return match[0]
  return value.length > 22 ? `${value.slice(0, 20)}…` : value
}

/** «2 модели», «5 моделей» с числом. */
export function fmtModelsCount(n) {
  return `${fmtInt(n)} ${plural(n, 'модель', 'модели', 'моделей')}`
}
