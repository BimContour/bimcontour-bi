<script setup>
import { computed, ref, shallowRef, watch } from 'vue'

import { api } from '@/api'
import {
  appState,
  isNativeSet,
  onViewerSelect,
  selectedSyncedModels,
  viewerSelectionItems,
} from '@/stores/app'
import { fmtInt, fmtModelsCount, shortModelName } from '@/utils/format'
import BimContourViewer from '@/components/bimcontour-viewer/BimContourViewer.vue'
import EmptyState from '@/components/common/EmptyState.vue'
import Icon from '@/components/common/Icon.vue'
import BimContourElementProperties from '@/components/general/BimContourElementProperties.vue'
import { roomFootprintGeometry } from '@/components/bimcontour-viewer/core/room-footprints'

/*
 * 3D-просмотр второго источника данных. Геометрия (меши или габаритные боксы)
 * выгружается Revit-плагином BimContour Exporter в BimContour Storage; BI
 * проксирует её через /api/viewer/bimcontour/geometry. Выделение синхронизировано
 * с матрицей и «Элементами статьи»: ElNum — тот же, что в элементах набора.
 */
const props = defineProps({
  /** Срез «Корпус»: '' — все корпуса, иначе только элементы выбранного корпуса. */
  building: { type: String, default: '' },
  linked: { type: Boolean, default: false },
  footprints: { type: Array, default: () => [] },
})
const emit = defineEmits(['element-select'])

const nativeModels = computed(() => selectedSyncedModels().filter((model) => isNativeSet(model)))
const versionIds = computed(() => nativeModels.value.map(({ versionId }) => versionId).filter(Boolean))
const dataKey = computed(() => nativeModels.value
  .map((model) => `${model.setId ?? ''}:${model.versionId ?? ''}`)
  .join('|'))

const geometryItems = shallowRef([])
const loading = ref(false)
const error = ref('')
const loadedElements = ref(0)
const loadedTriangles = ref(0)
const viewerRef = ref(null)
let loadSeq = 0

const selection = computed(() => viewerSelectionItems()
  .filter((item) => Number.isFinite(Number(item?.elNum)))
  .map((item) => ({ modelVersionId: item.modelVersionId || '', elNum: Number(item.elNum) })))
const selectionCount = computed(() => selection.value.length)

const buildingFilterKey = computed(() => [
  String(props.building || '').trim(),
  appState.reportId || '',
  dataKey.value,
].join('|'))
const allowedKeys = shallowRef(null)
const buildingFilterActive = ref('')
const buildingFilterLoading = ref(false)
const buildingFilterError = ref('')
let buildingSeq = 0

const sceneItems = computed(() => {
  if (!props.footprints.length) return geometryItems.value
  const existing = new Set(geometryItems.value.map((item) => `${item.modelVersionId}:${item.elNum}`))
  const missing = props.footprints.filter((item) => !existing.has(`${item.modelVersionId}:${item.elNum}`))
  return [...geometryItems.value, ...missing.map(roomFootprintGeometry).filter(Boolean)]
})
const visibleItems = computed(() => {
  if (!allowedKeys.value) return sceneItems.value
  return sceneItems.value.filter((item) => allowedKeys.value.has(`${item.modelVersionId}:${item.elNum}`))
})
const modelsTotal = computed(() => nativeModels.value.length)
const sceneElements = computed(() => visibleItems.value.length || loadedElements.value)
const emptyReason = computed(() => {
  if (nativeModels.value.length && !sceneItems.value.length) {
    return {
      title: 'Геометрия модели не выгружена',
      text: 'В BimContour Storage есть только табличные данные этой версии. Включите передачу геометрии в окне плагина BimContour Exporter, повторите выгрузку в Revit и обновите данные отчёта. Матрица и «Элементы статьи» работают и без 3D.',
    }
  }
  return {
    title: 'В выбранном корпусе нет геометрии',
    text: 'Смените срез «Корпус» на «Все корпуса» или проверьте, что элементы корпуса попали в выгрузку.',
  }
})

async function loadGeometry() {
  const seq = ++loadSeq
  const models = nativeModels.value.map((model) => ({ ...model }))
  if (!models.length) {
    geometryItems.value = []
    loadedElements.value = 0
    loadedTriangles.value = 0
    error.value = ''
    loading.value = false
    return
  }
  loading.value = true
  error.value = ''
  const collected = []
  let triangles = 0
  try {
    for (const model of models) {
      let offset = 0
      let total = null
      let guard = 0
      do {
        const page = await api.bimcontourGeometry({ versionId: model.versionId, offset, limit: 5000 })
        if (seq !== loadSeq) return
        const pageItems = Array.isArray(page?.items) ? page.items : []
        total = Number(page?.total) || 0
        for (const item of pageItems) {
          collected.push({ ...item, modelVersionId: model.versionId })
          triangles += Number(item.triangles) || 0
        }
        offset += pageItems.length
        guard += 1
        if (!pageItems.length) break
      } while (offset < total && guard < 1000)
      if (seq !== loadSeq) return
      // Показываем уже загруженные модели, не дожидаясь остальных.
      geometryItems.value = collected.slice()
    }
    if (seq !== loadSeq) return
    geometryItems.value = collected
    loadedElements.value = collected.length
    loadedTriangles.value = triangles
  } catch (cause) {
    if (seq !== loadSeq) return
    geometryItems.value = []
    loadedElements.value = 0
    loadedTriangles.value = 0
    error.value = cause?.message || 'Не удалось загрузить геометрию BimContour'
  } finally {
    if (seq === loadSeq) loading.value = false
  }
}

async function loadBuildingFilter() {
  const seq = ++buildingSeq
  const building = String(props.building || '').trim()
  const reportId = appState.reportId
  const models = nativeModels.value.map((model) => ({ ...model }))
  buildingFilterError.value = ''
  if (!building || !reportId || !models.length) {
    allowedKeys.value = null
    buildingFilterActive.value = ''
    buildingFilterLoading.value = false
    return
  }
  buildingFilterLoading.value = true
  try {
    const result = await api.reportBuildingElements({
      reportId,
      setIds: models.map((model) => model.setId).filter((id) => id !== undefined && id !== null).join(','),
      building,
    })
    if (seq !== buildingSeq) return
    const keys = new Set()
    for (const group of Array.isArray(result?.items) ? result.items : []) {
      for (const elNum of Array.isArray(group?.elNums) ? group.elNums : []) {
        keys.add(`${group.modelVersionId}:${elNum}`)
      }
    }
    allowedKeys.value = keys
    buildingFilterActive.value = building
  } catch (cause) {
    if (seq !== buildingSeq) return
    allowedKeys.value = null
    buildingFilterActive.value = ''
    buildingFilterError.value = cause?.message || 'Не удалось применить фильтр корпуса'
  } finally {
    if (seq === buildingSeq) buildingFilterLoading.value = false
  }
}

watch(dataKey, () => {
  loadGeometry()
}, { immediate: true })

watch(buildingFilterKey, () => {
  loadBuildingFilter()
}, { immediate: true })

function onSelect(payload) {
  if (props.linked) {
    emit('element-select', Array.isArray(payload) ? payload : [])
    return
  }
  onViewerSelect(Array.isArray(payload) ? payload : [])
}

function onReady(payload) {
  if (payload?.elements) loadedElements.value = payload.elements
  if (payload?.triangles !== undefined) loadedTriangles.value = payload.triangles
}

function fitViewer() {
  viewerRef.value?.fit()
}

function focusSelection() {
  viewerRef.value?.focusSelection()
}

function goModels() {
  window.location.hash = '#/models'
}
</script>

<template>
  <section class="bcv-card">
    <header class="bcv-card__header">
      <Icon name="cube" :size="14" class="bcv-card__icon" />
      <span class="pbi-card__title">BimContour Viewer</span>
      <span v-if="geometryItems.length" class="pbi-badge pbi-badge--accent">
        {{ fmtModelsCount(modelsTotal) }} в 3D · {{ fmtInt(sceneElements) }} эл.
      </span>
      <span
        v-if="buildingFilterActive"
        class="pbi-badge pbi-badge--muted"
        :title="`В 3D показаны только элементы корпуса «${buildingFilterActive}»`"
      >
        корпус: {{ buildingFilterActive }}
      </span>
      <span v-if="buildingFilterLoading" class="pbi-badge pbi-badge--muted">фильтр 3D…</span>
      <span v-if="buildingFilterError" class="pbi-badge pbi-badge--warn" :title="buildingFilterError">
        фильтр 3D не применён
      </span>
      <span class="pbi-card__spacer" />
      <button
        type="button"
        class="pbi-btn pbi-btn--xs"
        :disabled="!visibleItems.length"
        title="Вписать всю модель в окно"
        @click="fitViewer"
      >
        Вписать всё
      </button>
      <button
        type="button"
        class="pbi-btn pbi-btn--xs"
        :disabled="!visibleItems.length || !selectionCount"
        title="Приблизить камеру к выделенным элементам"
        @click="focusSelection"
      >
        К выделению
      </button>
    </header>

    <div v-if="selectionCount" class="bcv-card__selection">
      <Icon name="filter" :size="12" />
      <span>Выбрано элементов: {{ fmtInt(selectionCount) }}</span>
      <span v-if="loadedTriangles" class="muted">· треугольников: {{ fmtInt(loadedTriangles) }}</span>
    </div>

    <div class="bcv-card__body">
      <div class="bcv-card__stage">
        <EmptyState
          v-if="loading && !geometryItems.length"
          icon="cube"
          compact
          title="Загрузка 3D-модели BimContour…"
          text="Читаю геометрию версии из BimContour Storage."
        />
        <EmptyState
          v-else-if="error"
          icon="warning"
          compact
          title="Не удалось загрузить геометрию BimContour"
          :text="error"
          action-label="Повторить"
          @action="loadGeometry"
        />
        <EmptyState
          v-else-if="!nativeModels.length"
          icon="layers"
          compact
          title="Модели BimContour не загружены"
          text="Выберите модель на странице «Модели» и синхронизируйте её — после этого геометрия появится в 3D."
          action-label="Перейти к «Моделям»"
          @action="goModels"
        />
        <EmptyState
          v-else-if="!visibleItems.length && !loading"
          icon="cube"
          compact
          :title="emptyReason.title"
          :text="emptyReason.text"
        />
        <div v-else class="bcv-card__mount">
          <BimContourViewer
            ref="viewerRef"
            :items="visibleItems"
            :version-ids="versionIds"
            :selection="selection"
            @select="onSelect"
            @ready="onReady"
          />
          <div v-if="loading" class="bcv-card__overlay">
            <span class="pbi-spinner" />
            <span>Догрузка геометрии… {{ nativeModels.map((model) => shortModelName(model.modelName)).join(', ') }}</span>
          </div>
        </div>
      </div>
      <BimContourElementProperties
        class="bcv-card__props"
        :selection="selection"
        :fallback-version-id="nativeModels[0]?.versionId || ''"
      />
    </div>
  </section>
</template>

<style scoped>
.bcv-card {
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
}

.bcv-card__header {
  display: flex;
  align-items: center;
  gap: 7px;
  flex: none;
  min-height: 32px;
  padding: 4px 8px 4px 10px;
  border-bottom: 1px solid var(--pbi-border);
}

.bcv-card__icon {
  color: var(--pbi-accent-dark);
}

.bcv-card__selection {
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

.bcv-card__stage {
  position: relative;
  flex: 1;
  min-width: 0;
  min-height: 440px;
  overflow: hidden;
  background: #f5f4f2;
}

.bcv-card__body {
  display: flex;
  flex: 1;
  min-height: 0;
}

.bcv-card__props {
  width: 350px;
  flex: none;
}

.bcv-card__mount {
  position: absolute;
  inset: 0;
}

.bcv-card__overlay {
  position: absolute;
  left: 10px;
  bottom: 10px;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 5px 10px;
  border-radius: var(--pbi-radius-sm);
  background: rgba(255, 255, 255, 0.94);
  box-shadow: var(--pbi-shadow-pop);
  color: var(--pbi-fg-2);
  font-size: var(--pbi-fs-small);
}
</style>
