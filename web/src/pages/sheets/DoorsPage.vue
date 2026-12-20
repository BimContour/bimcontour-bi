<script setup>
/**
 * Лист «Двери»: поэтажный расчёт дверей.
 * Слева — дерево building → group → floor → dimensions → article (кол-во, шт),
 * справа — SVG-план выбранного корпуса/этажа (цвета помещений и типов дверей)
 * и 3D-вьюер. Клик по строке дерева подсвечивает элементы в 3D через
 * /pages/doors/elements; клик по элементу плана выделяет его на плане.
 */
import { computed, ref, watch } from 'vue'

import {
  clearSelectionIfRowGone,
  useDetailPage,
  useDetailRowFocus,
  usePlanSelection,
} from '@/pages/sheets/useDetailPage'
import { filterRowsByBuilding, resolveTotals } from '@/components/semantic/detailUtils'
import DetailTreeTable from '@/components/semantic/DetailTreeTable.vue'
import FloorPlan from '@/components/semantic/FloorPlan.vue'
import SheetHeader from '@/components/semantic/SheetHeader.vue'
import {
  planItemKey,
  treeFloors,
  uniqueBuildings,
} from '@/components/semantic/planUtils'
import EmptyState from '@/components/common/EmptyState.vue'
import RowsSplitPane from '@/components/common/RowsSplitPane.vue'
import SplitPane from '@/components/common/SplitPane.vue'
import ViewerPanel from '@/components/general/ViewerPanel.vue'

const SPLIT_KEY = 'bimcontour:reports:split-doors'
/** Горизонтальная граница между планом и 3D-вьюером в правой колонке. */
const PLAN_VIEWER_SPLIT_KEY = 'bimcontour:reports:split-doors-plan-viewer'

const {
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
  setIdsKey,
  reload,
} = useDetailPage('doors', { onLoaded: clearSelectionIfRowGone })

const { selectedRowId, focusRow, clearFocus } = useDetailRowFocus('doors', {
  reportId,
  setIdsKey,
})

/* ---- план: корпус/этаж из floors ответа (CSV), иначе из дерева строк ---- */
const floors = computed(() => treeFloors(rows.value, Array.isArray(data.value?.floors) ? data.value.floors : []))
const planBuildings = computed(() => uniqueBuildings(data.value?.buildings, floors.value, rows.value))
const { planBuilding, planFloor } = usePlanSelection(floors, planBuildings)
const pageLegend = computed(() => (Array.isArray(data.value?.legend) ? data.value.legend : []))

/** Выбранный элемент плана (для подсветки на плане); таблица с планом не связана по строкам. */
const planSelectedKey = ref('')
watch([planBuilding, planFloor], () => {
  planSelectedKey.value = ''
})

function onPlanSelect(item) {
  planSelectedKey.value = item ? planItemKey(item) : ''
}

const tableError = computed(() => (data.value ? '' : error.value))
const hasSets = computed(() => Boolean(setIdsKey.value))

/* Срез «Корпус» (как на «Общем»): фильтруем таблицу и 3D; план живёт на своих селекторах.
   Выбор живёт на странице (как корпус/этаж плана), а не в настройках отчёта. */
const selectedBuilding = ref('')
const visibleRows = computed(() => filterRowsByBuilding(rows.value, selectedBuilding.value))
const visibleTotals = computed(() => (
  selectedBuilding.value ? resolveTotals(visibleRows.value, columns.value, null) : totals.value
))

const emptyTitle = computed(() => {
  if (!hasSets.value) return 'Модели не выбраны'
  if (selectedBuilding.value) return `Нет данных по корпусу «${selectedBuilding.value}»`
  return 'Нет данных по дверям'
})
const emptyText = computed(() => {
  if (!hasSets.value) {
    return 'Выберите одну или несколько моделей в панели выбора над таблицей — лист построится по их данным.'
  }
  if (warnings.value.length) return warnings.value.join(' ')
  if (selectedBuilding.value) {
    return `В корпусе «${selectedBuilding.value}» нет совпадений по статьям дверей или не заполнен тип помещения.`
  }
  return 'В активных наборах нет совпадений по статьям дверей или не заполнен тип помещения.'
})

function onBuildingSelect(value) {
  const chosen = String(value ?? '').trim()
  // Как на «Общем»: повторный клик по активному корпусу снимает срез.
  const next = chosen === selectedBuilding.value ? '' : chosen
  if (next === selectedBuilding.value) return
  selectedBuilding.value = next
  clearFocus()
}
</script>

<template>
  <div class="sheet-page detail-page doors-page">
    <SheetHeader
      :title="title"
      :subtitle="subtitle"
      :warnings="banners"
      :active-sets="activeSets"
      :buildings="buildings"
      :building="selectedBuilding"
      @update:building="onBuildingSelect"
    />

    <div v-if="error && !data" class="sheet-page__state">
      <EmptyState
        icon="warning"
        title="Не удалось загрузить лист «Двери»"
        :text="error"
        action-label="Повторить"
        @action="reload"
      />
    </div>

    <SplitPane
      v-else
      class="doors-page__grid"
      :storage-key="SPLIT_KEY"
      :default-ratio="0.54"
      :min-first="360"
      :min-second="420"
      :min-container="860"
      stack-query="(max-width: 1100px), (max-height: 640px)"
      label="Ширина таблицы дверей и панели плана/3D"
    >
      <template #first>
        <DetailTreeTable
          title="Поэтажный расчет дверей"
          :rows="visibleRows"
          :columns="columns"
          :totals="visibleTotals"
          :loading="loading"
          :error="tableError"
          :selected-row-id="selectedRowId"
          :empty-title="emptyTitle"
          :empty-text="emptyText"
          search-placeholder="Поиск по дереву"
          @select="focusRow"
          @retry="reload"
          @clear="clearFocus"
        />
      </template>

      <template #second>
        <div class="doors-page__side">
          <RowsSplitPane
            :storage-key="PLAN_VIEWER_SPLIT_KEY"
            :default-ratio="0.38"
            :min-first="180"
            :min-second="220"
            label="Высота плана и 3D-вьюера"
          >
            <template #first>
              <section class="pbi-card doors-page__plan">
                <FloorPlan
                  :report-id="reportId"
                  page="doors"
                  :set-ids="setIdsKey"
                  :buildings="planBuildings"
                  :floors="floors"
                  v-model:building="planBuilding"
                  v-model:floor="planFloor"
                  :legend="pageLegend"
                  :selected-key="planSelectedKey"
                  title="План дверей"
                  @select="onPlanSelect"
                />
              </section>
            </template>
            <template #second>
              <section class="pbi-card doors-page__viewer sheet-viewer">
                <ViewerPanel :building="selectedBuilding" />
              </section>
            </template>
          </RowsSplitPane>
        </div>
      </template>
    </SplitPane>
  </div>
</template>

<style scoped>
.doors-page {
  display: flex;
  flex-direction: column;
  gap: var(--pbi-gap);
  flex: 1;
  min-height: 0;
  min-width: 0;
}

.sheet-page__state {
  flex: 1;
  min-height: 0;
  display: flex;
  background: var(--pbi-surface);
  border: 1px solid var(--pbi-border);
  border-radius: var(--pbi-radius);
}

.doors-page__side {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  min-width: 0;
  overflow: hidden;
}

/* Высоту каждой панели задаёт RowsSplitPane; карточка занимает свою половину целиком. */
.doors-page__plan,
.doors-page__viewer {
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

@media (max-width: 1100px), (max-height: 640px) {
  .doors-page {
    min-height: 1560px;
  }
  .doors-page__grid :deep(.split-pane__first) {
    height: 560px;
    flex: none;
  }
  .doors-page__side {
    flex: none;
    height: 880px;
    overflow: hidden;
  }
}
</style>
