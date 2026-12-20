<script setup>
/**
 * Лист «Сопоставление помещений»: сверка площадей помещений BIM-модели
 * (Revit CSV) и экспликации продукта (Excel). Сверху на всю ширину — таблица
 * «Сверка помещений» с фильтрами в заголовках (включая «Результат проверки»);
 * снизу в одну строку — сводка «Сравнение назначений» и SVG-план помещений.
 * Клик по строке сверки подсвечивает помещение на плане (и переключает
 * корпус/этаж), клик по помещению плана находит строку в таблице.
 */
import { computed, ref, watch } from 'vue'

import { useDetailPage, usePlanSelection } from '@/pages/sheets/useDetailPage'
import ComparisonTable from '@/components/semantic/ComparisonTable.vue'
import FloorPlan from '@/components/semantic/FloorPlan.vue'
import PurposeComparisonTable from '@/components/semantic/PurposeComparisonTable.vue'
import SheetHeader from '@/components/semantic/SheetHeader.vue'
import {
  normalizeFloor,
  planItemKey,
  premiseFloors,
  uniqueBuildings,
} from '@/components/semantic/planUtils'
import EmptyState from '@/components/common/EmptyState.vue'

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
const planSelectedKey = ref('')

const summaryRows = computed(() => (Array.isArray(data.value?.summary) ? data.value.summary : []))
const pageLegend = computed(() => (Array.isArray(data.value?.legend) ? data.value.legend : []))
const rawFloors = computed(() => (Array.isArray(data.value?.floors) ? data.value.floors : []))
const rawBuildings = computed(() => (Array.isArray(data.value?.buildings) ? data.value.buildings : []))
const floors = computed(() => premiseFloors([], rawFloors.value, rawBuildings.value))
const planBuildings = computed(() => uniqueBuildings(rawBuildings.value, floors.value, []))
const { planBuilding, planFloor } = usePlanSelection(floors, planBuildings)

function clearSelection() {
  selectedRowKey.value = ''
  planSelectedKey.value = ''
}

function rowOnPlan(row, key) {
  if (!row || !key) return false
  const guids = Array.isArray(row.tanglGuidList) ? row.tanglGuidList : []
  const wanted = String(key).trim().toLowerCase()
  return guids.some((guid) => String(guid).trim().toLowerCase() === wanted)
}

function findRowByPlanKey(key) {
  const wanted = String(key ?? '').trim().toLowerCase()
  if (!wanted) return null
  return rows.value.find((row) => rowOnPlan(row, wanted)) || null
}

function onRowSelect(row) {
  if (!row) return
  if (selectedRowKey.value === row.key) {
    clearSelection()
    return
  }
  selectedRowKey.value = row.key
  const bimBuilding = String(row.buildingBim || '').trim()
  const hasBim = Boolean(bimBuilding) && row.floorBim !== null && row.floorBim !== undefined
  if (hasBim) {
    planBuilding.value = bimBuilding
    planFloor.value = normalizeFloor(row.floorBim)
    const guids = Array.isArray(row.tanglGuidList) ? row.tanglGuidList : []
    planSelectedKey.value = guids.length ? String(guids[0]).trim().toLowerCase() : ''
  } else {
    planSelectedKey.value = ''
  }
}

function onPlanSelect(item) {
  if (!item) {
    clearSelection()
    return
  }
  if (String(item.category || '') !== 'Помещение') return
  const key = planItemKey(item)
  if (!key) return
  if (planSelectedKey.value === key && selectedRowKey.value) {
    clearSelection()
    return
  }
  planSelectedKey.value = key
  const row = findRowByPlanKey(key)
  if (!row) {
    selectedRowKey.value = ''
    return
  }
  selectedRowKey.value = row.key
  // Сбрасываем поиск и фильтры таблицы, чтобы выбранная строка была видна.
  tableRef.value?.resetAll?.()
}

watch([planBuilding, planFloor], () => {
  if (!selectedRowKey.value) return
  const row = rows.value.find((item) => item.key === selectedRowKey.value)
  const matches = row
    && String(row.buildingBim || '') === String(planBuilding.value || '')
    && normalizeFloor(row.floorBim) === normalizeFloor(planFloor.value)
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
            :selected-key="planSelectedKey"
            title="План помещений"
            @select="onPlanSelect"
          />
        </section>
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
  grid-template-rows: minmax(240px, 1.15fr) minmax(240px, 1fr);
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
  min-width: 0;
  min-height: 0;
  overflow: hidden;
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
