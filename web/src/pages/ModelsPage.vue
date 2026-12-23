<script setup>
import { computed, onMounted, reactive, ref, watch } from 'vue'

import { api } from '@/api'
import { apiState } from '@/api/state'
import {
  appState,
  loadModels,
  navigate,
  setModelsPage,
  setModelsPageSize,
  setModelsSearch,
  setModelsSort,
} from '@/stores/app'
import { fmtDate, fmtDateTime, fmtInt } from '@/utils/format'
import Icon from '@/components/common/Icon.vue'
import EmptyState from '@/components/common/EmptyState.vue'

const expandedModelId = ref(null)
const versionsCache = reactive({})
const versionsLoadingId = ref(null)
const versionsError = ref('')

/* ---------------- серверная сортировка списка моделей ---------------- */
const SORT_COLUMNS = {
  name: { title: 'Модель' },
  versions: { title: 'Версий' },
  date: { title: 'Последняя версия' },
  elements: { title: 'Элементов' },
}

const modelsSortKey = computed(() => appState.modelsSortKey || '')
const modelsSortDir = computed(() => appState.modelsSortDir || '')

function sortIndicator(key) {
  if (modelsSortKey.value !== key) return '↕'
  return modelsSortDir.value === 'asc' ? '↑' : '↓'
}

function sortTitle(key) {
  const meta = SORT_COLUMNS[key]
  if (!meta) return ''
  if (modelsSortKey.value !== key) return `Сортировать по «${meta.title}» (по возрастанию)`
  if (modelsSortDir.value === 'asc') return `Сортировать по «${meta.title}» (по убыванию)`
  return `Убрать сортировку по «${meta.title}»`
}

function toggleModelsSort(key) {
  setModelsSort(key)
}

const total = computed(() => appState.modelsTotal)
const pageCount = computed(() => Math.max(1, Math.ceil(total.value / appState.modelsPageSize)))
const rangeFrom = computed(() =>
  total.value ? (appState.modelsPage - 1) * appState.modelsPageSize + 1 : 0,
)
const rangeTo = computed(() => Math.min(total.value, appState.modelsPage * appState.modelsPageSize))

const token = computed(() => appState.status?.token || null)
const tokenValid = computed(() => !!token.value?.valid)
const activeSource = computed(() => appState.status?.activeSource || 'tangl')
const isBimContour = computed(() => activeSource.value === 'bimcontour')
const nativeInfo = computed(() => appState.status?.sources?.bimcontour || null)
const sourceLabel = computed(() => {
  if (isBimContour.value) return 'BimContour (данные из Revit)'
  return activeSource.value === 'dwh' ? 'DWH (резервный)' : 'Tangl Cloud'
})
const emptyModelsHint = computed(() => (
  isBimContour.value
    ? 'В хранилище BimContour пока нет моделей. Откройте модель в Revit и выгрузите её кнопкой «BimContour BI» на ленте BimContour — модель появится здесь.'
    : 'Измените поисковый запрос или нажмите «Обновить список», чтобы перечитать каталог моделей.'
))
const demo = computed(() => apiState.mode === 'mock')

const pageNumbers = computed(() => {
  const current = appState.modelsPage
  const count = pageCount.value
  const pages = new Set([1, count, current - 1, current, current + 1])
  return [...pages].filter((p) => p >= 1 && p <= count).sort((a, b) => a - b)
})

function isExpanded(model) {
  return expandedModelId.value === model.id
}

async function toggleModel(model) {
  if (expandedModelId.value === model.id) {
    expandedModelId.value = null
    return
  }
  expandedModelId.value = model.id
  if (versionsCache[model.id]) return
  await loadVersions(model.id)
}

async function loadVersions(modelId) {
  versionsLoadingId.value = modelId
  versionsError.value = ''
  try {
    const result = await api.modelVersions(modelId)
    versionsCache[modelId] = { items: result.items || [] }
  } catch (error) {
    versionsError.value = error.message
    versionsCache[modelId] = { items: [], error: error.message }
  } finally {
    versionsLoadingId.value = null
  }
}

function modelVersions(model) {
  const cached = versionsCache[model.id]
  if (cached?.items?.length) return cached.items
  return model.versions || []
}

function onOpenModel(model, version = null) {
  const chosen = version || model.latest || null
  navigate(`/models/${encodeURIComponent(model.id)}${chosen?.id ? `/${encodeURIComponent(chosen.id)}` : ''}`)
}

function onSearchInput(event) {
  setModelsSearch(event.target.value)
}

function changePage(page) {
  if (page < 1 || page > pageCount.value || page === appState.modelsPage) return
  setModelsPage(page)
}

function onPageSize(event) {
  setModelsPageSize(event.target.value)
}

function formatUpdatedAt() {
  return appState.modelsUpdatedAt ? fmtDateTime(appState.modelsUpdatedAt) : '—'
}

function retryVersions(model) {
  delete versionsCache[model.id]
  loadVersions(model.id)
}

watch(activeSource, () => {
  expandedModelId.value = null
  for (const key of Object.keys(versionsCache)) delete versionsCache[key]
})

async function refreshCatalog() {
  await loadModels({ refresh: true, force: true })
  for (const key of Object.keys(versionsCache)) delete versionsCache[key]
  if (expandedModelId.value) await loadVersions(expandedModelId.value)
}

onMounted(() => {
  if (!appState.models.length) loadModels()
})
</script>

<template>
  <div class="models-page">
    <div class="page-titlebar">
      <h1 class="page-titlebar__title">Модели и синхронизация</h1>
      <div class="page-titlebar__meta">
        <span v-if="demo" class="pbi-badge pbi-badge--warn">Демо-данные</span>
        <span class="page-titlebar__meta-text">
          {{ fmtInt(total) }} моделей · обновлено {{ formatUpdatedAt() }}
        </span>
        <input
          class="pbi-input pbi-input--search models-page__search"
          placeholder="Поиск по названию"
          :value="appState.modelsSearch"
          @input="onSearchInput"
        />
      </div>
    </div>

    <!-- статус данных: токен, источник, наборы, каталог -->
    <div class="models-status">
      <div v-if="!isBimContour" class="models-status__item">
        <span class="pbi-dot" :class="tokenValid ? 'pbi-dot--good' : 'pbi-dot--bad'" />
        <span class="models-status__label">Токен Tangl</span>
        <span class="models-status__value">
          <template v-if="token">
            {{ tokenValid ? 'действует до ' + fmtDateTime(token.expiresAt) : 'истёк — обновите в Revit' }}
          </template>
          <template v-else>нет данных</template>
        </span>
      </div>
      <div v-else class="models-status__item">
        <span class="pbi-dot pbi-dot--good" />
        <span class="models-status__label">Хранилище BimContour</span>
        <span class="models-status__value">
          {{ fmtInt(nativeInfo?.models || 0) }} моделей · {{ fmtInt(nativeInfo?.versions || 0) }} версий ·
          {{ fmtInt(nativeInfo?.elements || 0) }} элементов
        </span>
      </div>
      <div class="models-status__item">
        <Icon name="database" :size="13" class="muted" />
        <span class="models-status__label">Источник</span>
        <span class="models-status__value">
          {{ sourceLabel }}
          <span v-if="isBimContour" class="muted">· выгрузки плагина BimContour BI</span>
        </span>
      </div>
      <div class="models-status__item">
        <Icon name="table" :size="13" class="muted" />
        <span class="models-status__label">Моделей в каталоге</span>
        <span class="models-status__value num">{{ fmtInt(total) }}</span>
      </div>
    </div>

    <section class="pbi-card models-table-card">
      <header class="pbi-card__header">
        <span class="pbi-card__title">Список моделей</span>
        <span class="pbi-badge pbi-badge--muted">{{ fmtInt(total) }}</span>
        <span class="pbi-card__spacer" />
        <button type="button" class="pbi-btn pbi-btn--sm" :disabled="appState.modelsLoading" @click="refreshCatalog">
          <span v-if="appState.modelsRefreshing" class="pbi-spinner pbi-spinner--sm" />
          <Icon v-else name="refresh" :size="11" />
          Обновить список
        </button>
      </header>

      <div class="models-table-card__body">
        <EmptyState
          v-if="appState.modelsError"
          icon="warning"
          compact
          title="Не удалось загрузить список моделей"
          :text="appState.modelsError"
          action-label="Повторить"
          @action="loadModels()"
        />
        <EmptyState
          v-else-if="!appState.models.length && appState.modelsLoading"
          icon="database"
          compact
          title="Загрузка моделей…"
        />
        <EmptyState
          v-else-if="!appState.models.length"
          icon="database"
          compact
          title="Модели не найдены"
          :text="emptyModelsHint"
        />

        <table v-else class="models-table">
          <colgroup>
            <col class="models-table__col-toggle" />
            <col />
            <col class="models-table__col-count" />
            <col class="models-table__col-version" />
            <col class="models-table__col-count" />
            <col v-if="isBimContour" class="models-table__col-actions" />
          </colgroup>
          <thead>
            <tr>
              <th />
              <th>
                <button
                  type="button"
                  class="models-table__sort"
                  :class="{ 'is-active': modelsSortKey === 'name' }"
                  :title="sortTitle('name')"
                  @click="toggleModelsSort('name')"
                >
                  Модель <span class="models-table__sort-ind">{{ sortIndicator('name') }}</span>
                </button>
              </th>
              <th>
                <button
                  type="button"
                  class="models-table__sort"
                  :class="{ 'is-active': modelsSortKey === 'versions' }"
                  :title="sortTitle('versions')"
                  @click="toggleModelsSort('versions')"
                >
                  Версий <span class="models-table__sort-ind">{{ sortIndicator('versions') }}</span>
                </button>
              </th>
              <th>
                <button
                  type="button"
                  class="models-table__sort"
                  :class="{ 'is-active': modelsSortKey === 'date' }"
                  :title="sortTitle('date')"
                  @click="toggleModelsSort('date')"
                >
                  Последняя версия <span class="models-table__sort-ind">{{ sortIndicator('date') }}</span>
                </button>
              </th>
              <th>
                <button
                  type="button"
                  class="models-table__sort"
                  :class="{ 'is-active': modelsSortKey === 'elements' }"
                  :title="sortTitle('elements')"
                  @click="toggleModelsSort('elements')"
                >
                  Элементов <span class="models-table__sort-ind">{{ sortIndicator('elements') }}</span>
                </button>
              </th>
              <th v-if="isBimContour">Действия</th>
            </tr>
          </thead>
          <tbody>
            <template v-for="model in appState.models" :key="model.id">
              <tr
                class="models-table__row"
                :class="{ 'is-expanded': isExpanded(model) }"
                @click="toggleModel(model)"
              >
                <td class="models-table__toggle">
                  <Icon :name="isExpanded(model) ? 'chevronDown' : 'chevronRight'" :size="11" />
                </td>
                <td class="models-table__name">
                  <span class="ellipsis" :title="model.name">{{ model.name }}</span>
                </td>
                <td class="num">{{ fmtInt(model.versionsCount) }}</td>
                <td class="nowrap">
                  <template v-if="model.latest">
                    <span class="semibold">v{{ model.latest.versionIndex }}</span>
                    <span class="muted"> · {{ fmtDate(model.latest.date) }}</span>
                  </template>
                  <span v-else class="muted">—</span>
                </td>
                <td class="num">{{ fmtInt(model.latest?.totalElementsCount) }}</td>
                <td v-if="isBimContour" class="models-table__actions" @click.stop>
                  <button
                    type="button"
                    class="pbi-btn pbi-btn--sm pbi-btn--ghost"
                    title="Открыть 3D-модель и посмотреть свойства элементов"
                    @click="onOpenModel(model)"
                  >
                    <Icon name="cube" :size="11" />
                    Открыть
                  </button>
                </td>
              </tr>

              <tr v-if="isExpanded(model)" class="models-table__versions">
                <td :colspan="isBimContour ? 6 : 5">
                  <div class="versions">
                    <div class="versions__header">
                      <Icon name="layers" :size="12" class="muted" />
                      <span class="semibold">Версии {{ model.name }}</span>
                      <span class="tiny muted">· выбрано {{ model.versionsCount }} версий</span>
                    </div>

                    <div v-if="versionsLoadingId === model.id" class="versions__loading">
                      <span class="pbi-spinner pbi-spinner--sm" /> Загрузка версий…
                    </div>
                    <div v-else-if="versionsError && versionsCache[model.id]?.error" class="versions__error">
                      <Icon name="warning" :size="13" />
                      <span class="grow">{{ versionsError }}</span>
                      <button type="button" class="pbi-btn pbi-btn--xs" @click="retryVersions(model)">
                        Повторить
                      </button>
                    </div>
                    <div v-else class="versions__list">
                      <div
                        v-for="version in modelVersions(model)"
                        :key="version.id"
                        class="versions__item"
                      >
                        <span class="versions__index semibold">v{{ version.versionIndex }}</span>
                        <span class="versions__date muted">{{ fmtDate(version.date) }}</span>
                        <span class="versions__elements num">
                          {{ fmtInt(version.totalElementsCount) }} эл.
                        </span>
                        <span class="versions__id tiny muted">{{ version.id }}</span>
                        <span class="pbi-card__spacer" />
                        <button
                          v-if="isBimContour"
                          type="button"
                          class="pbi-btn pbi-btn--xs pbi-btn--ghost"
                          title="Открыть эту версию в 3D и посмотреть свойства элементов"
                          @click="onOpenModel(model, version)"
                        >
                          <Icon name="cube" :size="10" /> Открыть 3D
                        </button>
                      </div>
                      <div v-if="!modelVersions(model).length" class="versions__empty muted">
                        Версии не найдены
                      </div>
                    </div>
                  </div>
                </td>
              </tr>
            </template>
          </tbody>
        </table>
      </div>

      <footer class="models-table-card__footer">
        <span class="grow">
          <template v-if="appState.modelsLoading">
            <span class="pbi-spinner pbi-spinner--sm" /> Загрузка…
          </template>
          <template v-else>
            Показано {{ fmtInt(rangeFrom) }}–{{ fmtInt(rangeTo) }} из {{ fmtInt(total) }}
          </template>
        </span>
        <label class="models-page__page-size tiny muted">
          Строк:
          <select class="pbi-select" :value="appState.modelsPageSize" @change="onPageSize">
            <option :value="25">25</option>
            <option :value="50">50</option>
            <option :value="100">100</option>
          </select>
        </label>
        <div class="pagination">
          <button
            type="button"
            class="pbi-btn pbi-btn--icon pbi-btn--sm"
            :disabled="appState.modelsPage <= 1"
            @click="changePage(appState.modelsPage - 1)"
          >
            <Icon name="chevronLeft" :size="12" />
          </button>
          <button
            v-for="page in pageNumbers"
            :key="page"
            type="button"
            class="pbi-btn pbi-btn--sm pagination__page"
            :class="{ 'is-active': page === appState.modelsPage }"
            @click="changePage(page)"
          >
            {{ page }}
          </button>
          <button
            type="button"
            class="pbi-btn pbi-btn--icon pbi-btn--sm"
            :disabled="appState.modelsPage >= pageCount"
            @click="changePage(appState.modelsPage + 1)"
          >
            <Icon name="chevronRight" :size="12" />
          </button>
          <span class="tiny muted pagination__total">из {{ fmtInt(pageCount) }} стр.</span>
        </div>
      </footer>
    </section>
  </div>
</template>

<style scoped>
.models-page {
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
  white-space: nowrap;
}

.page-titlebar__meta {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-left: auto;
  min-width: 0;
}

.page-titlebar__meta-text {
  font-size: var(--pbi-fs-small);
  color: rgba(255, 255, 255, 0.82);
  white-space: nowrap;
}

.models-page__search {
  width: 240px;
  height: 26px;
  border-color: rgba(255, 255, 255, 0.45);
  background: rgba(255, 255, 255, 0.14);
  color: #ffffff;
}

.models-page__search::placeholder {
  color: rgba(255, 255, 255, 0.65);
}

.models-page__search:focus {
  border-color: #ffffff;
  box-shadow: 0 0 0 1px #ffffff;
}

/* статус */
.models-status {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: var(--pbi-gap);
  flex: none;
}

.models-status__item {
  display: flex;
  align-items: center;
  gap: 7px;
  min-height: 36px;
  padding: 6px 12px;
  background: var(--pbi-surface);
  border: 1px solid var(--pbi-border);
  border-radius: var(--pbi-radius);
  font-size: var(--pbi-fs-small);
  min-width: 0;
}

.models-status__label {
  color: var(--pbi-fg-2);
  white-space: nowrap;
}

.models-status__value {
  margin-left: auto;
  font-family: var(--pbi-font-semibold);
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* таблица */
.models-table-card {
  flex: 1;
  min-height: 0;
}

.models-table-card__body {
  flex: 1;
  min-height: 0;
  overflow: auto;
}

.models-table {
  width: 100%;
  border-collapse: separate;
  border-spacing: 0;
  table-layout: fixed;
  font-size: var(--pbi-fs-body);
}

.models-table__sort {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  max-width: 100%;
  padding: 0;
  border: none;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  border-radius: 2px;
}

.models-table__sort:hover {
  color: var(--pbi-accent-dark);
  text-decoration: underline;
  text-underline-offset: 2px;
}

.models-table__sort.is-active {
  color: var(--pbi-accent-dark);
}

.models-table__sort-ind {
  width: 10px;
  font-size: 10px;
  color: var(--pbi-fg-3);
  text-align: center;
  flex: none;
}

.models-table__sort.is-active .models-table__sort-ind {
  color: var(--pbi-accent);
  font-weight: 700;
}

.models-table__col-toggle {
  width: 26px;
}

.models-table__col-count {
  width: 92px;
}

.models-table__col-version {
  width: 170px;
}

.models-table__col-actions {
  width: 105px;
}

.models-table th {
  position: sticky;
  top: 0;
  z-index: 2;
  height: 28px;
  padding: 0 10px;
  background: var(--pbi-surface);
  border-bottom: 1px solid var(--pbi-border);
  font-family: var(--pbi-font-semibold);
  font-size: var(--pbi-fs-header);
  font-weight: 600;
  text-align: left;
  white-space: nowrap;
}

.models-table td {
  height: 28px;
  padding: 2px 10px;
  border-bottom: 1px solid var(--pbi-grid);
  white-space: nowrap;
}

.models-table__row {
  cursor: pointer;
}

.models-table__row:hover td {
  background: var(--pbi-bg);
}

.models-table__row.is-expanded td {
  background: var(--pbi-accent-tint);
  border-bottom-color: rgba(17, 141, 255, 0.18);
}

.models-table__toggle {
  color: var(--pbi-fg-2);
}

.models-table__name {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  overflow: hidden;
}

.models-table__actions {
  display: flex;
  align-items: center;
  gap: 4px;
}

.models-table__versions > td {
  height: auto;
  padding: 0;
  background: var(--pbi-surface-alt);
  white-space: normal;
}

.versions {
  padding: 8px 12px 10px 40px;
  border-bottom: 1px solid var(--pbi-border);
}

.versions__header {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 6px;
  font-size: var(--pbi-fs-body);
}

.versions__loading,
.versions__error {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px;
  font-size: var(--pbi-fs-small);
  color: var(--pbi-fg-2);
}

.versions__error {
  color: #8a2c38;
}

.versions__list {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.versions__item {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 26px;
  padding: 2px 8px;
  border-radius: var(--pbi-radius-sm);
  font-size: var(--pbi-fs-small);
}

.versions__item:hover {
  background: var(--pbi-surface);
}

.versions__index {
  width: 34px;
}

.versions__date {
  width: 82px;
}

.versions__elements {
  width: 110px;
}

.versions__id {
  max-width: 200px;
  overflow: hidden;
  text-overflow: ellipsis;
  font-family: Consolas, 'Courier New', monospace;
}

.versions__empty {
  padding: 8px;
  font-size: var(--pbi-fs-small);
}

/* подвал */
.models-table-card__footer {
  display: flex;
  align-items: center;
  gap: 12px;
  flex: none;
  min-height: 34px;
  padding: 3px 10px;
  border-top: 1px solid var(--pbi-border);
  background: var(--pbi-surface-alt);
  font-size: var(--pbi-fs-small);
  color: var(--pbi-fg-2);
}

.models-page__page-size {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.models-page__page-size .pbi-select {
  height: 24px;
  width: 62px;
  font-size: var(--pbi-fs-small);
}

.pagination {
  display: flex;
  align-items: center;
  gap: 2px;
}

.pagination__page {
  min-width: 26px;
  padding: 0 6px;
}

.pagination__total {
  margin-left: 6px;
}

@media (max-width: 1280px) {
  .models-page__search {
    width: 170px;
  }
  .page-titlebar__meta-text {
    display: none;
  }
}
</style>
