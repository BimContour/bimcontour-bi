<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue'

import { api } from '@/api'
import {
  appState,
  createReport,
  loadReportsList,
  navigate,
  showToast,
} from '@/stores/app'
import { fmtCount, fmtDateTime, fmtInt, fmtModelsCount } from '@/utils/format'
import EmptyState from '@/components/common/EmptyState.vue'
import Icon from '@/components/common/Icon.vue'
import ReportCreateDialog from '@/components/reports/ReportCreateDialog.vue'

const dialogOpen = ref(false)
const createError = ref('')

const expandedReportId = ref(null)
const versionsCache = reactive({})
const versionsLoadingId = ref(null)
const versionsError = ref('')
const savingVersionId = ref(null)
const restoringVersionId = ref(null)

const reports = computed(() => appState.reports)
const loading = computed(() => appState.reportsLoading)
const error = computed(() => appState.reportsError)
const creating = computed(() => appState.reportCreating)
const defaultCopyId = computed(() => appState.reportId || reports.value[0]?.id || null)

/* ---------------- фильтры по столбцам и сортировка реестра ---------------- */
const filtersOpen = ref('')
const filters = reactive({
  name: '',
  status: '',
  type: '',
  createdFrom: '',
  createdTo: '',
  updatedFrom: '',
  updatedTo: '',
  versionsFrom: '',
  versionsTo: '',
})
const sortKey = ref('')
const sortDir = ref('')

const SORT_COLUMNS = {
  name: { title: 'Имя', type: 'text', value: (report) => report.name || '' },
  type: { title: 'Тип', type: 'text', value: (report) => report.typeLabel || report.type || '' },
  created: { title: 'Создан', type: 'date', value: (report) => report.createdAt || '' },
  updated: { title: 'Изменён', type: 'date', value: (report) => report.updatedAt || '' },
  versions: { title: 'Версий', type: 'num', value: (report) => Number(report.versionsCount) || 0 },
}
const COLUMNS = Object.freeze(
  Object.entries(SORT_COLUMNS).map(([key, meta]) => ({ key, title: meta.title })),
)

const STATUS_FILTERS = [
  { value: '', label: 'Все статусы' },
  { value: 'recalc', label: 'Требуется пересчёт' },
  { value: 'newer', label: 'Есть новые версии' },
  { value: 'ok', label: 'Актуальные' },
]

/** Типы, которые реально есть в реестре: фильтр не предлагает пустых вариантов. */
const typeOptions = computed(() => {
  const labels = new Map()
  for (const report of reports.value) {
    const value = String(report.type || '')
    if (!value) continue
    if (!labels.has(value)) labels.set(value, report.typeLabel || value)
  }
  return [...labels.entries()]
    .map(([value, label]) => ({ value, label }))
    .sort((a, b) => a.label.localeCompare(b.label, 'ru'))
})

const nameQuery = computed(() => filters.name.trim().toLowerCase())
const hasActiveFilters = computed(() => Boolean(
  nameQuery.value
  || filters.status
  || filters.type
  || filters.createdFrom
  || filters.createdTo
  || filters.updatedFrom
  || filters.updatedTo
  || filters.versionsFrom !== ''
  || filters.versionsTo !== '',
))
const activeFilterCount = computed(
  () => COLUMNS.reduce((sum, column) => sum + (hasColumnFilter(column.key) ? 1 : 0), 0),
)

/** Типы для выбора при создании: с сервера; фолбэк — типы из уже загруженного реестра. */
const reportTypes = computed(() => (
  Array.isArray(appState.reportTypes) && appState.reportTypes.length
    ? appState.reportTypes
    : typeOptions.value
))

function matchesStatus(report) {
  if (filters.status === 'recalc') return Boolean(report.needsRecalc)
  if (filters.status === 'newer') return Boolean(report.hasNewerVersions)
  if (filters.status === 'ok') return !report.needsRecalc && !report.hasNewerVersions
  return true
}

function inDateRange(value, from, to) {
  const date = String(value || '').slice(0, 10)
  if (!date) return false
  if (from && date < from) return false
  if (to && date > to) return false
  return true
}

function inNumberRange(value, from, to) {
  if (from === '' && to === '') return true
  const number = Number(value) || 0
  if (from !== '' && Number.isFinite(Number(from)) && number < Number(from)) return false
  if (to !== '' && Number.isFinite(Number(to)) && number > Number(to)) return false
  return true
}

/** Сколько условий задано в фильтре столбца (для подсветки воронки и подсказки). */
function columnFilterCount(key) {
  if (key === 'name') return (nameQuery.value ? 1 : 0) + (filters.status ? 1 : 0)
  if (key === 'type') return filters.type ? 1 : 0
  if (key === 'created') return (filters.createdFrom ? 1 : 0) + (filters.createdTo ? 1 : 0)
  if (key === 'updated') return (filters.updatedFrom ? 1 : 0) + (filters.updatedTo ? 1 : 0)
  if (key === 'versions') {
    return (filters.versionsFrom !== '' ? 1 : 0) + (filters.versionsTo !== '' ? 1 : 0)
  }
  return 0
}

function hasColumnFilter(key) {
  return columnFilterCount(key) > 0
}

function columnFilterTitle(key) {
  const title = SORT_COLUMNS[key]?.title || ''
  const count = columnFilterCount(key)
  return count ? `Фильтр по «${title}»: активно ${count}` : `Фильтр по «${title}»`
}

function resetColumn(key) {
  if (key === 'name') {
    filters.name = ''
    filters.status = ''
  } else if (key === 'type') {
    filters.type = ''
  } else if (key === 'created') {
    filters.createdFrom = ''
    filters.createdTo = ''
  } else if (key === 'updated') {
    filters.updatedFrom = ''
    filters.updatedTo = ''
  } else if (key === 'versions') {
    filters.versionsFrom = ''
    filters.versionsTo = ''
  }
}

function resetFilters() {
  for (const column of COLUMNS) resetColumn(column.key)
  filtersOpen.value = ''
}

function toggleFilter(key) {
  filtersOpen.value = filtersOpen.value === key ? '' : key
}

function closeFilters() {
  filtersOpen.value = ''
}

/** Закрыть поповер фильтра по клику вне него и по Escape. */
function onDocumentClick(event) {
  if (!filtersOpen.value) return
  const target = event.target
  if (!(target instanceof Element)) return
  if (target.closest('.reports-filter') || target.closest('.reports-table__filter-btn')) return
  filtersOpen.value = ''
}

function onKeydown(event) {
  if (event.key === 'Escape') filtersOpen.value = ''
}

function compareReports(a, b) {
  const meta = SORT_COLUMNS[sortKey.value]
  if (!meta) return 0
  const left = meta.value(a)
  const right = meta.value(b)
  if (meta.type === 'num') return (Number(left) - Number(right)) * (sortDir.value === 'desc' ? -1 : 1)
  return String(left).localeCompare(String(right), 'ru') * (sortDir.value === 'desc' ? -1 : 1)
}

const filteredReports = computed(() => {
  const query = nameQuery.value
  const list = reports.value.filter((report) => {
    if (query && !String(report.name || '').toLowerCase().includes(query)) return false
    if (!matchesStatus(report)) return false
    if (filters.type && String(report.type || '') !== filters.type) return false
    if (
      (filters.createdFrom || filters.createdTo)
      && !inDateRange(report.createdAt, filters.createdFrom, filters.createdTo)
    ) return false
    if (
      (filters.updatedFrom || filters.updatedTo)
      && !inDateRange(report.updatedAt, filters.updatedFrom, filters.updatedTo)
    ) return false
    return inNumberRange(report.versionsCount, filters.versionsFrom, filters.versionsTo)
  })
  if (!sortKey.value || !SORT_COLUMNS[sortKey.value]) return list
  return [...list].sort(compareReports)
})

/** Три состояния: по возрастанию → по убыванию → исходный порядок сервера. */
function toggleSort(key) {
  if (!SORT_COLUMNS[key]) return
  if (sortKey.value !== key) {
    sortKey.value = key
    sortDir.value = 'asc'
  } else if (sortDir.value === 'asc') {
    sortDir.value = 'desc'
  } else {
    sortKey.value = ''
    sortDir.value = ''
  }
}

function sortIndicator(key) {
  if (sortKey.value !== key) return '↕'
  return sortDir.value === 'asc' ? '↑' : '↓'
}

function sortTitle(key) {
  const meta = SORT_COLUMNS[key]
  if (!meta) return ''
  if (sortKey.value !== key) return `Сортировать по «${meta.title}» (по возрастанию)`
  if (sortDir.value === 'asc') return `Сортировать по «${meta.title}» (по убыванию)`
  return `Убрать сортировку по «${meta.title}»`
}

function ariaSort(key) {
  if (sortKey.value !== key) return 'none'
  return sortDir.value === 'asc' ? 'ascending' : 'descending'
}

function openReport(report) {
  if (!report?.id) return
  navigate(`/reports/${report.id}/general`)
}

function openCreateDialog() {
  createError.value = ''
  dialogOpen.value = true
}

function closeCreateDialog() {
  if (creating.value) return
  dialogOpen.value = false
  createError.value = ''
}

async function onCreate({ name, type, copyFromId }) {
  createError.value = ''
  try {
    const result = await createReport({ name, type, copyFromId })
    dialogOpen.value = false
    showToast(
      copyFromId ? `Отчёт «${result.report.name}» создан как копия` : `Отчёт «${result.report.name}» создан`,
      'success',
    )
    navigate(`/reports/${result.report.id}/general`)
  } catch (err) {
    createError.value = err.message || 'Не удалось создать отчёт'
  }
}

function refreshList() {
  /* Ручное обновление/повтор после ошибки — всегда свежий запрос, даже если
     предыдущий список ещё в полёте (dedupe in-flight в loadReportsList). */
  loadReportsList({ force: true })
}

function statusLabel(report) {
  if (report.needsRecalc) return 'требуется пересчёт'
  if (report.hasNewerVersions) return 'есть новые версии'
  return ''
}

/* ---------------- версии отчёта (как версии моделей) ---------------- */

function isVersionsOpen(report) {
  return expandedReportId.value === report.id
}

function versionsOf(report) {
  return versionsCache[report.id] || null
}

async function toggleVersions(report) {
  if (isVersionsOpen(report)) {
    expandedReportId.value = null
    return
  }
  expandedReportId.value = report.id
  if (versionsCache[report.id]) return
  await loadVersions(report.id)
}

async function loadVersions(reportId) {
  versionsLoadingId.value = reportId
  versionsError.value = ''
  try {
    const result = await api.reportVersions(reportId)
    versionsCache[reportId] = {
      items: result.items || [],
      total: result.total || 0,
      currentVersionIndex: result.currentVersionIndex ?? null,
    }
  } catch (err) {
    versionsError.value = err.message
    versionsCache[reportId] = { items: [], total: 0, error: err.message }
  } finally {
    if (versionsLoadingId.value === reportId) versionsLoadingId.value = null
  }
}

function retryVersions(report) {
  delete versionsCache[report.id]
  loadVersions(report.id)
}

async function saveVersion(report) {
  if (savingVersionId.value) return
  savingVersionId.value = report.id
  try {
    const result = await api.reportVersionCreate(report.id, null)
    if (result.created) {
      showToast(`Версия v${result.version.versionIndex} сохранена`, 'success')
    } else {
      showToast('Изменений с последней версии нет — новая версия не создана', 'info', 4000)
    }
    await loadVersions(report.id)
    await loadReportsList({ force: true })
  } catch (err) {
    showToast(`Не удалось сохранить версию: ${err.message}`, 'error', 7000)
  } finally {
    savingVersionId.value = null
  }
}

async function restoreVersion(report, version) {
  if (!version?.versionIndex || restoringVersionId.value) return
  const ok = window.confirm(
    `Восстановить отчёт «${report.name}» из версии v${version.versionIndex} от ${fmtDateTime(version.createdAt)}?\n\n`
      + 'Текущие настройки, листы, позиции и снимок моделей будут заменены, совпадения пересчитываются. '
      + 'История версий сохранится: восстановление добавит новую версию сверху.',
  )
  if (!ok) return
  restoringVersionId.value = version.versionIndex
  try {
    await api.reportVersionRestore(report.id, version.versionIndex)
    showToast(`Отчёт восстановлен из версии v${version.versionIndex}`, 'success')
    await loadVersions(report.id)
    await loadReportsList({ force: true })
    if (appState.reportId && String(appState.reportId) === String(report.id)) {
      navigate(`/reports/${report.id}/general`)
    }
  } catch (err) {
    showToast(`Не удалось восстановить версию: ${err.message}`, 'error', 7000)
  } finally {
    restoringVersionId.value = null
  }
}

onMounted(() => {
  loadReportsList()
  document.addEventListener('click', onDocumentClick)
  document.addEventListener('keydown', onKeydown)
})

onBeforeUnmount(() => {
  document.removeEventListener('click', onDocumentClick)
  document.removeEventListener('keydown', onKeydown)
})
</script>

<template>
  <div class="reports-page">
    <div class="page-titlebar">
      <h1 class="page-titlebar__title">Отчёты</h1>
      <div class="page-titlebar__meta">
        <span class="page-titlebar__count">{{ fmtCount(reports.length, 'отчёт', 'отчёта', 'отчётов') }}</span>
        <button
          type="button"
          class="pbi-btn pbi-btn--primary pbi-btn--xs page-titlebar__create"
          title="Создать новый отчёт"
          @click="openCreateDialog"
        >
          <Icon name="plus" :size="11" />
          Создать отчёт
        </button>
      </div>
    </div>

    <section class="pbi-card reports-card">
      <header class="pbi-card__header">
        <Icon name="table" :size="14" class="reports-card__icon" />
        <span class="pbi-card__title">Все отчёты</span>
        <span class="pbi-badge pbi-badge--muted">
          {{ filteredReports.length }}<template v-if="hasActiveFilters"> / {{ reports.length }}</template>
        </span>
        <span class="pbi-card__spacer" />
        <span class="tiny muted reports-card__hint">
          Клик по строке открывает отчёт; воронка в заголовке столбца — фильтр
        </span>
        <button
          v-if="hasActiveFilters"
          type="button"
          class="pbi-btn pbi-btn--xs pbi-btn--ghost reports-card__reset"
          title="Сбросить все фильтры таблицы"
          @click="resetFilters"
        >
          <Icon name="close" :size="10" />
          Сбросить фильтры<template v-if="activeFilterCount"> ({{ activeFilterCount }})</template>
        </button>
      </header>

      <div v-if="loading && !reports.length" class="reports-state">
        <span class="pbi-spinner" />
        <span>Загрузка отчётов…</span>
      </div>

      <div v-else-if="error && !reports.length" class="reports-state reports-state--error">
        <EmptyState
          icon="warning"
          title="Не удалось загрузить отчёты"
          :text="error"
          action-label="Повторить"
          @action="refreshList"
        />
      </div>

      <div v-else-if="!reports.length" class="reports-state">
        <EmptyState
          icon="table"
          title="Отчётов пока нет"
          text="Создайте первый отчёт: пустой или как копию существующего."
          action-label="Создать отчёт"
          @action="openCreateDialog"
        />
      </div>

      <div v-else class="reports-table" role="table" aria-label="Отчёты">
        <div class="reports-table__head" role="row">
          <span
            v-for="column in COLUMNS"
            :key="column.key"
            role="columnheader"
            :aria-sort="ariaSort(column.key)"
          >
            <span class="reports-table__head-cell">
              <button
                type="button"
                class="reports-table__sort"
                :class="{ 'is-active': sortKey === column.key }"
                :title="sortTitle(column.key)"
                @click="toggleSort(column.key)"
              >
                {{ column.title }}
                <span class="reports-table__sort-ind">{{ sortIndicator(column.key) }}</span>
              </button>
              <button
                type="button"
                class="reports-table__filter-btn"
                :class="{ 'is-active': hasColumnFilter(column.key) }"
                :title="columnFilterTitle(column.key)"
                :aria-label="columnFilterTitle(column.key)"
                :aria-expanded="filtersOpen === column.key"
                @click.stop="toggleFilter(column.key)"
              >
                <Icon name="filter" :size="10" />
              </button>

              <div
                v-if="filtersOpen === column.key"
                class="reports-filter"
                :class="[
                  `reports-filter--${column.key}`,
                  { 'reports-filter--right': column.key === 'updated' || column.key === 'versions' },
                ]"
                role="dialog"
                :aria-label="`Фильтр по «${column.title}»`"
                @click.stop
              >
                <template v-if="column.key === 'name'">
                  <label class="reports-filter__field">
                    <span class="reports-filter__label">Имя содержит</span>
                    <input
                      v-model="filters.name"
                      type="search"
                      class="pbi-input"
                      placeholder="Например, Корпус"
                    />
                  </label>
                  <label class="reports-filter__field">
                    <span class="reports-filter__label">Статус</span>
                    <select v-model="filters.status" class="pbi-select">
                      <option
                        v-for="option in STATUS_FILTERS"
                        :key="option.value"
                        :value="option.value"
                      >
                        {{ option.label }}
                      </option>
                    </select>
                  </label>
                </template>

                <template v-else-if="column.key === 'type'">
                  <label class="reports-filter__field">
                    <span class="reports-filter__label">Тип отчёта</span>
                    <select v-model="filters.type" class="pbi-select">
                      <option value="">Все типы</option>
                      <option
                        v-for="option in typeOptions"
                        :key="option.value"
                        :value="option.value"
                      >
                        {{ option.label }}
                      </option>
                    </select>
                  </label>
                </template>

                <template v-else-if="column.key === 'created'">
                  <span class="reports-filter__label">Дата создания</span>
                  <div class="reports-filter__range">
                    <input
                      v-model="filters.createdFrom"
                      type="date"
                      class="pbi-input reports-filter__date"
                      aria-label="Создан с"
                      title="Создан с"
                    />
                    <span class="muted">—</span>
                    <input
                      v-model="filters.createdTo"
                      type="date"
                      class="pbi-input reports-filter__date"
                      aria-label="Создан по"
                      title="Создан по"
                    />
                  </div>
                </template>

                <template v-else-if="column.key === 'updated'">
                  <span class="reports-filter__label">Дата изменения</span>
                  <div class="reports-filter__range">
                    <input
                      v-model="filters.updatedFrom"
                      type="date"
                      class="pbi-input reports-filter__date"
                      aria-label="Изменён с"
                      title="Изменён с"
                    />
                    <span class="muted">—</span>
                    <input
                      v-model="filters.updatedTo"
                      type="date"
                      class="pbi-input reports-filter__date"
                      aria-label="Изменён по"
                      title="Изменён по"
                    />
                  </div>
                </template>

                <template v-else-if="column.key === 'versions'">
                  <span class="reports-filter__label">Число версий</span>
                  <div class="reports-filter__range">
                    <input
                      v-model="filters.versionsFrom"
                      type="number"
                      min="0"
                      step="1"
                      class="pbi-input"
                      placeholder="от"
                      aria-label="Версий от"
                    />
                    <span class="muted">—</span>
                    <input
                      v-model="filters.versionsTo"
                      type="number"
                      min="0"
                      step="1"
                      class="pbi-input"
                      placeholder="до"
                      aria-label="Версий до"
                    />
                  </div>
                </template>

                <div class="reports-filter__actions">
                  <button
                    type="button"
                    class="pbi-btn pbi-btn--xs pbi-btn--ghost"
                    :disabled="!hasColumnFilter(column.key)"
                    @click="resetColumn(column.key)"
                  >
                    Сбросить
                  </button>
                  <button type="button" class="pbi-btn pbi-btn--xs pbi-btn--primary" @click="closeFilters">
                    Готово
                  </button>
                </div>
              </div>
            </span>
          </span>
          <span class="reports-table__chevron" aria-hidden="true" />
        </div>

        <div v-if="!filteredReports.length" class="reports-state reports-state--table">
          <EmptyState
            icon="search"
            title="Отчёты не найдены"
            text="Измените фильтры столбцов или сбросьте их."
            action-label="Сбросить фильтры"
            @action="resetFilters"
          />
        </div>

        <template v-for="report in filteredReports" :key="report.id">
          <div
            class="reports-table__row"
            :class="{ 'is-expanded': isVersionsOpen(report) }"
            role="row"
            tabindex="0"
            :title="`Открыть отчёт «${report.name}»`"
            @click="openReport(report)"
            @keydown.enter.self.prevent="openReport(report)"
          >
            <span class="reports-table__name" role="cell">
              <span class="reports-table__name-line">
                <Icon name="table" :size="12" class="reports-table__row-icon" />
                <span class="ellipsis">{{ report.name }}</span>
                <span
                  v-if="statusLabel(report)"
                  class="pbi-badge"
                  :class="report.needsRecalc ? 'pbi-badge--warn' : 'pbi-badge--accent'"
                >
                  {{ statusLabel(report) }}
                </span>
              </span>
              <span class="reports-table__sub tiny muted">
                {{ fmtInt(report.positionsCount) }} поз. ·
                {{ fmtModelsCount(report.modelsCount) }} ·
                {{ fmtInt(report.elements) }} эл. ·
                {{ fmtCount(report.versionsCount || 0, 'версия', 'версии', 'версий') }}
              </span>
            </span>
            <span class="reports-table__type" role="cell">
              <span class="pbi-badge pbi-badge--muted">
                {{ report.typeLabel || report.type || '—' }}
              </span>
            </span>
            <span class="reports-table__date" role="cell">
              <Icon name="clock" :size="11" />
              {{ fmtDateTime(report.createdAt) }}
            </span>
            <span class="reports-table__date" role="cell">
              <Icon name="refresh" :size="11" />
              {{ fmtDateTime(report.updatedAt) }}
            </span>
            <span class="reports-table__versions" role="cell">
              <button
                type="button"
                class="reports-table__versions-btn"
                :class="{ 'is-open': isVersionsOpen(report) }"
                :aria-expanded="isVersionsOpen(report)"
                :title="
                  isVersionsOpen(report)
                    ? 'Скрыть версии отчёта'
                    : 'Показать историю версий отчёта'
                "
                @click.stop="toggleVersions(report)"
              >
                <Icon name="layers" :size="10" />
                <span class="num">{{ fmtInt(report.versionsCount || 0) }}</span>
                <Icon :name="isVersionsOpen(report) ? 'chevronUp' : 'chevronDown'" :size="9" />
              </button>
            </span>
            <Icon name="chevronRight" :size="11" class="reports-table__chevron" />
          </div>

          <div v-if="isVersionsOpen(report)" class="report-versions" role="row">
            <div class="report-versions__panel">
              <div class="report-versions__header">
                <Icon name="layers" :size="12" class="muted" />
                <span class="semibold">Версии отчёта</span>
                <span class="pbi-badge pbi-badge--muted">
                  {{ versionsOf(report)?.total ?? report.versionsCount ?? 0 }}
                </span>
                <span class="tiny muted">
                  Снимки сохраняются автоматически при изменениях и вручную
                </span>
                <span class="pbi-card__spacer" />
                <button
                  type="button"
                  class="pbi-btn pbi-btn--xs"
                  :disabled="savingVersionId === report.id"
                  title="Сохранить текущее состояние отчёта как версию"
                  @click="saveVersion(report)"
                >
                  <span v-if="savingVersionId === report.id" class="pbi-spinner pbi-spinner--sm" />
                  <Icon v-else name="plus" :size="10" />
                  Сохранить версию
                </button>
              </div>

              <div v-if="versionsLoadingId === report.id" class="report-versions__state">
                <span class="pbi-spinner pbi-spinner--sm" /> Загрузка версий…
              </div>
              <div
                v-else-if="versionsOf(report)?.error"
                class="report-versions__state report-versions__state--error"
              >
                <Icon name="warning" :size="12" />
                <span class="grow">{{ versionsError }}</span>
                <button type="button" class="pbi-btn pbi-btn--xs" @click="retryVersions(report)">
                  Повторить
                </button>
              </div>
              <div v-else-if="!versionsOf(report)?.items?.length" class="report-versions__state muted">
                Версий пока нет — они появятся после первого изменения отчёта.
              </div>
              <div v-else class="report-versions__list">
                <div
                  v-for="version in versionsOf(report).items"
                  :key="version.versionIndex"
                  class="report-versions__item"
                  :class="{ 'is-current': version.current }"
                >
                  <span class="report-versions__index semibold">v{{ version.versionIndex }}</span>
                  <span class="report-versions__date muted">{{ fmtDateTime(version.createdAt) }}</span>
                  <span class="pbi-badge pbi-badge--muted">{{ version.reasonLabel }}</span>
                  <span
                    class="report-versions__label ellipsis"
                    :title="version.label || version.reasonLabel"
                  >
                    {{ version.label || '' }}
                  </span>
                  <span class="report-versions__stats tiny muted">
                    {{ fmtInt(version.positionsCount) }} поз. ·
                    {{ fmtModelsCount(version.modelsCount) }} ·
                    {{ fmtInt(version.elements) }} эл.
                  </span>
                  <span v-if="version.current" class="pbi-badge pbi-badge--good">текущая</span>
                  <span v-else-if="version.sameAsCurrent" class="pbi-badge pbi-badge--muted">
                    как текущая
                  </span>
                  <span class="pbi-card__spacer" />
                  <button
                    type="button"
                    class="pbi-btn pbi-btn--xs pbi-btn--ghost"
                    :disabled="restoringVersionId !== null"
                    :title="`Восстановить отчёт из версии v${version.versionIndex}`"
                    @click="restoreVersion(report, version)"
                  >
                    <span
                      v-if="restoringVersionId === version.versionIndex"
                      class="pbi-spinner pbi-spinner--sm"
                    />
                    <Icon v-else name="sync" :size="10" />
                    Восстановить
                  </button>
                </div>
              </div>
            </div>
          </div>
        </template>
      </div>
    </section>

    <ReportCreateDialog
      :open="dialogOpen"
      :reports="reports"
      :types="reportTypes"
      :default-copy-id="defaultCopyId"
      :creating="creating"
      :error="createError"
      @close="closeCreateDialog"
      @create="onCreate"
    />
  </div>
</template>

<style scoped>
.reports-page {
  display: flex;
  flex-direction: column;
  gap: var(--pbi-gap);
  flex: 1;
  min-height: 0;
}

.page-titlebar {
  display: flex;
  align-items: center;
  gap: 12px;
  flex: none;
  height: var(--pbi-page-title-h);
  padding: 0 12px;
  border-radius: var(--pbi-radius);
  background: linear-gradient(90deg, #12239e 0%, #1a3bb5 60%, #118dff 140%);
  color: #ffffff;
  box-shadow: 0 1px 2px rgba(18, 35, 158, 0.25);
}

.page-titlebar__title {
  font-family: var(--pbi-font-display);
  font-size: var(--pbi-fs-page-title);
  font-weight: 700;
  letter-spacing: 0.1px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.page-titlebar__meta {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-left: auto;
  font-size: var(--pbi-fs-small);
  color: rgba(255, 255, 255, 0.82);
  min-width: 0;
}

.page-titlebar__count {
  white-space: nowrap;
  color: rgba(255, 255, 255, 0.7);
  font-size: var(--pbi-fs-label);
}

.page-titlebar__create {
  height: 24px;
  border-color: rgba(255, 255, 255, 0.6);
  background: rgba(255, 255, 255, 0.18);
  color: #ffffff;
}

.page-titlebar__create:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.3);
  border-color: #ffffff;
}

.reports-card {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

.reports-card__icon {
  color: var(--pbi-accent);
}

.reports-card__hint {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.reports-card__reset {
  height: 20px;
  flex: none;
}

.reports-state {
  flex: 1;
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  color: var(--pbi-fg-2);
}

.reports-state--error {
  color: var(--pbi-fg);
}

.reports-state--table {
  min-height: 200px;
  border-bottom: 1px solid var(--pbi-border);
}

.reports-table {
  flex: 1;
  min-height: 0;
  overflow: auto;
  display: flex;
  flex-direction: column;
}

.reports-table__head,
.reports-table__row {
  display: grid;
  grid-template-columns: minmax(280px, 1fr) 120px 160px 160px 100px 18px;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 0 12px;
}

.reports-table__head {
  position: sticky;
  top: 0;
  z-index: 1;
  height: 30px;
  border-bottom: 1px solid var(--pbi-border);
  background: var(--pbi-surface-alt);
  color: var(--pbi-fg-2);
  font-size: var(--pbi-fs-label);
  text-align: left;
}

.reports-table__head > span {
  min-width: 0;
}

.reports-table__head-cell {
  position: relative;
  display: flex;
  align-items: center;
  gap: 2px;
  min-width: 0;
}

.reports-table__sort {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  min-width: 0;
  max-width: 100%;
  padding: 0;
  border: none;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;
}

.reports-table__filter-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  padding: 0;
  border: none;
  border-radius: 2px;
  background: transparent;
  color: var(--pbi-fg-3, #a19f9d);
  flex: none;
  cursor: pointer;
}

.reports-table__filter-btn:hover {
  color: var(--pbi-accent-dark);
  background: var(--pbi-accent-soft);
}

.reports-table__filter-btn.is-active {
  color: var(--pbi-accent);
  background: var(--pbi-accent-soft);
}

/* поповер фильтра столбца — раскрывается прямо в таблице */
.reports-filter {
  position: absolute;
  top: 24px;
  left: 0;
  z-index: 30;
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: 240px;
  padding: 10px;
  border: 1px solid var(--pbi-border);
  border-radius: var(--pbi-radius);
  background: var(--pbi-surface);
  box-shadow: var(--pbi-shadow-pop);
  color: var(--pbi-fg);
  font-size: var(--pbi-fs-body);
  text-align: left;
  cursor: default;
}

.reports-filter--created,
.reports-filter--updated {
  width: 280px;
}

.reports-filter--right {
  left: auto;
  right: 0;
}

.reports-filter__field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.reports-filter__label {
  font-size: var(--pbi-fs-label);
  color: var(--pbi-fg-2);
}

.reports-filter__field .pbi-input,
.reports-filter__field .pbi-select {
  width: 100%;
  height: 26px;
  font-size: var(--pbi-fs-small);
}

.reports-filter__range {
  display: flex;
  align-items: center;
  gap: 6px;
}

.reports-filter__range .pbi-input {
  flex: 1 1 0;
  min-width: 0;
  height: 26px;
  font-size: var(--pbi-fs-small);
}

.reports-filter__actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
  padding-top: 6px;
  border-top: 1px solid var(--pbi-border);
}

.reports-table__sort:hover {
  color: var(--pbi-accent-dark);
  text-decoration: underline;
  text-underline-offset: 2px;
}

.reports-table__sort.is-active {
  color: var(--pbi-accent-dark);
}

.reports-table__sort-ind {
  width: 10px;
  color: var(--pbi-fg-3, #a19f9d);
  font-size: 10px;
  text-align: center;
  flex: none;
}

.reports-table__sort.is-active .reports-table__sort-ind {
  color: var(--pbi-accent);
  font-weight: 700;
}

.reports-table__row {
  min-height: 50px;
  border: none;
  border-bottom: 1px solid var(--pbi-border);
  background: var(--pbi-surface);
  color: var(--pbi-fg);
  text-align: left;
  cursor: pointer;
}

.reports-table__row:hover {
  background: var(--pbi-bg);
}

.reports-table__row.is-expanded {
  background: var(--pbi-accent-tint);
  border-bottom-color: rgba(17, 141, 255, 0.18);
}

.reports-table__row:focus-visible {
  outline-offset: -2px;
}

.reports-table__name {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.reports-table__name-line {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  font-family: var(--pbi-font-semibold);
  font-weight: 600;
}

.reports-table__row-icon {
  color: var(--pbi-accent);
}

.reports-table__sub {
  padding-left: 18px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.reports-table__type {
  display: flex;
  align-items: center;
  min-width: 0;
}

.reports-table__date {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--pbi-fg-2);
  font-size: var(--pbi-fs-small);
  white-space: nowrap;
}

.reports-table__versions {
  display: flex;
  align-items: center;
}

.reports-table__versions-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  padding: 0 7px;
  border: 1px solid var(--pbi-border);
  border-radius: 11px;
  background: var(--pbi-surface);
  color: var(--pbi-fg-2);
  font-size: var(--pbi-fs-label);
  white-space: nowrap;
}

.reports-table__versions-btn:hover {
  border-color: var(--pbi-accent);
  color: var(--pbi-accent-dark);
  background: var(--pbi-accent-soft);
}

.reports-table__versions-btn.is-open {
  border-color: var(--pbi-accent);
  background: var(--pbi-accent-soft);
  color: var(--pbi-accent-dark);
}

.reports-table__chevron {
  color: var(--pbi-fg-3, #a19f9d);
}

/* история версий отчёта */
.report-versions {
  border-bottom: 1px solid var(--pbi-border);
  background: var(--pbi-surface-alt);
}

.report-versions__panel {
  padding: 8px 12px 10px 34px;
}

.report-versions__header {
  display: flex;
  align-items: center;
  gap: 7px;
  margin-bottom: 6px;
  font-size: var(--pbi-fs-body);
}

.report-versions__state {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 8px;
  font-size: var(--pbi-fs-small);
  color: var(--pbi-fg-2);
}

.report-versions__state--error {
  color: #8a2c38;
}

.report-versions__list {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.report-versions__item {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 27px;
  padding: 2px 8px;
  border-radius: var(--pbi-radius-sm);
  font-size: var(--pbi-fs-small);
}

.report-versions__item:hover {
  background: var(--pbi-surface);
}

.report-versions__item.is-current {
  background: var(--pbi-accent-soft);
}

.report-versions__index {
  width: 36px;
  flex: none;
}

.report-versions__date {
  width: 126px;
  flex: none;
}

.report-versions__label {
  flex: 0 1 190px;
  min-width: 60px;
  color: var(--pbi-fg-2);
}

.report-versions__stats {
  flex: none;
  white-space: nowrap;
}

@media (max-width: 1100px) {
  .reports-table__head,
  .reports-table__row {
    grid-template-columns: minmax(220px, 1fr) 110px 150px 100px 18px;
  }
  .reports-table__head > span:nth-child(4),
  .reports-table__row .reports-table__date:nth-child(4) {
    display: none;
  }
  .reports-card__hint {
    display: none;
  }
  .report-versions__label {
    display: none;
  }
}

@media (max-width: 900px) {
  .reports-table__head,
  .reports-table__row {
    grid-template-columns: minmax(200px, 1fr) 110px 100px 18px;
  }
  .reports-table__head > span:nth-child(3),
  .reports-table__row .reports-table__date:nth-child(3) {
    display: none;
  }
  .reports-filter {
    width: 220px;
  }
  .reports-filter--created,
  .reports-filter--updated {
    width: 260px;
  }
}
</style>
