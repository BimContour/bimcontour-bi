<script setup>
import { appState } from '@/stores/app'
import ViewerPanel from '@/components/general/ViewerPanel.vue'
import BimContourViewerPanel from '@/components/general/BimContourViewerPanel.vue'

defineProps({
  building: { type: String, default: '' },
  footprints: { type: Array, default: () => [] },
})
const emit = defineEmits(['select'])
</script>

<template>
  <BimContourViewerPanel
    v-if="appState.status?.activeSource === 'bimcontour'"
    :building="building"
    :footprints="footprints"
    linked
    @element-select="emit('select', $event)"
  />
  <ViewerPanel v-else :building="building" linked @element-select="emit('select', $event)" />
</template>
