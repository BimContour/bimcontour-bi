<script setup>
defineProps({
  result: { type: String, required: true },
  x: { type: Number, required: true },
  y: { type: Number, required: true },
})
</script>

<template>
  <span class="measurement-label" :style="{ left: `${x}px`, top: `${y}px` }" aria-hidden="true">{{ result }}</span>
</template>

<style scoped>
.measurement-label {
  position: absolute;
  z-index: 4;
  transform: translate(-50%, calc(-100% - 6px));
  padding: 3px 7px;
  border: 1px solid #006fbc;
  border-radius: 4px;
  background: #fff;
  color: #172433;
  font-size: 13px;
  font-weight: 700;
  white-space: nowrap;
  pointer-events: none;
}
</style>
