<script setup>
import { inject, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref } from 'vue'
import { reportViewerSlotKey } from './report-viewer-slot'

const props = defineProps({
  building: { type: String, default: '' },
  footprints: { type: Array, default: () => [] },
  linked: { type: Boolean, default: false },
})
const emit = defineEmits(['select'])
const activeSlot = inject(reportViewerSlotKey)
const host = ref(null)
const slot = {
  get host() { return host.value },
  get building() { return props.building },
  get footprints() { return props.footprints },
  get linked() { return props.linked },
  select(items) { emit('select', items) },
}

function attach() {
  activeSlot.value = slot
}

function detach() {
  if (activeSlot.value === slot) activeSlot.value = null
}

onMounted(attach)
onActivated(attach)
onDeactivated(detach)
onBeforeUnmount(detach)
</script>

<template>
  <div ref="host" class="report-viewer-slot" />
</template>

<style scoped>
.report-viewer-slot {
  display: flex;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
}
</style>
