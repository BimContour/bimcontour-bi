<script setup>
/**
 * Лист «Монолит»: поэтажный расчёт монолита и арматуры.
 * Дерево building → group → floor → article с объёмом/арматурой/расходом,
 * справочник «Расход арматуры» под таблицей и 3D-вьюер справа (клик по строке
 * подсвечивает элементы в 3D через /pages/monolith/elements).
 */
import { computed, ref } from 'vue'

import {
  clearSelectionIfRowGone,
  useDetailPage,
  useDetailRowFocus,
} from '@/pages/sheets/useDetailPage'
import { filterRowsByBuilding, resolveTotals } from '@/components/semantic/detailUtils'
import DetailTreeTable from '@/components/semantic/DetailTreeTable.vue'
import RebarRatesPanel from '@/components/semantic/RebarRatesPanel.vue'
import SheetHeader from '@/components/semantic/SheetHeader.vue'
import EmptyState from '@/components/common/EmptyState.vue'
import SplitPane from '@/components/common/SplitPane.vue'
import ViewerPanel from '@/components/general/ViewerPanel.vue'

const SPLIT_KEY = 'bimcontour:reports:split-monolith'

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
} = useDetailPage('monolith', { onLoaded: clearSelectionIfRowGone })

const { selectedRowId, focusRow, clearFocus } = useDetailRowFocus('monolith', {
  reportId,
  setIdsKey,
})

const rates = computed(() => (Array.isArray(data.value?.rates) ? data.value.rates : []))
const tableError = computed(() => (data.value ? '' : error.value))
const hasSets = computed(() => Boolean(setIdsKey.value))

/* Срез «Корпус» (как на «Общем»): фильтруем дерево и итоги по выбранному корпусу.
   Выбор живёт на странице (как корпус/этаж плана), а не в настройках отчёта. */
const selectedBuilding = ref('')
const visibleRows = computed(() => filterRowsByBuilding(rows.value, selectedBuilding.value))
const visibleTotals = computed(() => (
  selectedBuilding.value ? resolveTotals(visibleRows.value, columns.value, null) : totals.value
))

const emptyTitle = computed(() => {
  if (!hasSets.value) return 'Модели не выбраны'
  if (selectedBuilding.value) return `Нет данных по корпусу «${selectedBuilding.value}»`
  return 'Нет данных по монолиту'
})
const emptyText = computed(() => {
  if (!hasSets.value) {
    return 'Выберите одну или несколько моделей в панели выбора над таблицей — лист построится по их данным.'
  }
  if (warnings.value.length) return warnings.value.join(' ')
  if (selectedBuilding.value) {
    return `В корпусе «${selectedBuilding.value}» нет включённых позиций монолита или совпадений по ним.`
  }
  return 'В активных наборах нет включённых позиций монолита или совпадений по ним.'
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
  <div class="sheet-page detail-page monolith-page">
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
        title="Не удалось загрузить лист «Монолит»"
        :text="error"
        action-label="Повторить"
        @action="reload"
      />
    </div>

    <SplitPane
      v-else
      class="monolith-page__grid"
      :storage-key="SPLIT_KEY"
      :default-ratio="0.56"
      :min-first="360"
      :min-second="380"
      :min-container="820"
      stack-query="(max-width: 1100px), (max-height: 640px)"
      label="Ширина таблицы монолита и 3D-вьюера"
    >
      <template #first>
        <div class="monolith-page__left">
          <DetailTreeTable
            title="Поэтажный расчет монолита и арматуры"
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
          <RebarRatesPanel v-if="rates.length" :rates="rates" />
        </div>
      </template>

      <template #second>
        <section class="pbi-card sheet-viewer">
          <ViewerPanel :building="selectedBuilding" />
        </section>
      </template>
    </SplitPane>
  </div>
</template>

<style scoped>
.monolith-page {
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

.monolith-page__left {
  display: flex;
  flex-direction: column;
  gap: var(--pbi-gap);
  flex: 1;
  min-height: 0;
  min-width: 0;
}

.sheet-viewer {
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

@media (max-width: 1100px), (max-height: 640px) {
  .monolith-page {
    min-height: 1120px;
  }
  .monolith-page__left {
    flex: none;
    height: 560px;
  }
  .sheet-viewer {
    flex: none;
    height: 500px;
  }
}
</style>
