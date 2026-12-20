<script setup>
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'

import { BimContourScene } from './core/scene.js'
import { isItemSelected } from './core/geometry.js'

const props = defineProps({
  /** Geometry items from BimContour Storage (meshes and/or bounds boxes, metres). */
  items: { type: Array, default: () => [] },
  /** Selected elements: [{ modelVersionId?, elNum?, guid? }]. */
  selection: { type: Array, default: () => [] },
})

const emit = defineEmits(['ready', 'select'])
const host = ref(null)
let scene = null
let disposed = false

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
  disposed = false
  scene = new BimContourScene(host.value, {
    onPick,
    onReady: (payload) => emit('ready', payload),
  })
  scene.setItems(props.items)
  applySelection(props.selection)
})

watch(() => props.items, (items) => {
  if (!scene) return
  scene.setItems(Array.isArray(items) ? items : [])
  applySelection(props.selection)
})

watch(() => props.selection, (selection) => applySelection(selection), { deep: true })

onBeforeUnmount(() => {
  disposed = true
  scene?.dispose()
  scene = null
})

defineExpose({ fit, focusSelection })
</script>

<template>
  <div ref="host" class="bc-viewer" />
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
</style>
