<script setup>
import { computed, ref } from 'vue'

import { apiState } from '@/api/state'
import {
  appState,
  currentSheetInfo,
  isNativeSet,
  isTanglViewerSet,
  loadGeneral,
  navigate,
  openElementsDrawer,
  selectRow,
  selectedSyncedModels,
  selectedUnsyncedModels,
  setBuilding,
  setIncludeEmpty,
  setReportDovnos,
  setSearch,
} from '@/stores/app'
import { syncSelectedModels } from '@/stores/sync'
import { fmtInt, shortModelName } from '@/utils/format'
import { resolveViewerKind } from '@/utils/viewer-kind'
import Icon from '@/components/common/Icon.vue'
import SplitPane from '@/components/common/SplitPane.vue'
import ModelPicker from '@/components/layout/ModelPicker.vue'
import BuildingSlicer from '@/components/general/BuildingSlicer.vue'
import MatrixTable from '@/components/general/MatrixTable.vue'
import ViewerPanel from '@/components/general/ViewerPanel.vue'
import BimContourViewerPanel from '@/components/general/BimContourViewerPanel.vue'

const matrixRef = ref(null)
/** Ключ localStorage с сохранённой шириной таблицы статей (доля контейнера). */
const SPLIT_STORAGE_KEY = 'bimcontour:reports:split-ratio'

const general = computed(() => appState.general)
/**
 * При активном источнике Tangl — всегда Tangl Viewer. BimContour Viewer показываем
 * только в режиме источника BimContour, когда в отчёте есть модели BimContour
 * и нет моделей Tangl для 3D.
 */
const showBimContourViewer = computed(() => {
  const synced = selectedSyncedModels()
  return resolveViewerKind({
    activeSource: appState.status?.activeSource,
    hasNativeModels: synced.some((model) => isNativeSet(model)),
    hasTanglViewerModels: synced.some((model) => isTanglViewerSet(model)),
  }) === 'bimcontour'
})
const rows = computed(() => general.value?.rows || [])
const buildings = computed(() => general.value?.buildings || [])
const sheet = computed(() => currentSheetInfo())
const isGeneralSheet = computed(() => (sheet.value?.id || 'general') === 'general')
const isTepSheet = computed(() => sheet.value?.id === 'tep')
const dovnosSource = computed(
  () => general.value?.dovnosSource || appState.report?.settings?.dovnosSource || 'service',
)
const externalDovnos = computed(() => dovnosSource.value === 'external')
const sheetPositionsTotal = computed(() => Number(sheet.value?.positionsCount) || 0)
/** Статьи листа — включённые позиции: выключенная позиция на странице листа не показывается. */
const sheetArticlesCount = computed(() => {
  const raw = sheet.value?.enabledPositionsCount
  return Number(raw === undefined || raw === null ? sheetPositionsTotal.value : raw) || 0
})
const sheetCountsKnown = computed(() => Array.isArray(appState.report?.sheets))
const sheetHasNoPositions = computed(
  () => sheetCountsKnown.value && !isGeneralSheet.value && sheetPositionsTotal.value === 0,
)
const sheetHasOnlyDisabledPositions = computed(
  () => sheetCountsKnown.value && !isGeneralSheet.value
    && sheetPositionsTotal.value > 0 && sheetArticlesCount.value === 0,
)
const pageTitle = computed(() => {
  if (isGeneralSheet.value) return 'Общий расчет объемов по бюджетным статьям'
  if (isTepSheet.value) return 'ТЭП: технико-экономические показатели'
  return `${sheet.value?.name || 'Лист'}: расчет объемов по бюджетным статьям`
})
const matrixTitle = computed(() => (isTepSheet.value ? 'Показатели ТЭП' : 'Бюджетные статьи'))

/* ---- мультивыбор моделей ---- */
const selectedModels = computed(() => appState.selectedModels)
const syncedModels = computed(() => selectedSyncedModels())
const unsyncedModels = computed(() => selectedUnsyncedModels())
const unsyncedNames = computed(() =>
  unsyncedModels.value.map((model) => shortModelName(model.modelName)),
)

const positionsCount = computed(() => {
  let count = 0
  const walk = (nodes) => {
    for (const node of nodes) {
      if (node.level >= 3 && !node.synthetic) count += 1
      if (node.children?.length) walk(node.children)
    }
  }
  walk(rows.value)
  return count || general.value?.meta?.positions || 0
})

const positionsLabel = computed(() =>
  positionsCount.value ? `${fmtInt(positionsCount.value)} поз.` : '—',
)

const hasSets = computed(() => (general.value?.activeSets || []).length > 0)
const noSelection = computed(() => !selectedModels.value.length)
const allUnsynced = computed(() => !noSelection.value && !syncedModels.value.length)

const emptyTitle = computed(() => {
  if (sheetHasNoPositions.value) return `На листе «${sheet.value?.name}» пока нет позиций`
  if (sheetHasOnlyDisabledPositions.value) return `На листе «${sheet.value?.name}» все позиции выключены`
  if (noSelection.value) return 'Модели не выбраны'
  if (allUnsynced.value) return 'Выбранные модели не загружены'
  return 'Нет данных по выбранному срезу'
})
const emptyText = computed(() => {
  if (sheetHasNoPositions.value) {
    return 'Создайте позиции для этого листа в конструкторе «Позиции» или перенесите их с другого листа — после сохранения они появятся здесь.'
  }
  if (sheetHasOnlyDisabledPositions.value) {
    const count = fmtInt(sheetPositionsTotal.value)
    return `Статей нет: ${count} ${sheetPositionsTotal.value === 1 ? 'позиция этого листа выключена' : 'позиции этого листа выключены'} в конструкторе «Позиции». Выключенные позиции не отбирают элементы — включите их, и статьи появятся здесь.`
  }
  if (noSelection.value) {
    return 'Выберите одну или несколько моделей в панели выбора над таблицей или на странице «Модели» — их данные сложатся в общий отчёт, а модели откроются в одной 3D-сцене.'
  }
  if (allUnsynced.value) {
    return `Нет синхронизированных данных: ${unsyncedNames.value.join(', ')}. Загрузите все выбранные модели одним запросом — после этого появятся KPI, матрица и 3D.`
  }
  return 'По выбранному корпусу и фильтрам нет элементов. Снимите срез или включите пустые позиции.'
})
const emptyAction = computed(() => {
  if (sheetHasNoPositions.value || sheetHasOnlyDisabledPositions.value) return 'Перейти в «Позиции»'
  if (noSelection.value) return 'Перейти к «Моделям»'
  if (allUnsynced.value) return 'Загрузить выбранные'
  return 'Сбросить фильтры'
})

const demo = computed(() => apiState.mode === 'mock')

function onEmptyAction() {
  if (sheetHasNoPositions.value || sheetHasOnlyDisabledPositions.value) {
    if (appState.reportId) navigate(`/reports/${appState.reportId}/positions`)
    return
  }
  if (noSelection.value) {
    navigate('/models')
    return
  }
  if (allUnsynced.value) {
    syncSelectedModels()
    return
  }
  setBuilding('')
  setSearch('')
}

function onSelect(row) {
  selectRow(row)
}

function onOpenElements(row) {
  openElementsDrawer(row)
}

/** «Довнос» из строки матрицы: сохранить корректировку и пересчитать BIM/итоги на клиенте. */
function onDovnosChange({ pathId, value }) {
  setReportDovnos(pathId, value)
}

function onSearchInput(event) {
  setSearch(event.target.value)
}

function onIncludeEmptyChange(event) {
  setIncludeEmpty(!event.target.checked)
}

defineExpose({ matrixRef })
</script>

<template>
  <div class="general-page">
    <!-- заголовок страницы, как текстовое поле 16pt bold в отчёте Power BI -->
    <div class="page-titlebar">
      <h1 class="page-titlebar__title">{{ pageTitle }}</h1>
      <div class="page-titlebar__meta">
        <span
          v-if="externalDovnos"
          class="page-titlebar__external"
          title="Довносы и значения ТЭП берутся из внешнего сервиса «Квартальный расчет» (только чтение). Источник меняется на странице «Настройки»."
        >
          Довносы: внешний сервис
        </span>
        <span
          v-for="name in unsyncedNames"
          :key="name"
          class="page-titlebar__unsynced"
          :title="'Модель не загружена: ' + name + '. Нажмите «Обновить данные» в шапке, чтобы синхронизировать выбранные модели.'"
        >
          не загружено: {{ name }}
        </span>
        <span v-if="demo" class="pbi-badge pbi-badge--warn">Демо-данные</span>
      </div>
    </div>

    <!-- срез «Корпус» + выбор моделей отчёта (вне отчёта пикера нет) -->
    <div class="page-toolbar">
      <BuildingSlicer :buildings="buildings" :active="appState.building" @select="setBuilding" />
      <span class="pbi-card__spacer" />
      <ModelPicker class="page-toolbar__models" />
    </div>

    <!-- матрица + вьюер: между панелями одна вертикальная палочка, за которую тянут -->
    <SplitPane
      class="general-grid"
      :storage-key="SPLIT_STORAGE_KEY"
      :default-ratio="0.56"
      :min-first="360"
      :min-second="380"
      :min-container="820"
      stack-query="(max-width: 1100px), (max-height: 640px)"
      label="Ширина таблицы статей и 3D-вьюера"
    >
      <template #first>
        <section class="pbi-card general-grid__matrix">
          <header class="pbi-card__header">
            <span class="pbi-card__title">{{ matrixTitle }}</span>
            <span class="pbi-badge pbi-badge--muted">{{ positionsLabel }}</span>
            <span class="pbi-card__spacer" />
            <input
              class="pbi-input pbi-input--search matrix-toolbar__search"
              placeholder="Поиск по статьям"
              :value="appState.search"
              @input="onSearchInput"
            />
            <label class="pbi-check" title="Скрыть статьи без элементов и без BIM">
              <input
                type="checkbox"
                :checked="!appState.includeEmpty"
                @change="onIncludeEmptyChange"
              />
              Скрыть пустые
            </label>
            <button
              type="button"
              class="pbi-btn pbi-btn--sm"
              title="Развернуть все уровни"
              @click="matrixRef?.expandAll()"
            >
              <Icon name="expandAll" :size="12" />
              Развернуть
            </button>
            <button
              type="button"
              class="pbi-btn pbi-btn--sm"
              title="Свернуть все уровни"
              @click="matrixRef?.collapseAll()"
            >
              <Icon name="collapseAll" :size="12" />
              Свернуть
            </button>
          </header>
          <MatrixTable
            ref="matrixRef"
            :rows="rows"
            :loading="appState.generalLoading"
            :error="appState.generalError"
            :search="appState.search"
            :hide-empty="!appState.includeEmpty"
            :dovnos-editable="general?.dovnosEditable !== false"
            :dovnos-external="externalDovnos"
            :selected-row-id="appState.selection.rowId"
            :empty-title="emptyTitle"
            :empty-text="emptyText"
            :empty-action="emptyAction"
            @select="onSelect"
            @open-elements="onOpenElements"
            @dovnos-change="onDovnosChange"
            @retry="loadGeneral"
            @empty-action="onEmptyAction"
          />
        </section>
      </template>

      <template #second>
        <section class="pbi-card general-grid__viewer">
          <BimContourViewerPanel v-if="showBimContourViewer" :building="appState.building" />
          <ViewerPanel v-else :building="appState.building" />
        </section>
      </template>
    </SplitPane>
  </div>
</template>

<style scoped>
.general-page {
  display: flex;
  flex-direction: column;
  gap: var(--pbi-gap);
  flex: 1;
  min-height: 0;
}

/* --- заголовок страницы (стиль текстового поля PBI: 16pt bold, тёмно-синяя плашка) --- */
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

.page-titlebar__unsynced {
  display: inline-flex;
  align-items: center;
  height: 18px;
  padding: 0 7px;
  border: 1px solid rgba(255, 196, 0, 0.65);
  border-radius: 9px;
  background: rgba(255, 196, 0, 0.2);
  color: #ffe9a6;
  font-size: var(--pbi-fs-label);
  white-space: nowrap;
}

.page-titlebar__external {
  display: inline-flex;
  align-items: center;
  height: 18px;
  padding: 0 7px;
  border: 1px solid rgba(255, 255, 255, 0.45);
  border-radius: 9px;
  background: rgba(255, 255, 255, 0.14);
  color: #ffffff;
  font-size: var(--pbi-fs-label);
  white-space: nowrap;
}

/* --- срез --- */
.page-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
  min-height: 28px;
  padding: 0 2px;
}

.page-toolbar__models {
  flex: none;
}

/* --- панели страницы: таблица статей | палочка-разделитель | 3D-вьюер --- */
.general-grid__matrix,
.general-grid__viewer {
  flex: 1 1 auto;
  min-height: 0;
  overflow: hidden;
}

.matrix-toolbar__search {
  width: 190px;
  height: 24px;
  font-size: var(--pbi-fs-small);
}

@media (max-width: 1280px) {
  .matrix-toolbar__search {
    width: 140px;
  }
  .page-titlebar__title {
    font-size: 18px;
  }
}

@media (max-width: 1100px), (max-height: 640px) {
  .general-page {
    min-height: 900px;
  }
  .general-grid__viewer {
    min-height: 480px;
  }
}
</style>
