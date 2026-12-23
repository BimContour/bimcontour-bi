<script setup>
import { computed, defineAsyncComponent, ref, shallowRef, watch } from 'vue'

import { api } from '@/api'
import {
  appState,
  clearSelection,
  isNativeSet,
  isSyntheticSet,
  isTanglViewerSet,
  onViewerSelect,
  queueReportSettingsSave,
  selectedSyncedModels,
  selectedUnsyncedModels,
  selectionElNumsForViewer,
  viewerSelectionItems,
} from '@/stores/app'
import { fmtInt, fmtModelsCount, shortModelName } from '@/utils/format'
import EmptyState from '@/components/common/EmptyState.vue'
import Icon from '@/components/common/Icon.vue'
import CollapsibleBlock from '@/components/common/CollapsibleBlock.vue'

/*
 * Tangl Viewer в карточке «Общего».
 * Мультимодельная сцена: versions / selection + fallback versionId/selectedElNums
 * для старой версии компонента. Событие select принимаем и как [ElNum], и как
 * [{modelVersionId, elNum}] (мульти-режим).
 */
const viewerModules = import.meta.glob('../tangl-viewer/TanglViewer.vue')
const viewerLoader = Object.values(viewerModules)[0] || null
const TanglViewer = viewerLoader ? defineAsyncComponent(viewerLoader) : null

const props = defineProps({
  /** Срез «Корпус»: '' — все корпуса, иначе 3D показывает только элементы этого корпуса. */
  building: { type: String, default: '' },
  linked: { type: Boolean, default: false },
  active: { type: Boolean, default: true },
})
const emit = defineEmits(['element-select'])

const session = ref(null)
const sessionLoading = ref(false)
const sessionError = ref('')
const viewerReady = ref(false)
const viewerError = ref('')
const viewerElements = ref(0)
const attempt = ref(0)
const viewerBlock = ref(null)
const propsBlock = ref(null)
const propertiesCollapsed = ref(false)
/** Target container for teleporting the Tangl properties panel into its own block. */
const propertiesHost = shallowRef(null)

const syncedModels = computed(() => selectedSyncedModels())
/** Синтетические (демо/mock) наборы: реальной версии Tangl нет — в 3D их не грузим. */
const demoModels = computed(() => syncedModels.value.filter((model) => isSyntheticSet(model)))
/** Наборы BimContour хранятся локально и в Tangl Viewer не загружаются. */
const nativeModels = computed(() => syncedModels.value.filter((model) => isNativeSet(model)))
const viewerModels = computed(() => syncedModels.value.filter((model) => isTanglViewerSet(model)))
const noViewerModels = computed(() => [...nativeModels.value, ...demoModels.value])
const noViewerTitle = computed(() => {
  if (nativeModels.value.length && demoModels.value.length) return 'BimContour и демо-данные без 3D'
  return nativeModels.value.length ? 'BimContour без 3D' : 'Демо-набор без 3D'
})
const noViewerText = computed(() => (
  nativeModels.value.length
    ? 'Модели BimContour выгружены из Revit-плагина и хранятся локально: 3D-просмотр доступен только для моделей Tangl Cloud. Матрица, «Элементы статьи» и отчёты работают полностью.'
    : 'Данные отчёта синтетические: у демо-модели нет реальной версии Tangl, поэтому 3D-модель не загружается. Матрица, «Элементы статьи» и статусы работают полностью.'
))
const unsyncedModels = computed(() => selectedUnsyncedModels())
const totalSelectedModels = computed(() => appState.selectedModels.length)
const primaryModel = computed(() => viewerModels.value[0] || null)

const viewerVersions = computed(() =>
  viewerModels.value.map((model) => ({
    versionId: model.versionId,
    modelName: model.modelName,
    modelId: model.modelId,
    setId: model.setId,
    elements: model.elements,
  })),
)
/** Настройки графики — часть отчёта, у каждого листа свои. */
const reportGraphics = computed(() => {
  if (!appState.reportId) return null
  return appState.report?.settings?.sheetSettings?.[appState.sheetId]?.viewer || {}
})
const selectionItems = computed(() => viewerSelectionItems())
const primaryElNums = computed(() =>
  selectionElNumsForViewer(primaryModel.value?.versionId || ''),
)
const selectionCount = computed(() => selectionItems.value.length)
const selectedElementsTotal = computed(() =>
  viewerModels.value.reduce((acc, model) => acc + (Number(model.elements) || 0), 0),
)
const sceneElements = computed(() => viewerElements.value || selectedElementsTotal.value)

/** Группы видимых элементов для TanglViewer: null — фильтр не активен, массив — только перечисленные. */
const visibleElements = shallowRef(null)
const buildingFilterActive = ref('')
const buildingFilterLoading = ref(false)
const buildingFilterError = ref('')
let buildingFilterSeq = 0

const buildingFilterKey = computed(() => [
  String(props.building || '').trim(),
  appState.reportId || '',
  viewerModels.value
    .map((model) => `${model.setId ?? ''}:${model.versionId ?? ''}`)
    .join(','),
].join('|'))

/** Загрузить сырой состав элементов выбранного корпуса из активных наборов отчёта. */
async function loadBuildingFilter() {
  const seq = ++buildingFilterSeq
  const building = String(props.building || '').trim()
  const reportId = appState.reportId
  const models = viewerModels.value
  buildingFilterError.value = ''
  if (!building || !reportId || !models.length) {
    visibleElements.value = null
    buildingFilterActive.value = ''
    buildingFilterLoading.value = false
    return
  }
  buildingFilterLoading.value = true
  /* Пока новый фильтр не загружен, не показываем элементы прошлого корпуса. */
  visibleElements.value = []
  try {
    const result = await api.reportBuildingElements({
      reportId,
      setIds: models
        .map((model) => model.setId)
        .filter((id) => id !== undefined && id !== null)
        .join(','),
      building,
    })
    if (seq !== buildingFilterSeq) return
    const allowedVersions = new Set(models.map((model) => String(model.versionId || '')))
    const groups = (Array.isArray(result?.items) ? result.items : [])
      .filter((group) => allowedVersions.has(String(group?.modelVersionId || '')))
      .map((group) => ({
        modelVersionId: String(group.modelVersionId || ''),
        elNums: Array.isArray(group?.elNums) ? group.elNums : [],
      }))
    visibleElements.value = groups
    buildingFilterActive.value = building
  } catch (error) {
    if (seq !== buildingFilterSeq) return
    visibleElements.value = null
    buildingFilterActive.value = ''
    buildingFilterError.value = error?.message || 'Не удалось загрузить фильтр корпуса'
  } finally {
    if (seq === buildingFilterSeq) buildingFilterLoading.value = false
  }
}

watch(buildingFilterKey, loadBuildingFilter, { immediate: true })

async function loadSession() {
  const versionId = primaryModel.value?.versionId
  if (!versionId) {
    session.value = null
    sessionError.value = ''
    return
  }
  sessionLoading.value = true
  sessionError.value = ''
  try {
    session.value = await api.viewerSession(versionId)
  } catch (error) {
    session.value = null
    sessionError.value = error.message
  } finally {
    sessionLoading.value = false
  }
}

watch(
  [
    () => viewerModels.value.map((model) => [model.setId, model.versionId].join(':')).join(','),
    () => appState.reportRefreshRevision,
  ],
  () => {
    viewerReady.value = false
    viewerError.value = ''
    viewerElements.value = 0
    attempt.value += 1
    loadSession()
  },
  { immediate: true },
)

function onReady(payload) {
  viewerReady.value = true
  viewerError.value = ''
  viewerElements.value = payload?.elements || selectedElementsTotal.value
}

function onSelect(payload) {
  if (props.linked) {
    const items = (payload || []).map((item) => typeof item === 'number'
      ? { elNum: item, modelVersionId: primaryModel.value?.versionId }
      : item)
    emit('element-select', items)
    return
  }
  onViewerSelect(payload)
}

function onError(text) {
  viewerError.value = text || 'Ошибка 3D-вьюера'
}

function onGraphicsChange(settings) {
  if (!appState.reportId) return
  queueReportSettingsSave({ viewer: settings }, { delay: 600 })
}

function retryViewer() {
  viewerError.value = ''
  viewerReady.value = false
  attempt.value += 1
  loadSession()
}

function onToggleProperties() {
  propsBlock.value?.toggle()
}

function onCollapseProperties() {
  propsBlock.value?.collapse()
}
</script>

<template>
  <div class="viewer-workspace">
    <CollapsibleBlock
      ref="viewerBlock"
      class="pbi-card viewer-card viewer-workspace__viewer"
      title="Tangl Viewer"
      icon="cube"
    >
      <template #default="{ collapse }">
        <header class="viewer-card__header">
      <Icon name="cube" :size="14" class="viewer-card__icon" />
      <span class="pbi-card__title">Tangl Viewer</span>
      <span v-if="viewerModels.length" class="pbi-badge pbi-badge--accent">
        {{ fmtModelsCount(viewerModels.length) }} в 3D · {{ fmtInt(sceneElements) }} эл.
      </span>
      <span
        v-if="buildingFilterActive"
        class="pbi-badge pbi-badge--muted viewer-card__filter"
        :title="`В 3D показаны только элементы корпуса «${buildingFilterActive}»`"
      >
        корпус: {{ buildingFilterActive }}
      </span>
      <span v-if="buildingFilterLoading" class="pbi-badge pbi-badge--muted">фильтр 3D…</span>
      <span
        v-if="buildingFilterError"
        class="pbi-badge pbi-badge--warn"
        :title="buildingFilterError"
      >
        фильтр 3D не применён
      </span>
      <span
        v-if="demoModels.length"
        class="pbi-badge pbi-badge--warn"
        title="Демо-набор: синтетические данные без реальной версии Tangl, в 3D не загружается"
      >
        демо · без 3D
      </span>
      <span
        v-if="nativeModels.length"
        class="pbi-badge pbi-badge--muted"
        title="BimContour: данные выгружены из Revit и хранятся локально; 3D-просмотр доступен только для моделей Tangl Cloud"
      >
        BimContour · без 3D
      </span>
          <span class="pbi-card__spacer" />
          <button
            type="button"
            class="pbi-btn pbi-btn--xs viewer-card__collapse"
            data-collapsible-trigger
            title="Свернуть блок 3D-вьюера к ближайшей границе экрана"
            aria-label="Свернуть блок 3D-вьюера"
            @click="collapse"
          >
            <Icon name="chevronRight" :size="14" />
          </button>
        </header>

        <div v-if="appState.selection.row" class="viewer-card__selection">
      <Icon name="filter" :size="12" />
      <span class="ellipsis viewer-card__selection-label">
        {{ appState.selection.row.label }}
      </span>
      <span v-if="viewerModels.length" class="num viewer-card__selection-count">
        {{ fmtInt(selectionCount) }} эл. в 3D
      </span>
      <span v-if="appState.selection.loading" class="pbi-spinner pbi-spinner--sm" />
      <span class="pbi-card__spacer" />
      <button type="button" class="pbi-btn pbi-btn--xs" @click="linked ? onSelect([]) : clearSelection()">
        Снять выделение
      </button>
        </div>

        <div class="viewer-card__stage">
      <EmptyState
        v-if="!TanglViewer"
        icon="cube"
        compact
        title="3D-вьюер подключается"
        text="Компонент TanglViewer ещё не готов (его собирает viewer-агент). Матрица и данные отчёта работают без 3D."
        hint="Когда компонент появится в web/src/components/tangl-viewer/, он автоматически займёт этот слот."
      />

      <EmptyState
        v-else-if="!totalSelectedModels"
        icon="layers"
        compact
        title="Модели не выбраны"
        text="Выберите одну или несколько моделей в списке над таблицей и нажмите «Обновить данные»."
      />

      <EmptyState
        v-else-if="!viewerModels.length && noViewerModels.length"
        icon="cube"
        compact
        :title="noViewerTitle"
        :text="noViewerText"
      />

      <EmptyState
        v-else-if="!syncedModels.length"
        icon="database"
        compact
        title="Выбранные модели не загружены"
        :text="`Нет синхронизированных данных: ${unsyncedModels.map((model) => shortModelName(model.modelName)).join(', ')}. Загрузите выбранные модели из активного источника кнопкой «Обновить данные».`"
      />

      <EmptyState
        v-else-if="sessionError"
        icon="warning"
        compact
        title="Не удалось открыть сессию вьюера"
        :text="sessionError"
        action-label="Повторить"
        @action="retryViewer"
      />

      <div v-else class="viewer-card__mount">
        <TanglViewer
          :key="`${viewerModels.map((model) => model.versionId).join('_')}:${attempt}`"
          :active="active"
          :versions="viewerVersions"
          :version-id="primaryModel?.versionId"
          :selection="selectionItems"
          :selected-el-nums="primaryElNums"
          :visible-elements="visibleElements"
          :session="session"
          :auto-zoom="false"
          :graphics-settings="reportGraphics"
          :properties-host="propertiesHost"
          :properties-collapsed="propertiesCollapsed"
          height="100%"
          @ready="onReady"
          @select="onSelect"
          @error="onError"
          @graphics-change="onGraphicsChange"
          @toggle-properties="onToggleProperties"
          @collapse-properties="onCollapseProperties"
        />
        <div v-if="!viewerReady || sessionLoading" class="viewer-card__overlay">
          <span class="pbi-spinner" />
          <span>
            Загрузка 3D-моделей… {{ fmtModelsCount(viewerModels.length) }} в сцене. Первая загрузка
            может занять до минуты.
          </span>
        </div>
        <div v-if="viewerError" class="viewer-card__error">
          <Icon name="warning" :size="14" />
          <span class="grow">{{ viewerError }}</span>
          <button type="button" class="pbi-btn pbi-btn--xs" @click="retryViewer">
            Повторить
          </button>
        </div>
      </div>
        </div>
      </template>
    </CollapsibleBlock>

    <CollapsibleBlock
      v-if="viewerReady"
      ref="propsBlock"
      class="pbi-card viewer-workspace__props"
      title="Свойства элемента"
      icon="list"
      @update:collapsed="propertiesCollapsed = $event"
    >
      <template #default>
        <div ref="propertiesHost" class="viewer-workspace__props-host"></div>
      </template>
    </CollapsibleBlock>
  </div>
</template>

<style scoped>
.viewer-workspace {
  display: flex;
  flex: 1 1 auto;
  gap: var(--pbi-gap);
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
}

.viewer-workspace__viewer {
  flex: 1.35 1 0;
  min-width: 260px;
  overflow: hidden;
}

.viewer-workspace__props {
  flex: 1 1 0;
  min-width: 210px;
  overflow: hidden;
}

.viewer-workspace__props-host {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
}

.viewer-card__collapse {
  flex: none;
  width: 24px;
  height: 22px;
  padding: 0;
  justify-content: center;
}

.viewer-card {
  display: flex;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
  height: 100%;
}

.viewer-card__header {
  display: flex;
  align-items: center;
  gap: 7px;
  flex: none;
  min-height: 32px;
  padding: 4px 8px 4px 10px;
  border-bottom: 1px solid var(--pbi-border);
}

.viewer-card__icon {
  color: var(--pbi-accent-dark);
}

.viewer-card__selection {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
  padding: 4px 10px;
  background: var(--pbi-accent-tint);
  border-bottom: 1px solid rgba(17, 141, 255, 0.18);
  font-size: var(--pbi-fs-small);
  color: var(--pbi-fg);
}

.viewer-card__selection-label {
  max-width: 280px;
}

.viewer-card__selection-count {
  color: var(--pbi-accent-dark);
  font-family: var(--pbi-font-semibold);
}

.viewer-card__stage {
  position: relative;
  flex: 1;
  min-height: 0;
  overflow: hidden;
  background: #f5f4f2;
}

.viewer-card__mount {
  position: absolute;
  inset: 0;
}

.viewer-card__overlay {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 20px;
  background: rgba(245, 244, 242, 0.92);
  color: var(--pbi-fg-2);
  font-size: var(--pbi-fs-body);
  text-align: center;
  pointer-events: none;
}

.viewer-card__error {
  position: absolute;
  left: 10px;
  right: 10px;
  bottom: 10px;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border: 1px solid rgba(214, 69, 84, 0.45);
  border-radius: var(--pbi-radius-sm);
  background: rgba(255, 255, 255, 0.96);
  color: #8a2c38;
  font-size: var(--pbi-fs-small);
}
</style>
