<script setup>
/**
 * "Premises comparison" sheet: compares BIM room areas with the product
 * explication (Excel). The full-width "Premises comparison" table with header
 * filters (including "Check result") sits above; the "Purpose comparison"
 * summary and the SVG room plan sit side by side below. Clicking a comparison
 * row highlights the room on the plan (and selects its building/floor), while
 * clicking a room on the plan finds its table row. Walls and doors can also be
 * selected on the plan.
 */
import { computed, ref, watch } from 'vue'

import { useDetailPage, usePlanSelection } from '@/pages/sheets/useDetailPage'
import ComparisonTable from '@/components/semantic/ComparisonTable.vue'
import FloorPlan from '@/components/semantic/FloorPlan.vue'
import PurposeComparisonTable from '@/components/semantic/PurposeComparisonTable.vue'
import SheetHeader from '@/components/semantic/SheetHeader.vue'
import {
  normalizeFloor,
  modelElementKey,
  planItemInfo,
  premiseFloors,
  uniqueBuildings,
} from '@/components/semantic/planUtils'
import EmptyState from '@/components/common/EmptyState.vue'
import RowsSplitPane from '@/components/common/RowsSplitPane.vue'
import ReportViewerSlot from '@/components/general/ReportViewerSlot.vue'
import { useLinkedSelection } from './useLinkedSelection'

const {
  data,
  loading,
  error,
  rows,
  columns,
  warnings,
  banners,
  activeSets,
  title,
  subtitle,
  reportId,
  setIdsKey,
  reload,
} = useDetailPage('comparison')

const tableRef = ref(null)
const selectedRowKey = ref('')
const { keys, setLinkedSelection, clearLinkedSelection } = useLinkedSelection()

const summaryRows = computed(() => (Array.isArray(data.value?.summary) ? data.value.summary : []))
const pageLegend = computed(() => (Array.isArray(data.value?.legend) ? data.value.legend : []))
const rawFloors = computed(() => (Array.isArray(data.value?.floors) ? data.value.floors : []))
const rawBuildings = computed(() => (Array.isArray(data.value?.buildings) ? data.value.buildings : []))
const floors = computed(() => premiseFloors([], rawFloors.value, rawBuildings.value))
const planBuildings = computed(() => uniqueBuildings(rawBuildings.value, floors.value, []))
const { planBuilding, planFloor } = usePlanSelection(floors, planBuildings)

function clearSelection() {
  selectedRowKey.value = ''
  clearLinkedSelection()
}

function showFloor(item) {
  if (!item?.building || !item.floor) return
  planBuilding.value = item.building
  planFloor.value = normalizeFloor(item.floor)
}

function onRowSelect(row) {
  if (!row) return
  if (selectedRowKey.value === row.key) {
    clearSelection()
    return
  }
  selectedRowKey.value = row.key
  showFloor(row.elements?.[0])
  setLinkedSelection(row.elements, row.nameBim)
}

function onPlanSelect(item) {
  if (!item) return clearSelection()
  const key = modelElementKey(item)
  if (!key) return
  if (keys.value.length === 1 && keys.value[0] === key) return clearSelection()
  onViewerSelect([item])
}

function onViewerSelect(items) {
  if (!items.length) return clearSelection()
  const picked = new Set(items.map(modelElementKey).filter(Boolean))
  const row = rows.value.find((item) => item.elements?.some((element) => picked.has(modelElementKey(element))))
  selectedRowKey.value = row?.key || ''
  const matchingElement = row?.elements?.find((element) => picked.has(modelElementKey(element)))
  showFloor(items[0].floor ? items[0] : matchingElement)
  if (row) tableRef.value?.resetAll?.()
  setLinkedSelection(items, row?.nameBim || planItemInfo(items[0]))
}

watch([planBuilding, planFloor], () => {
  if (!selectedRowKey.value) return
  const row = rows.value.find((item) => item.key === selectedRowKey.value)
  const matches = row?.elements?.some((item) => item.building === planBuilding.value
    && normalizeFloor(item.floor) === normalizeFloor(planFloor.value))
  if (!matches) clearSelection()
})

watch(rows, (list) => {
  if (selectedRowKey.value && !list.some((row) => row.key === selectedRowKey.value)) clearSelection()
}, { immediate: true })

watch(setIdsKey, () => {
  clearSelection()
  tableRef.value?.resetAll?.()
})

const tableError = computed(() => (data.value ? '' : error.value))
const hasSets = computed(() => Boolean(setIdsKey.value))
const emptyTitle = computed(() => (hasSets.value ? 'Нет данных для сопоставления' : 'Модели не выбраны'))
const emptyText = computed(() => {
  if (!hasSets.value) {
    return 'Выберите одну или несколько моделей в панели выбора над таблицей — лист построится по их данным.'
  }
  if (warnings.value.length) return warnings.value.join(' ')
  return 'Нет данных экспликации продукта или помещений в выгрузке Revit.'
})
</script>

<template>
  <div class="sheet-page detail-page comparison-page">
    <SheetHeader
      :title="title"
      :subtitle="subtitle"
      :warnings="banners"
      :active-sets="activeSets"
      :show-all-buildings="false"
    />

    <div v-if="error && !data" class="sheet-page__state">
      <EmptyState
        icon="warning"
        title="Не удалось загрузить лист «Сопоставление помещений»"
        :text="error"
        action-label="Повторить"
        @action="reload"
      />
    </div>

    <div v-else class="comparison-page__content">
      <ComparisonTable
        ref="tableRef"
        class="comparison-page__table"
        title="Сверка помещений"
        :columns="columns"
        :rows="rows"
        :total-count="rows.length"
        :loading="loading"
        :error="tableError"
        :selected-key="selectedRowKey"
        :empty-title="emptyTitle"
        :empty-text="emptyText"
        @select="onRowSelect"
        @retry="reload"
      />

      <div class="comparison-page__bottom">
        <PurposeComparisonTable
          class="comparison-page__summary"
          :rows="summaryRows"
          :loading="loading && !data"
        />

        <RowsSplitPane
          storage-key="bimcontour:reports:split-comparison-plan-viewer"
          :default-ratio="0.5" :min-first="180" :min-second="200"
          label="Высота плана и 3D-вьюера"
        >
          <template #first>
            <section class="pbi-card comparison-page__plan">
              <FloorPlan
                :report-id="reportId"
                page="comparison"
                :set-ids="setIdsKey"
                :buildings="planBuildings"
                :floors="floors"
                v-model:building="planBuilding"
                v-model:floor="planFloor"
                :legend="pageLegend"
                :selected-keys="keys"
                :selectable-categories="['Помещение', 'Дверь', 'Стена']"
                title="План помещений"
                @select="onPlanSelect"
              />
            </section>
          </template>
          <template #second>
            <div class="comparison-page__plan sheet-viewer">
              <ReportViewerSlot :footprints="data?.footprints" linked @select="onViewerSelect" />
            </div>
          </template>
        </RowsSplitPane>
      </div>
    </div>
  </div>
</template>

<style scoped>
.comparison-page {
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

.comparison-page__content {
  display: grid;
  grid-template-rows: minmax(240px, 1fr) minmax(390px, 1.5fr);
  gap: var(--pbi-gap);
  flex: 1;
  min-height: 0;
  min-width: 0;
}

.comparison-page__content > * {
  min-width: 0;
  min-height: 0;
}

.comparison-page__bottom {
  display: grid;
  grid-template-columns: minmax(360px, 46fr) minmax(360px, 54fr);
  gap: var(--pbi-gap);
  min-width: 0;
  min-height: 0;
}

.comparison-page__summary {
  min-width: 0;
  min-height: 0;
}

.comparison-page__plan {
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}

.comparison-page__plan.sheet-viewer {
  display: flex;
}

@media (max-width: 1100px), (max-height: 640px) {
  .comparison-page {
    min-height: 1560px;
  }
  .comparison-page__content {
    grid-template-rows: 520px 900px;
  }
  .comparison-page__bottom {
    grid-template-columns: 1fr;
    grid-template-rows: 320px 560px;
  }
}
</style>
