<script setup>
/**
 * Шапка детального листа отчёта: плашка-заголовок (как на «Общем»), тулбар с
 * выбором моделей отчёта и полоса предупреждений/ошибок загрузки.
 */
import { computed } from 'vue'

import { apiState } from '@/api/state'
import { appState, selectedUnsyncedModels } from '@/stores/app'
import { fmtCount, fmtInt, shortModelName } from '@/utils/format'
import BuildingSlicer from '@/components/general/BuildingSlicer.vue'
import Icon from '@/components/common/Icon.vue'
import ModelPicker from '@/components/layout/ModelPicker.vue'

const props = defineProps({
  title: { type: String, default: '' },
  subtitle: { type: String, default: '' },
  /** Предупреждения страницы/плана (показываются жёлтой полосой под тулбаром). */
  warnings: { type: Array, default: () => [] },
  /** Активные наборы страницы: [{ setId, modelName, elements }] — для бейджа «N наборов · M эл.». */
  activeSets: { type: Array, default: () => [] },
  /** Доп. бейджи тулбара слева: [{ text, title?, tone? }]. */
  badges: { type: Array, default: () => [] },
  /** Корпуса для среза «Корпус» над таблицей (как на «Общем»). */
  buildings: { type: Array, default: () => [] },
  /** Текущий корпус среза ('' — «Все корпусы»). */
  building: { type: String, default: '' },
  /** Показывать ли чип «Все корпусы»; на «Помещениях» корпус всегда выбран планом. */
  showAllBuildings: { type: Boolean, default: true },
})

const emit = defineEmits(['update:building'])

const buildingOptions = computed(() =>
  (Array.isArray(props.buildings) ? props.buildings : [])
    .map((name) => String(name ?? '').trim())
    .filter(Boolean),
)

function onBuildingSelect(value) {
  emit('update:building', String(value ?? ''))
}

const unsyncedNames = computed(() =>
  selectedUnsyncedModels().map((model) => shortModelName(model.modelName)),
)
const demo = computed(() => apiState.mode === 'mock')
const warningList = computed(() =>
  (Array.isArray(props.warnings) ? props.warnings : [])
    .map((text) => String(text ?? '').trim())
    .filter(Boolean),
)
const setsSummary = computed(() => {
  const sets = Array.isArray(props.activeSets) ? props.activeSets : []
  if (!sets.length) return ''
  const elements = sets.reduce((acc, set) => acc + (Number(set.elements) || 0), 0)
  return `${fmtCount(sets.length, 'набор', 'набора', 'наборов')} · ${fmtInt(elements)} эл.`
})
const setsTitle = computed(() =>
  (props.activeSets || [])
    .map((set) => `${set.modelName || set.modelId || 'набор'}${set.setId !== undefined ? ` (набор №${set.setId})` : ''}`)
    .join(', '),
)
</script>

<template>
  <div class="sheet-header">
    <div class="page-titlebar">
      <div class="page-titlebar__titles">
        <h1 class="page-titlebar__title">{{ title }}</h1>
        <span v-if="subtitle" class="page-titlebar__subtitle" :title="subtitle">{{ subtitle }}</span>
      </div>
      <div class="page-titlebar__meta">
        <span
          v-if="setsSummary"
          class="page-titlebar__sets"
          :title="setsTitle"
        >{{ setsSummary }}</span>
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

    <div class="page-toolbar">
      <BuildingSlicer
        v-if="showAllBuildings || buildingOptions.length || building"
        class="page-toolbar__slicer"
        :buildings="buildingOptions"
        :active="building"
        :show-all="showAllBuildings"
        @select="onBuildingSelect"
      />
      <span
        v-for="(badge, index) in badges"
        :key="index"
        class="pbi-badge"
        :class="badge.tone === 'warn' ? 'pbi-badge--warn' : 'pbi-badge--muted'"
        :title="badge.title || undefined"
      >{{ badge.text }}</span>
      <slot name="toolbar" />
      <span class="pbi-card__spacer" />
      <ModelPicker class="page-toolbar__models" />
    </div>

    <div v-if="warningList.length" class="sheet-header__warnings" role="status">
      <Icon name="warning" :size="13" class="sheet-header__warnings-icon" />
      <div class="sheet-header__warnings-list">
        <div v-for="(warning, index) in warningList" :key="index" class="sheet-header__warning">
          {{ warning }}
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.sheet-header {
  display: flex;
  flex-direction: column;
  gap: var(--pbi-gap);
  flex: none;
  min-width: 0;
}

/* --- заголовок страницы в стиле текстового поля PBI --- */
.page-titlebar {
  display: flex;
  align-items: center;
  gap: 12px;
  flex: none;
  min-height: var(--pbi-page-title-h);
  padding: 4px 12px;
  border-radius: var(--pbi-radius);
  background: linear-gradient(90deg, #12239e 0%, #1a3bb5 60%, #118dff 140%);
  color: #ffffff;
  box-shadow: 0 1px 2px rgba(18, 35, 158, 0.25);
}

.page-titlebar__titles {
  display: flex;
  align-items: baseline;
  gap: 12px;
  min-width: 0;
  flex: 1;
}

.page-titlebar__title {
  font-family: var(--pbi-font-display);
  font-size: var(--pbi-fs-page-title);
  font-weight: 700;
  letter-spacing: 0.1px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  flex: none;
}

.page-titlebar__subtitle {
  font-size: var(--pbi-fs-body);
  color: rgba(255, 255, 255, 0.82);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
}

.page-titlebar__meta {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-left: auto;
  font-size: var(--pbi-fs-small);
  color: rgba(255, 255, 255, 0.82);
  min-width: 0;
  flex: none;
}

.page-titlebar__sets {
  display: inline-flex;
  align-items: center;
  height: 18px;
  padding: 0 7px;
  border: 1px solid rgba(255, 255, 255, 0.32);
  border-radius: 9px;
  background: rgba(255, 255, 255, 0.12);
  color: #ffffff;
  font-size: var(--pbi-fs-label);
  white-space: nowrap;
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

/* --- тулбар: бейджи + выбор моделей --- */
.page-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
  min-height: 28px;
  padding: 0 2px;
  flex-wrap: wrap;
}

.page-toolbar__models {
  flex: none;
}

.page-toolbar__slicer {
  min-width: 0;
  max-width: 100%;
}

/* --- предупреждения страницы --- */
.sheet-header__warnings {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 5px 9px;
  border: 1px solid rgba(217, 179, 0, 0.45);
  border-radius: var(--pbi-radius-sm);
  background: rgba(217, 179, 0, 0.1);
  color: #7a6500;
  font-size: var(--pbi-fs-small);
  line-height: 1.4;
}

.sheet-header__warnings-icon {
  flex: none;
  margin-top: 1px;
}

.sheet-header__warnings-list {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}

.sheet-header__warning {
  overflow-wrap: anywhere;
}

@media (max-width: 1280px) {
  .page-titlebar__title {
    font-size: 18px;
  }
  .page-titlebar__subtitle {
    display: none;
  }
}
</style>
