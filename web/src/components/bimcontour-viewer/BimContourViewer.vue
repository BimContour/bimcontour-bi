<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'

import { api } from '@/api'
import Icon from '@/components/common/Icon.vue'
import MeasurementLabel from '@/components/common/MeasurementLabel.vue'
import ViewerLevels from '@/components/common/ViewerLevels.vue'
import { formatDistance } from '@/utils/format'
import { BimContourScene } from './core/scene.js'
import { isItemSelected } from './core/geometry.js'

const props = defineProps({
  /** Geometry items from BimContour Storage (meshes and/or bounds boxes, metres). */
  items: { type: Array, default: () => [] },
  footprints: { type: Array, default: () => [] },
  visibleKeys: { type: Set, default: null },
  active: { type: Boolean, default: true },
  versionIds: { type: Array, default: () => [] },
  /** Selected elements: [{ modelVersionId?, elNum?, guid? }]. */
  selection: { type: Array, default: () => [] },
})

const emit = defineEmits(['ready', 'select'])
const host = ref(null)
const measuring = ref(false)
const pointCount = ref(0)
const distance = ref(null)
const distancePosition = ref(null)
const levelsOpen = ref(false)
const levels = ref([])
const levelsLoading = ref(false)
const levelsError = ref('')
const rulerHint = computed(() => distance.value !== null ? formatDistance(distance.value) : (
  pointCount.value ? 'Укажите вторую точку на модели' : 'Укажите первую точку на модели'
))
let scene = null

function toggleRuler() {
  measuring.value = !measuring.value
  scene?.setMeasuring(measuring.value)
}

watch([levelsOpen, () => JSON.stringify(props.versionIds)], async ([open, versionKey], _, onCleanup) => {
  if (!open) return
  let current = true
  onCleanup(() => { current = false })
  levels.value = []
  levelsError.value = ''
  levelsLoading.value = true
  try {
    const results = await Promise.all(JSON.parse(versionKey).map((id) => api.bimcontourLevels(id)))
    if (current) levels.value = results.flatMap(({ items }) => items || [])
  } catch (error) {
    if (current) levelsError.value = error?.message || 'Не удалось получить уровни'
  } finally {
    if (current) levelsLoading.value = false
  }
})
watch([levelsOpen, levels], ([open, entries]) => {
  scene?.setLevels(open ? entries.map(({ elevation }) => elevation) : [])
})

function selectionEntry(item) {
  return {
    modelVersionId: item.modelVersionId ?? null,
    elNum: item.elNum ?? null,
    guid: item.guid ?? null,
  }
}

function onPick(item, additive) {
  if (!scene) return
  if (!item) {
    if (!additive) emit('select', [])
    return
  }
  const current = Array.isArray(props.selection) ? props.selection : []
  const entry = selectionEntry(item)
  if (!additive) {
    emit('select', [entry])
    scene.setSelection([entry])
    return
  }
  const exists = current.some((selected) => {
    if (selected && typeof selected === 'object') {
      if (selected.guid && entry.guid && selected.guid === entry.guid) return true
      return selected.elNum === entry.elNum
        && (selected.modelVersionId || entry.modelVersionId)
        && selected.modelVersionId === entry.modelVersionId
    }
    return selected === entry.elNum
  })
  const next = exists
    ? current.filter((selected) => {
      if (selected && typeof selected === 'object') {
        if (selected.guid && entry.guid && selected.guid === entry.guid) return false
        return !(selected.elNum === entry.elNum && selected.modelVersionId === entry.modelVersionId)
      }
      return selected !== entry.elNum
    })
    : [...current, entry]
  emit('select', next)
  scene.setSelection(next)
}

function applySelection(selection) {
  scene?.setSelection(Array.isArray(selection) ? selection : [])
}

function fit() {
  scene?.fit()
}

function focusSelection() {
  scene?.focusSelection(props.selection)
}

onMounted(() => {
  scene = new BimContourScene(host.value, {
    onPick,
    onReady: (payload) => emit('ready', payload),
    onMeasure: (count, metres) => {
      pointCount.value = count
      distance.value = metres
    },
    onMeasurePosition: (position) => { distancePosition.value = position },
  })
  scene.setActive(props.active)
  scene.setVisibleKeys(props.visibleKeys)
  scene.setItems(props.items)
  scene.setFootprints(props.footprints)
  applySelection(props.selection)
})

watch([() => props.items, () => props.footprints, () => props.visibleKeys], ([items, footprints, keys], previous) => {
  if (!scene) return
  if (keys !== previous[2]) scene.setVisibleKeys(keys)
  if (footprints !== previous[1]) scene.setFootprints(footprints)
  if (items !== previous[0]) scene.setItems(items)
  applySelection(props.selection)
})

watch(() => props.active, (active) => scene?.setActive(active), { flush: 'post' })
watch(() => props.selection, (selection) => applySelection(selection), { deep: true })

onBeforeUnmount(() => {
  scene?.dispose()
  scene = null
})

defineExpose({ fit, focusSelection })
</script>

<template>
  <div class="bc-viewer" @keydown.esc="measuring && toggleRuler()">
    <div ref="host" class="bc-viewer__canvas" :class="{ 'is-measuring': measuring }" />
    <div class="bc-viewer__tools" role="toolbar" aria-label="Инструменты 3D-вьюера">
      <button type="button" class="pbi-btn pbi-btn--sm" :aria-pressed="measuring" :disabled="!items.length && !footprints.length"
        title="Измерить расстояние" aria-label="Линейка" @click="toggleRuler">
        <Icon name="ruler" :size="16" />
      </button>
      <button type="button" class="pbi-btn pbi-btn--sm" :aria-expanded="levelsOpen" :disabled="!versionIds.length"
        title="Уровни модели" aria-label="Уровни" @click="levelsOpen = !levelsOpen">
        <Icon name="levels" :size="16" />
      </button>
    </div>
    <ViewerLevels v-if="levelsOpen" class="bc-viewer__levels" :levels="levels" :error="levelsError" :loading="levelsLoading" />
    <MeasurementLabel v-if="distancePosition && distance !== null" :result="formatDistance(distance)"
      :x="distancePosition.x" :y="distancePosition.y" />
    <div v-if="measuring" class="bc-viewer__ruler" role="status">{{ rulerHint }}</div>
  </div>
</template>

<style scoped>
.bc-viewer {
  position: relative;
  width: 100%;
  height: 100%;
  min-height: 240px;
  overflow: hidden;
  background: #f5f4f2;
  touch-action: none;
}

.bc-viewer__canvas { position: absolute; inset: 0; }
.bc-viewer__canvas.is-measuring { cursor: crosshair; }
.bc-viewer__tools { position: absolute; top: 8px; left: 8px; display: flex; gap: 4px; }
.bc-viewer__tools button[aria-pressed='true'],
.bc-viewer__tools button[aria-expanded='true'] { color: var(--pbi-accent-dark); border-color: var(--pbi-accent); }
.bc-viewer__levels { position: absolute; top: 38px; left: 8px; }
.bc-viewer__ruler {
  position: absolute;
  left: 8px;
  bottom: 8px;
  padding: 5px 8px;
  background: var(--pbi-surface);
  color: var(--pbi-fg);
  border: 1px solid var(--pbi-border);
  border-radius: 4px;
  pointer-events: none;
}
</style>
