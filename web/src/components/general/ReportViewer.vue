<script setup>
import { computed, inject, shallowRef } from 'vue'
import { appState } from '@/stores/app'
import BimContourViewerPanel from './BimContourViewerPanel.vue'
import ViewerPanel from './ViewerPanel.vue'
import { reportViewerSlotKey } from './report-viewer-slot'

const slot = inject(reportViewerSlotKey)
const parking = shallowRef(null)
const target = computed(() => slot.value?.host || parking.value)
const configuration = computed((last) => {
  const active = slot.value
  if (!active) return last
  return { building: active.building, footprints: active.footprints, linked: active.linked }
})

function onSelect(items) {
  slot.value?.select(items)
}
</script>

<template>
  <div ref="parking" class="report-viewer-parking" aria-hidden="true" inert />
  <Teleport v-if="target" :to="target">
    <BimContourViewerPanel
      v-if="appState.status?.activeSource === 'bimcontour'"
      :active="Boolean(slot)"
      :building="configuration?.building"
      :footprints="configuration?.footprints"
      :linked="configuration?.linked"
      @element-select="onSelect"
    />
    <ViewerPanel
      v-else
      :active="Boolean(slot)"
      :building="configuration?.building"
      :linked="configuration?.linked"
      @element-select="onSelect"
    />
  </Teleport>
</template>

<style scoped>
.report-viewer-parking {
  position: fixed;
  top: 0;
  left: -10000px;
  width: 640px;
  height: 480px;
  visibility: hidden;
  pointer-events: none;
}
</style>
