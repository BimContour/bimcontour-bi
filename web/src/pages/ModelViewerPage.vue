<script setup>
import { computed, onMounted, ref, watch } from 'vue'

import { api } from '@/api'
import { appState, navigate } from '@/stores/app'
import { fmtDateTime, fmtInt } from '@/utils/format'
import BimContourViewer from '@/components/bimcontour-viewer/BimContourViewer.vue'
import BimContourElementProperties from '@/components/general/BimContourElementProperties.vue'
import EmptyState from '@/components/common/EmptyState.vue'
import Icon from '@/components/common/Icon.vue'
import CollapsibleBlock from '@/components/common/CollapsibleBlock.vue'

/*
 * Просмотр модели BimContour из каталога «Модели»: 3D-сцена (меши из Storage) и
 * свойства выбранного элемента. Не требует добавлять модель в отчёт.
 */
const routeModelId = computed(() => appState.routeInfo?.modelId || '')
const routeVersionId = computed(() => appState.routeInfo?.versionId || '')

const modelName = ref('')
const versions = ref([])
const versionId = ref('')
const versionsLoading = ref(false)
const versionsError = ref('')
const geometryItems = ref([])
const loadingGeometry = ref(false)
const progressText = ref('')
const geometryError = ref('')
const selection = ref([])
const viewerRef = ref(null)
let geometrySeq = 0

const currentVersion = computed(() => versions.value.find((version) => version.id === versionId.value) || null)
const versionLabel = (version) => {
  const bits = [`v${version.versionIndex}`]
  if (version.date) bits.push(fmtDateTime(version.date))
  bits.push(`${fmtInt(version.totalElementsCount ?? version.elements)} эл.`)
  bits.push(`геометрия: ${fmtInt(version.geometryElements || 0)}`)
  return bits.join(' · ')
}
const emptyTitle = computed(() => (
  (currentVersion.value?.geometryElements || 0) === 0 ? 'В этой версии нет геометрии для 3D' : 'Геометрия не загружена'
))
const emptyText = computed(() => (
  (currentVersion.value?.geometryElements || 0) === 0
    ? 'Версия содержит только табличные данные. Обновите BimContour Exporter, откройте нужный вид в Revit и выгрузите модель заново с включённой передачей геометрии.'
    : 'В версии есть геометрия, но API не вернул ни одного элемента. Нажмите «Повторить».'
))

async function loadVersions() {
  versionsLoading.value = true
  versionsError.value = ''
  try {
    const result = await api.modelVersions(routeModelId.value)
    modelName.value = result.modelName || routeModelId.value
    versions.value = Array.isArray(result.items) ? result.items : []
    const requested = routeVersionId.value
    versionId.value = versions.value.some((version) => version.id === requested)
      ? requested
      : (versions.value[0]?.id || '')
    if (!versionId.value) {
      versionsError.value = 'У модели нет опубликованных версий.'
      geometryItems.value = []
      return
    }
    await loadGeometry()
  } catch (error) {
    versionsError.value = error?.message || 'Не удалось загрузить модель'
    geometryItems.value = []
  } finally {
    versionsLoading.value = false
  }
}

async function loadGeometry() {
  const seq = ++geometrySeq
  selection.value = []
  geometryError.value = ''
  geometryItems.value = []
  progressText.value = ''
  if (!versionId.value) {
    loadingGeometry.value = false
    return
  }
  loadingGeometry.value = true
  const collected = []
  let offset = 0
  let total = null
  let guard = 0
  try {
    do {
      const page = await api.bimcontourGeometry({ versionId: versionId.value, offset, limit: 5000 })
      if (seq !== geometrySeq) return
      const pageItems = Array.isArray(page?.items) ? page.items : []
      total = Number(page?.total) || 0
      progressText.value = `Загрузка геометрии: ${fmtInt(Math.min(offset + pageItems.length, total))} из ${fmtInt(total)}`
      for (const item of pageItems) collected.push({ ...item, modelVersionId: versionId.value })
      geometryItems.value = collected.slice()
      offset += pageItems.length
      guard += 1
      if (!pageItems.length) break
    } while (offset < total && guard < 1000)
    if (seq !== geometrySeq) return
    geometryItems.value = collected
  } catch (error) {
    if (seq !== geometrySeq) return
    geometryError.value = error?.message || 'Не удалось загрузить геометрию модели'
    geometryItems.value = []
  } finally {
    if (seq === geometrySeq) {
      loadingGeometry.value = false
      progressText.value = ''
    }
  }
}

function onVersionChange() {
  loadGeometry()
}

function onSelect(next) {
  selection.value = Array.isArray(next) ? next : []
}

function fitViewer() {
  viewerRef.value?.fit()
}

function focusSelection() {
  viewerRef.value?.focusSelection()
}

function goModels() {
  navigate('/models')
}

watch(routeModelId, (next, previous) => {
  if (next && next !== previous) loadVersions()
})

onMounted(loadVersions)
</script>

<template>
  <div class="model-view-page">
    <div class="page-titlebar">
      <button type="button" class="model-view__back" title="Вернуться к каталогу моделей" @click="goModels">
        <Icon name="chevronLeft" :size="13" />
        Модели
      </button>
      <h1 class="page-titlebar__title" :title="modelName">{{ modelName || 'Просмотр модели' }}</h1>
      <div class="page-titlebar__meta">
        <span v-if="currentVersion" class="pbi-badge pbi-badge--light">v{{ currentVersion.versionIndex }}</span>
        <span v-if="currentVersion" class="model-view__meta-text">{{ fmtInt(currentVersion.totalElementsCount ?? currentVersion.elements) }} эл.</span>
        <span v-if="currentVersion" class="model-view__meta-text">геометрия: {{ fmtInt(currentVersion.geometryElements || 0) }}</span>
        <select
          v-if="versions.length"
          class="pbi-select model-view__version-select"
          :value="versionId"
          title="Версия модели"
          @change="versionId = $event.target.value; onVersionChange()"
        >
          <option v-for="version in versions" :key="version.id" :value="version.id">{{ versionLabel(version) }}</option>
        </select>
      </div>
    </div>

    <EmptyState
      v-if="versionsError"
      icon="warning"
      compact
      title="Не удалось открыть модель"
      :text="versionsError"
      action-label="К моделям"
      @action="goModels"
    />

    <div v-else class="model-view__body">
      <CollapsibleBlock
        class="pbi-card model-view__viewer-card"
        title="BimContour Viewer"
        icon="cube"
      >
        <template #default="{ collapse }">
          <header class="model-view__viewer-header">
            <Icon name="cube" :size="14" class="model-view__icon" />
            <span class="pbi-card__title">BimContour Viewer</span>
            <span v-if="geometryItems.length" class="pbi-badge pbi-badge--accent">{{ fmtInt(geometryItems.length) }} эл. с геометрией</span>
            <span v-if="loadingGeometry" class="pbi-badge pbi-badge--muted">{{ progressText || 'загрузка…' }}</span>
            <span v-if="selection.length" class="pbi-badge pbi-badge--muted">выбрано: {{ fmtInt(selection.length) }}</span>
            <span class="pbi-card__spacer" />
            <button type="button" class="pbi-btn pbi-btn--xs" :disabled="!geometryItems.length" title="Вписать модель в окно" @click="fitViewer">
              Вписать всё
            </button>
            <button type="button" class="pbi-btn pbi-btn--xs" :disabled="!geometryItems.length || !selection.length" title="Приблизить к выделенным элементам" @click="focusSelection">
              К выделению
            </button>
            <button
              type="button"
              class="pbi-btn pbi-btn--xs model-view__collapse"
              data-collapsible-trigger
              title="Свернуть блок 3D-вьюера к ближайшей границе экрана"
              aria-label="Свернуть блок 3D-вьюера"
              @click="collapse"
            >
              <Icon name="chevronRight" :size="14" />
            </button>
          </header>
          <div class="model-view__stage">
            <EmptyState
              v-if="versionsLoading || (loadingGeometry && !geometryItems.length)"
              icon="cube"
              compact
              title="Загрузка 3D-модели…"
              :text="progressText || 'Читаю каталог версий BimContour Storage.'"
            />
            <EmptyState
              v-else-if="geometryError"
              icon="warning"
              compact
              title="Не удалось загрузить геометрию"
              :text="geometryError"
              action-label="Повторить"
              @action="loadGeometry"
            />
            <EmptyState
              v-else-if="!geometryItems.length"
              icon="cube"
              compact
              :title="emptyTitle"
              :text="emptyText"
              action-label="Повторить"
              @action="loadGeometry"
            />
            <template v-else>
              <BimContourViewer
                ref="viewerRef"
                class="model-view__viewer"
                :items="geometryItems"
                :version-ids="versionId ? [versionId] : []"
                :selection="selection"
                @select="onSelect"
              />
              <div v-if="loadingGeometry" class="model-view__overlay">
                <span class="pbi-spinner" /> {{ progressText }}
              </div>
            </template>
          </div>
        </template>
      </CollapsibleBlock>

      <CollapsibleBlock
        class="pbi-card model-view__props-card"
        title="Свойства элемента"
        icon="list"
      >
        <template #default="{ collapse }">
          <BimContourElementProperties
            embedded
            :selection="selection"
            :fallback-version-id="versionId"
            @collapse="collapse"
          />
        </template>
      </CollapsibleBlock>
    </div>
  </div>
</template>

<style scoped>
.model-view-page {
  display: flex;
  flex-direction: column;
  gap: var(--pbi-gap);
  flex: 1;
  min-height: 0;
}

.page-titlebar {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: none;
  min-height: var(--pbi-page-title-h);
  padding: 0 12px 0 8px;
  border-radius: var(--pbi-radius);
  background: linear-gradient(90deg, #12239e 0%, #1a3bb5 60%, #118dff 140%);
  color: #ffffff;
  box-shadow: 0 1px 2px rgba(18, 35, 158, 0.25);
}

.model-view__back {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  height: 26px;
  padding: 0 8px;
  border: 1px solid rgba(255, 255, 255, 0.35);
  border-radius: 13px;
  background: rgba(255, 255, 255, 0.12);
  color: #fff;
  font: inherit;
  font-size: var(--pbi-fs-small);
  cursor: pointer;
  flex: none;
}
.model-view__back:hover { background: rgba(255, 255, 255, 0.22); }

.page-titlebar__title {
  margin: 0;
  font-family: var(--pbi-font-display);
  font-size: var(--pbi-fs-page-title);
  font-weight: 700;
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
  min-width: 0;
  flex: none;
}

.model-view__meta-text { font-size: var(--pbi-fs-small); color: rgba(255, 255, 255, 0.82); white-space: nowrap; }

.pbi-badge--light {
  background: rgba(255, 255, 255, 0.18);
  border-color: rgba(255, 255, 255, 0.5);
  color: #ffffff;
}

.model-view__version-select {
  max-width: 310px;
  background: rgba(255, 255, 255, 0.14);
  color: #ffffff;
  border-color: rgba(255, 255, 255, 0.45);
}
.model-view__version-select option { color: var(--pbi-fg); background: var(--pbi-surface); }

.model-view__body {
  display: flex;
  gap: var(--pbi-gap);
  flex: 1;
  min-height: 0;
}

.model-view__viewer-card {
  display: flex;
  flex-direction: column;
  flex: 2.2 1 0;
  min-width: 0;
  min-height: 0;
}

.model-view__collapse {
  flex: none;
  width: 24px;
  height: 22px;
  padding: 0;
  justify-content: center;
}

.model-view__viewer-header {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  flex: none;
  min-height: 34px;
  padding: 4px 8px 4px 10px;
  border-bottom: 1px solid var(--pbi-border);
}
.model-view__icon { color: var(--pbi-accent-dark); }

.model-view__stage {
  position: relative;
  flex: 1;
  min-height: 0;
  overflow: hidden;
  background: #f5f4f2;
}
.model-view__viewer { position: absolute; inset: 0; }
.model-view__overlay {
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
  pointer-events: none;
}

.model-view__props-card {
  display: flex;
  flex-direction: column;
  flex: 1 1 0;
  min-width: 260px;
  min-height: 0;
  overflow: hidden;
  padding: 0;
}
.model-view__props-card :deep(.bc-props) { border-left: none; }
</style>
