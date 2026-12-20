<script setup>
/**
 * Лист «Помещения»: перечень помещений из BIM-модели + SVG-план этажа.
 * Корпус/этаж выбираются в селекторах плана и чипами «Корпус» над таблицей:
 * таблица показывает помещения этого этажа, план — его геометрию. Клик по
 * комнате на плане подсвечивает и прокручивает строку таблицы; клик по строке
 * подсвечивает комнату на плане. 3D-вьюера на листе нет (как в отчёте).
 */
import { computed, ref, watch } from 'vue'

import { useDetailPage, usePlanSelection } from '@/pages/sheets/useDetailPage'
import FloorPlan from '@/components/semantic/FloorPlan.vue'
import PremisesTable from '@/components/semantic/PremisesTable.vue'
import SheetHeader from '@/components/semantic/SheetHeader.vue'
import {
  floorLabel,
  normalizeRoomRow,
  planItemKey,
  premiseFloors,
  uniqueBuildings,
} from '@/components/semantic/planUtils'
import EmptyState from '@/components/common/EmptyState.vue'
import SplitPane from '@/components/common/SplitPane.vue'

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
  selectedKey.value = ''
  tableRef.value?.resetAll?.()
})

watch(setIdsKey, () => {
  selectedKey.value = ''
  tableRef.value?.resetAll?.()
})

/* После перезагрузки/смены данных выбранной комнаты может уже не быть. */
watch(
  allRooms,
  (rooms) => {
    if (!selectedKey.value) return
    if (!rooms.some((row) => row.key === selectedKey.value)) selectedKey.value = ''
  },
  { immediate: true },
)

function onRoomSelect(row) {
  if (!row) return
  selectedKey.value = selectedKey.value === row.key ? '' : row.key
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
  if (!item) {
    selectedKey.value = ''
    return
  }
  if (String(item.category || '') !== 'Помещение') return
  const key = planItemKey(item)
  if (!key) return
  // Симметрично таблице: повторный клик по уже выбранной комнате снимает выделение.
  if (selectedKey.value === key) {
    selectedKey.value = ''
    return
  }
  selectedKey.value = key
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
            :selected-key="selectedKey"
            title="План помещений"
            @select="onPlanSelect"
          />
        </section>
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
  min-height: 0;
  overflow: hidden;
}

@media (max-width: 1100px), (max-height: 640px) {
  .premises-page {
    min-height: 1120px;
  }
  .premises-page__grid :deep(.split-pane__first) {
    height: 560px;
    flex: none;
  }
  .premises-page__plan {
    flex: none;
    height: 520px;
  }
}
</style>
