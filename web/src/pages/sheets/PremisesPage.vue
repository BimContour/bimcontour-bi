<script setup>
/**
 * "Premises" sheet: BIM room list and an SVG floor plan.
 * Building/floor are selected via the plan selectors and the "Building" chips
 * above the table: the table lists rooms of the selected floor and the plan
 * shows its geometry. Clicking a room highlights it in the table, on the plan
 * and in the 3D viewer; walls and doors can also be selected on the plan.
 */
import { computed, ref, watch } from 'vue'

import { useDetailPage, usePlanSelection } from '@/pages/sheets/useDetailPage'
import FloorPlan from '@/components/semantic/FloorPlan.vue'
import PremisesTable from '@/components/semantic/PremisesTable.vue'
import SheetHeader from '@/components/semantic/SheetHeader.vue'
import {
  floorLabel,
  modelElementKey,
  normalizeRoomRow,
  planItemKey,
  planItemInfo,
  premiseFloors,
  uniqueBuildings,
} from '@/components/semantic/planUtils'
import EmptyState from '@/components/common/EmptyState.vue'
import SplitPane from '@/components/common/SplitPane.vue'
import RowsSplitPane from '@/components/common/RowsSplitPane.vue'
import ReportViewerSlot from '@/components/general/ReportViewerSlot.vue'
import { useLinkedSelection } from './useLinkedSelection'

const SPLIT_KEY = 'bimcontour:reports:split-premises'

const {
  data,
  loading,
  error,
  rows,
  warnings,
  banners,
  activeSets,
  title,
  subtitle,
  reportId,
  setIdsKey,
  reload,
} = useDetailPage('premises')

const tableRef = ref(null)
const selectedKey = ref('')
const { keys, setLinkedSelection, clearLinkedSelection } = useLinkedSelection()

/* ---- нормализация строк и этажей ---- */
const allRooms = computed(() => rows.value.map((row, index) => normalizeRoomRow(row, index)))
const floors = computed(() =>
  premiseFloors(
    allRooms.value,
    Array.isArray(data.value?.floors) ? data.value.floors : [],
    Array.isArray(data.value?.buildings) ? data.value.buildings : [],
  ),
)
const planBuildings = computed(() =>
  uniqueBuildings(
    Array.isArray(data.value?.buildings) ? data.value.buildings : [],
    floors.value,
    allRooms.value,
  ),
)
const { planBuilding, planFloor } = usePlanSelection(floors, planBuildings)
const pageLegend = computed(() => (Array.isArray(data.value?.legend) ? data.value.legend : []))

/* ---- таблица: помещения выбранного корпуса/этажа ---- */
const filteredRooms = computed(() => {
  const building = String(planBuilding.value || '')
  const floor = String(planFloor.value || '')
  return allRooms.value.filter((row) => {
    if (building && row.building !== building) return false
    if (floor) {
      if (!row.floor || row.floor !== floor) return false
    }
    return true
  })
})

const tableBadge = computed(() => {
  if (!planBuilding.value) return ''
  const parts = [planBuilding.value]
  if (planFloor.value) parts.push(floorLabel(planFloor.value))
  return parts.join(' · ')
})

/* ---- выбор строки/комнаты ---- */
watch([planBuilding, planFloor], () => {
  if (!filteredRooms.value.some((row) => row.key === selectedKey.value)) clearRoomSelection()
  tableRef.value?.resetAll?.()
})

watch(setIdsKey, () => {
  clearRoomSelection()
  tableRef.value?.resetAll?.()
})

/* После перезагрузки/смены данных выбранной комнаты может уже не быть. */
watch(
  allRooms,
  (rooms) => {
    if (!selectedKey.value) return
    if (!rooms.some((row) => row.key === selectedKey.value)) clearRoomSelection()
  },
  { immediate: true },
)

function onRoomSelect(row) {
  if (!row) return
  if (selectedKey.value === row.key) return clearRoomSelection()
  selectedKey.value = row.key
  setLinkedSelection([row], row.name)
}

function clearRoomSelection() {
  selectedKey.value = ''
  clearLinkedSelection()
}

function onViewerSelect(items) {
  if (!items.length) return clearRoomSelection()
  const wanted = new Set(items.map(modelElementKey).filter(Boolean))
  const row = allRooms.value.find((item) => wanted.has(modelElementKey(item)))
  if (row) {
    planBuilding.value = row.building
    planFloor.value = row.floor
    tableRef.value?.resetAll?.()
  }
  selectedKey.value = row?.key || ''
  setLinkedSelection(items, row?.name)
}

/** Фильтр «Корпус» в заголовке таблицы меняет корпус плана (и его первый этаж). */
function onTableBuildingChange(nextBuilding) {
  const value = String(nextBuilding ?? '').trim()
  if (!value) return
  const list = floors.value.filter((item) => item.building === value)
  if (!list.length) return
  planBuilding.value = value
  planFloor.value = list[0].floor
}

/** Фильтр «Этаж» в заголовке таблицы меняет этаж плана. */
function onTableFloorChange(nextFloor) {
  const value = String(nextFloor ?? '').trim()
  if (!value) return
  planFloor.value = value
}

function onPlanSelect(item) {
  if (!item) return clearRoomSelection()
  const key = planItemKey(item)
  if (!key) return
  if (String(item.category || '') !== 'Помещение') {
    if (keys.value.length === 1 && keys.value[0] === key) return clearRoomSelection()
    selectedKey.value = ''
    setLinkedSelection([item], planItemInfo(item))
    return
  }
  // Симметрично таблице: повторный клик по уже выбранной комнате снимает выделение.
  if (selectedKey.value === key) return clearRoomSelection()
  const row = allRooms.value.find((room) => room.key === key)
  selectedKey.value = row?.key || ''
  setLinkedSelection([item], row?.name || item.label)
  // Сбрасываем поиск и фильтры, чтобы выбранная комната точно была видна в таблице.
  tableRef.value?.resetAll?.()
}

const tableError = computed(() => (data.value ? '' : error.value))
const hasSets = computed(() => Boolean(setIdsKey.value))

const emptyTitle = computed(() => (hasSets.value ? 'Помещений нет' : 'Модели не выбраны'))
const emptyText = computed(() => {
  if (!hasSets.value) {
    return 'Выберите одну или несколько моделей в панели выбора над таблицей — лист построится по их данным.'
  }
  if (!allRooms.value.length) {
    if (warnings.value.length) {
      return 'В выгрузке Revit нет помещений или она недоступна — подробности в предупреждении выше.'
    }
    return 'В выгрузке Revit нет помещений.'
  }
  if (!planBuilding.value || !planFloor.value) return 'Выберите корпус и этаж в селекторах плана.'
  return 'Для выбранного корпуса и этажа помещения не найдены.'
})
</script>

<template>
  <div class="sheet-page detail-page premises-page">
    <SheetHeader
      :title="title"
      :subtitle="subtitle"
      :warnings="banners"
      :active-sets="activeSets"
      :buildings="planBuildings"
      :building="planBuilding"
      :show-all-buildings="false"
      @update:building="onTableBuildingChange"
    />

    <div v-if="error && !data" class="sheet-page__state">
      <EmptyState
        icon="warning"
        title="Не удалось загрузить лист «Помещения»"
        :text="error"
        action-label="Повторить"
        @action="reload"
      />
    </div>

    <SplitPane
      v-else
      class="premises-page__grid"
      :storage-key="SPLIT_KEY"
      :default-ratio="0.56"
      :min-first="460"
      :min-second="360"
      :min-container="860"
      stack-query="(max-width: 1100px), (max-height: 640px)"
      label="Ширина таблицы помещений и плана этажа"
    >
      <template #first>
        <PremisesTable
          ref="tableRef"
          title="Перечень помещений"
          :badge="tableBadge"
          :rows="filteredRooms"
          :loading="loading"
          :error="tableError"
          :selected-key="selectedKey"
          :empty-title="emptyTitle"
          :empty-text="emptyText"
          :buildings="planBuildings"
          :floors="floors"
          :building="planBuilding"
          :floor="planFloor"
          @select="onRoomSelect"
          @retry="reload"
          @update:building="onTableBuildingChange"
          @update:floor="onTableFloorChange"
        />
      </template>

      <template #second>
        <RowsSplitPane
          class="premises-page__right"
          storage-key="bimcontour:reports:split-premises-plan-viewer"
          :default-ratio="0.5" :min-first="180" :min-second="220"
          label="Высота плана и 3D-вьюера"
        >
          <template #first>
            <section class="pbi-card premises-page__plan">
              <FloorPlan
                :report-id="reportId"
                page="premises"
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
            <div class="premises-page__plan sheet-viewer">
              <ReportViewerSlot :footprints="data?.footprints" linked @select="onViewerSelect" />
            </div>
          </template>
        </RowsSplitPane>
      </template>
    </SplitPane>
  </div>
</template>

<style scoped>
.premises-page {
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

.premises-page__plan {
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}

.premises-page__plan.sheet-viewer {
  display: flex;
}

@media (max-width: 1100px), (max-height: 640px) {
  .premises-page {
    min-height: 1120px;
  }
  .premises-page__grid :deep(.split-pane__first) {
    height: 560px;
    flex: none;
  }
  .premises-page__right {
    flex: none;
    height: 520px;
  }
}
</style>
