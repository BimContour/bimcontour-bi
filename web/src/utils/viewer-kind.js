/**
 * Вид 3D-вьюера на листе «Общее».
 *
 * Если активен источник Tangl, показываем Tangl Viewer — независимо от наборов
 * отчёта. BimContour Viewer доступен только в режиме источника BimContour:
 * для отчёта с наборами BimContour и без наборов для Tangl Viewer. В смешанном
 * отчёте остаётся Tangl Viewer (он показывает модели Tangl).
 *
 * @param {{ activeSource?: string|null, hasNativeModels?: boolean, hasTanglViewerModels?: boolean }} params
 * @returns {'tangl'|'bimcontour'}
 */
export function resolveViewerKind({ activeSource = 'tangl', hasNativeModels = false, hasTanglViewerModels = false } = {}) {
  if (!activeSource || activeSource === 'tangl') return 'tangl'
  if (hasNativeModels && !hasTanglViewerModels) return 'bimcontour'
  return 'tangl'
}
