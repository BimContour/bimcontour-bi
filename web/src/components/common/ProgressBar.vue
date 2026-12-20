<script setup>
import { computed } from 'vue'

const props = defineProps({
  percent: { type: Number, default: 0 },
  indeterminate: { type: Boolean, default: false },
  height: { type: Number, default: 6 },
})

const width = computed(() => `${Math.max(0, Math.min(100, Number(props.percent) || 0))}%`)
</script>

<template>
  <div class="pbi-progress" :style="{ height: height + 'px' }" role="progressbar" :aria-valuenow="Math.round(percent)">
    <div
      class="pbi-progress__bar"
      :class="{ 'is-indeterminate': indeterminate }"
      :style="indeterminate ? {} : { width }"
    />
  </div>
</template>
