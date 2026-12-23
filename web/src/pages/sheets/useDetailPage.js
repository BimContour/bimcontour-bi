/**
 * Общая логика детальных листов отчёта (Монолит / Фасад / Двери / Помещения):
 * загрузка `GET /api/reports/:id/pages/:page`, перезагрузка при смене наборов
 * (моделей отчёта), пересчёте/обновлении отчёта, «Обновить данные» и повторном
 * входе на лист (KeepAlive), плюс выбор корпуса/этажа для плана.
 */
import { computed, onActivated, onDeactivated, onMounted, ref, watch } from 'vue'

import { api, apiState } from '@/api'
import {
  appState,
  clearSelection,
  focusViewerItems,
  selectedSetIds,
  showToast,
} from '@/stores/app'
import { resolveTotals } from '@/components/semantic/detailUtils'
import { resolvePlanSelection } from '@/components/semantic/planUtils'
import { getCachedReport, pageCacheKey, putCachedReport } from '@/utils/reportCache'

export const DETAIL_TITLES = {
  monolith: {
    title: 'Монолит',
    subtitle: 'Поэтажный расчет монолита и арматуры для проверки тендера',
  },
  facade: {
    title: 'Фасад',
    subtitle: 'Детальный расчет для проверки тендера',
  },
  doors: {
    title: 'Двери',
    subtitle: 'Поэтажный расчет дверей в BIM модели',
  },
  premises: {
    title: 'Помещения',
    subtitle: 'Перечень помещений из BIM-модели',
  },
  comparison: {
    title: 'Сопоставление помещений',
    subtitle: 'Сопоставление площадей помещений между BIM-моделью и экспликацией продукта',
  },
}

/** Запасные колонки, если сервер не прислал columns (по контракту детальных листов). */
export const DETAIL_COLUMNS = {
  monolith: [
    { key: 'volume', label: 'Объём, м³', kind: 'num' },
    { key: 'armature', label: 'Арматура, т', kind: 'num' },
    { key: 'rate', label: 'Расход, кг/м³', kind: 'num' },
  ],
  facade: [
    { key: 'osn1', label: 'ОснПок1, м²', kind: 'num' },
    { key: 'osn2', label: 'ОснПок2, м.п.', kind: 'num' },
    { key: 'osn3', label: 'ОснПок3, шт', kind: 'num' },
  ],
  doors: [{ key: 'count', label: 'Количество, шт', kind: 'num' }],
  premises: [
    { key: 'building', label: 'Корпус', kind: 'text' },
    { key: 'floor', label: 'Этаж', kind: 'text' },
    { key: 'number', label: 'Номер', kind: 'text' },
    { key: 'name', label: 'Наименование', kind: 'text' },
    { key: 'department', label: 'Назначение', kind: 'text' },
    { key: 'area', label: 'Площадь, м²', kind: 'num' },
  ],
  comparison: [
    { key: 'buildingProduct', label: 'Корпус продукта', kind: 'text' },
    { key: 'floorProduct', label: 'Этаж продукта', kind: 'text' },
    { key: 'numberProduct', label: 'Номер продукта', kind: 'text' },
    { key: 'nameProduct', label: 'Имя продукта', kind: 'text' },
    { key: 'numberBim', label: 'Номер BIM', kind: 'text' },
    { key: 'floorBim', label: 'Этаж BIM', kind: 'text' },
    { key: 'nameBim', label: 'Имя BIM', kind: 'text' },
    { key: 'areaProduct', label: 'Площадь продукта', kind: 'num' },
    { key: 'areaBim', label: 'Площадь BIM', kind: 'num' },
    { key: 'deltaArea', label: 'Дельта, м2', kind: 'num' },
    { key: 'deltaPercent', label: 'Дельта, %', kind: 'percent' },
    { key: 'result', label: 'Результат проверки', kind: 'text' },
  ],
}

/**
 * @param {'monolith'|'facade'|'doors'|'premises'|'comparison'} page
 * @param {{ onLoaded?: (data: object|null) => void, loadWithoutSets?: boolean }} [options]
 */
export function useDetailPage(page, { onLoaded, loadWithoutSets = false } = {}) {
  const data = ref(null)
  const loading = ref(false)
  const error = ref('')
  const loadedKey = ref('')

  const reportId = computed(() => appState.reportId || null)
  const setIds = computed(() => selectedSetIds().map((id) => String(id)))
  const setIdsKey = computed(() => setIds.value.join(','))
  const planSource = computed(() => (
    ['doors', 'premises', 'comparison'].includes(page) && appState.status?.activeSource === 'bimcontour'
      ? 'bimcontour' : 'tangl'
  ))

  let requestSeq = 0
  let inFlightKey = ''
  let inFlightVersion = ''
  let active = true
  let deactivated = false
  let pendingReload = false

  const rows = computed(() => (Array.isArray(data.value?.rows) ? data.value.rows : []))
  const columns = computed(() => {
    const fromApi = data.value?.columns
    if (Array.isArray(fromApi) && fromApi.length) return fromApi
    return DETAIL_COLUMNS[page] || []
  })
  const warnings = computed(() => {
    const list = data.value?.warnings
    return (Array.isArray(list) ? list : []).map((text) => String(text ?? '').trim()).filter(Boolean)
  })
  const activeSets = computed(() => (Array.isArray(data.value?.activeSets) ? data.value.activeSets : []))
  const buildings = computed(() => (Array.isArray(data.value?.buildings) ? data.value.buildings : []))
  const totals = computed(() => resolveTotals(rows.value, columns.value, data.value?.totals))
  const title = computed(() => data.value?.title || DETAIL_TITLES[page]?.title || '')
  const subtitle = computed(() => data.value?.subtitle || DETAIL_TITLES[page]?.subtitle || '')

  /** Сообщения-предупреждения для шапки: warnings API + ошибка обновления при уже загруженных данных. */
  const banners = computed(() => {
    const list = [...warnings.value]
    if (error.value && data.value) list.push(`Не удалось обновить данные: ${error.value}`)
    return list
  })

  async function load({ force = false } = {}) {
    const rid = reportId.value
    const ids = setIdsKey.value
    const source = planSource.value
    const key = `${rid}|${page}|${ids}|${source}`
    const dataVersion = appState.reportDataVersion || ''
    if (!rid) {
      requestSeq += 1
      inFlightKey = ''
      inFlightVersion = ''
      data.value = null
      loading.value = false
      error.value = ''
      return
    }
    // Нет выбранных/загруженных наборов — как на «Общем»: пустой лист без запроса.
    if (!ids && !loadWithoutSets) {
      requestSeq += 1
      inFlightKey = ''
      inFlightVersion = ''
      data.value = null
      loading.value = false
      error.value = ''
      loadedKey.value = key
      onLoaded?.(null)
      return
    }
    /* Тот же запрос уже в полёте — не дублируем. Если dataVersion сменилась,
       старый запрос устарел: запускаем новый (старый отбросится по seq). */
    if (!force && loading.value && inFlightKey === key && inFlightVersion === dataVersion) return
    const seq = ++requestSeq
    inFlightKey = key
    inFlightVersion = dataVersion
    const cacheKey = pageCacheKey({ reportId: rid, page, setIds: ids, source })

    /* Клиентский кэш (IndexedDB): при том же dataVersion (и только в live) лист отдаём без запроса. */
    if (!force && dataVersion && apiState.mode === 'live') {
      const cached = await getCachedReport(cacheKey, dataVersion)
      if (seq !== requestSeq || reportId.value !== rid) return
      if ((appState.reportDataVersion || '') !== dataVersion || setIdsKey.value !== ids || planSource.value !== source) return
      if (cached) {
        data.value = cached
        loadedKey.value = key
        error.value = ''
        loading.value = false
        if (inFlightKey === key) {
          inFlightKey = ''
          inFlightVersion = ''
        }
        onLoaded?.(data.value)
        return
      }
    }
    if (seq !== requestSeq || reportId.value !== rid) return

    loading.value = true
    error.value = ''
    try {
      const result = await api.reportPage({ reportId: rid, page, setIds: ids || 'none' })
      if (seq !== requestSeq || reportId.value !== rid) return
      /* dataVersion/наборы сменились, пока шёл запрос: ответ устарел — не показываем и
         не кэшируем его под новой версией (свежую загрузку запустит watch reloadKey). */
      if ((appState.reportDataVersion || '') !== dataVersion || setIdsKey.value !== ids || planSource.value !== source) return
      data.value = result && typeof result === 'object' ? result : null
      loadedKey.value = key
      onLoaded?.(data.value)
      if (dataVersion && apiState.mode === 'live') putCachedReport(cacheKey, dataVersion, result)
    } catch (err) {
      if (seq !== requestSeq || reportId.value !== rid) return
      if ((appState.reportDataVersion || '') !== dataVersion) return
      error.value = err?.message || 'Не удалось загрузить лист'
    } finally {
      if (seq === requestSeq) {
        loading.value = false
        inFlightKey = ''
        inFlightVersion = ''
      }
    }
  }

  function reload() {
    return load({ force: true })
  }

  /* Смена наборов (моделей отчёта): сбрасываем выбор строки и 3D-фокус. */
  watch(setIdsKey, () => {
    if (appState.selection.row?.detailFocus) clearSelection()
  })
  watch(planSource, () => {
    requestSeq += 1
    data.value = null
    if (appState.selection.row?.detailFocus) clearSelection()
  })

  /* Перезагрузка: смена наборов, пересчёт/обновление отчёта (recalculatedAt),
     «Обновить данные» (revision), смена отчёта и версии данных (dataVersion).
     load() cache-aware: смена revision без смены dataVersion лист заново не тянет,
     а смена dataVersion даёт промах кэша и перезагрузку. */
  const reloadKey = computed(() =>
    [
      reportId.value ?? '',
      setIdsKey.value,
      planSource.value,
      appState.report?.recalculatedAt || '',
      appState.revision ?? 0,
      appState.reportDataVersion || '',
    ].join('|'),
  )
  watch(reloadKey, () => {
    if (active) load()
    else pendingReload = true
  })

  onMounted(() => {
    active = true
    load()
  })

  onActivated(() => {
    active = true
    if (!deactivated) return
    deactivated = false
    if (pendingReload || !data.value) {
      pendingReload = false
      load()
    }
  })

  onDeactivated(() => {
    active = false
    deactivated = true
  })

  return {
    data,
    loading,
    error,
    rows,
    columns,
    warnings,
    banners,
    activeSets,
    buildings,
    totals,
    title,
    subtitle,
    reportId,
    setIds,
    setIdsKey,
    loadedKey,
    reload,
    load,
  }
}

/** После перезагрузки: если выбранная строка дерева исчезла — снять выделение. */
export function clearSelectionIfRowGone(result) {
  if (!appState.selection.row?.detailFocus) return
  const target = appState.selection.rowId
  if (target === null || target === undefined) return
  let found = false
  const walk = (nodes) => {
    for (const node of nodes || []) {
      if (found) return
      if (node?.id === target) {
        found = true
        return
      }
      if (node?.children?.length) walk(node.children)
    }
  }
  walk(result?.rows)
  if (!found) clearSelection()
}

/**
 * Клик по строке дерева (Монолит/Фасад/Двери):
 *  - повторный клик по выбранной строке снимает выделение;
 *  - запрашивает `/pages/:page/elements` по `row.select` и подсвечивает элементы в 3D;
 *  - строка подсвечивается сразу (по appState.selection), пока грузятся элементы.
 * Выбранная строка живёт в `appState.selection` (detailFocus), поэтому «Снять выделение»
 * во вьюере, клик по фону 3D и клик по пустому месту таблицы сбрасывают её автоматически.
 */
export function useDetailRowFocus(page, { reportId, setIdsKey }) {
  const selectedRowId = computed(() =>
    appState.selection.row?.detailFocus ? appState.selection.rowId : null,
  )
  let focusSeq = 0

  function clearFocus() {
    focusSeq += 1
    clearSelection()
  }

  async function focusRow(row, path = []) {
    if (!row) return
    const label = (Array.isArray(path) && path.length ? path : [row.label])
      .filter(Boolean)
      .join(' › ')
    if (selectedRowId.value === row.id) {
      clearFocus()
      return
    }
    const rid = reportId.value
    const rowId = row.id
    const select = row.select
    const seq = ++focusSeq
    if (!rid || !select) {
      focusViewerItems([], { label, rowId })
      if (!select) showToast('Для строки нет элементов для подсветки в 3D', 'info', 3000)
      return
    }
    focusViewerItems([], { label, rowId, loading: true })
    try {
      const result = await api.reportPageElements({
        reportId: rid,
        page,
        setIds: setIdsKey.value || undefined,
        select,
      })
      if (seq !== focusSeq) return
      if (!appState.selection.row?.detailFocus || appState.selection.rowId !== rowId) return
      const items = Array.isArray(result?.items) ? result.items : []
      focusViewerItems(items, { label, rowId })
      if (!items.length) showToast(`Для строки «${row.label}» нет элементов`, 'info', 3500)
    } catch (err) {
      if (seq !== focusSeq) return
      if (appState.selection.row?.detailFocus && appState.selection.rowId === rowId) {
        focusViewerItems([], { label, rowId })
      }
      showToast(`Не удалось получить элементы строки: ${err?.message || err}`, 'error', 6000)
    }
  }

  return { selectedRowId, focusRow, clearFocus }
}

/**
 * Выбор корпуса/этажа для плана: сохраняет текущий выбор, пока он доступен,
 * иначе выбирает первый этаж первого корпуса с данными.
 */
export function usePlanSelection(floors, buildings) {
  const building = ref('')
  const floor = ref('')

  function syncPlanSelection() {
    const next = resolvePlanSelection(buildings.value || [], floors.value || [], {
      building: building.value,
      floor: floor.value,
    })
    building.value = next.building
    floor.value = next.floor
  }

  watch([floors, buildings], syncPlanSelection, { immediate: true })

  return { planBuilding: building, planFloor: floor, syncPlanSelection }
}
