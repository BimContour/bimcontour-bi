<script setup>
import { computed } from 'vue'

const props = defineProps({
  name: { type: String, required: true },
  size: { type: [Number, String], default: 16 },
})

/** Иконки 16×16, рисуются штрихом (стиль Fluent/Office, как у Power BI). */
const ICONS = {
  refresh: ['M13.4 8a5.4 5.4 0 1 1-1.85-4.1', 'M13.4 2.6v3.1h-3.1'],
  search: ['M6.9 10.9a4 4 0 1 0 0-8 4 4 0 0 0 0 8z', 'M9.8 9.8l3.8 3.8'],
  close: ['M4 4l8 8', 'M12 4l-8 8'],
  chevronDown: ['M4 6l4 4 4-4'],
  chevronRight: ['M6 4l4 4-4 4'],
  chevronUp: ['M4 10l4-4 4 4'],
  chevronLeft: ['M10 4L6 8l4 4'],
  cube: [
    'M8 1.9l5.3 3.05v6.1L8 14.1l-5.3-3.05v-6.1z',
    'M8 8l5.3-3.05',
    'M8 8L2.7 4.95',
    'M8 8v6.1',
  ],
  database: [
    'M8 5.4c2.65 0 4.8-.85 4.8-1.9S10.65 1.6 8 1.6 3.2 2.45 3.2 3.5 5.35 5.4 8 5.4z',
    'M3.2 3.5v9c0 1.05 2.15 1.9 4.8 1.9s4.8-.85 4.8-1.9v-9',
    'M3.2 8c0 1.05 2.15 1.9 4.8 1.9s4.8-.85 4.8-1.9',
  ],
  check: ['M3 8.4l3.4 3.4L13 4.6'],
  warning: ['M8 2.3L14.4 13.4H1.6z', 'M8 6.2v3.2', 'M8 11.5v.1'],
  info: ['M8 2.2a5.8 5.8 0 1 0 0 11.6A5.8 5.8 0 0 0 8 2.2z', 'M8 7.3v3.9', 'M8 4.9v.1'],
  table: [
    'M3 3.6h10a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1z',
    'M2 6.5h12',
    'M2 9.5h12',
    'M6.2 3.6v8.9',
  ],
  filter: ['M2.5 3.2h11L9.4 8.6v4.2l-2.8 1.3V8.6z'],
  play: ['M5 3.4l6.9 4.6L5 12.6z'],
  sliders: [
    'M2.6 4.6h10.8',
    'M2.6 8h10.8',
    'M2.6 11.4h10.8',
    'M5.4 3.1v3',
    'M10.6 6.5v3',
    'M4.6 9.9v3',
  ],
  external: ['M6.6 3.2H3.4v9.4h9.4V9.4', 'M9.2 3.2h3.6v3.6', 'M12.8 3.2L7.4 8.6'],
  layers: [
    'M8 2.2l5.6 2.9L8 8 2.4 5.1z',
    'M2.4 8.1L8 11l5.6-2.9',
    'M2.4 11.1L8 14l5.6-2.9',
  ],
  key: ['M5.4 5.4a2.6 2.6 0 1 0 0 5.2 2.6 2.6 0 0 0 0-5.2z', 'M8 8h6', 'M11.2 8v2.1', 'M13 8v1.5'],
  swap: ['M2.8 5.5h8.6', 'M9 3l2.4 2.5L9 8', 'M13.2 10.5H4.6', 'M7 8l-2.4 2.5L7 13'],
  list: ['M5.6 4h8', 'M5.6 8h8', 'M5.6 12h8', 'M2.8 3.6v.1', 'M2.8 7.6v.1', 'M2.8 11.6v.1'],
  plus: ['M8 3.5v9', 'M3.5 8h9'],
  minus: ['M3.5 8h9'],
  fullscreen: ['M2.5 6V2.5H6', 'M10 2.5h3.5V6', 'M13.5 10v3.5H10', 'M6 13.5H2.5V10'],
  fullscreenExit: ['M2.5 6H6V2.5', 'M10 2.5V6h3.5', 'M13.5 10H10v3.5', 'M6 13.5V10H2.5'],
  ruler: ['M2 10.1 10.1 2l3.9 3.9L5.9 14z', 'M5 7.1l1.5 1.5M7.5 4.6 9 6.1M9.8 2.3l1.5 1.5'],
  levels: ['M2.5 3.5h11M2.5 8h11M2.5 12.5h11', 'M4.6 2v3M4.6 6.5v3M4.6 11v3'],
  expandAll: ['M3.6 5.6L8 10l4.4-4.4', 'M3.6 2.4L8 6.8l4.4-4.4'],
  collapseAll: ['M3.6 10.4L8 6l4.4 4.4', 'M3.6 13.6L8 9.2l4.4 4.4'],
  arrowUp: ['M8 13V3', 'M3.8 7.2L8 3l4.2 4.2'],
  arrowDown: ['M8 3v10', 'M3.8 8.8L8 13l4.2-4.2'],
  building: [
    'M3.5 13.5V4.2L8 2.4l4.5 1.8v9.3',
    'M6 6.5h1.2M8.8 6.5H10M6 9h1.2M8.8 9H10',
    'M2.6 13.5h10.8',
  ],
  clock: ['M8 2.2a5.8 5.8 0 1 0 0 11.6A5.8 5.8 0 0 0 8 2.2z', 'M8 4.9V8l2.2 1.4'],
  sync: [
    'M2.6 6.2A5.6 5.6 0 0 1 13.2 5',
    'M13.2 2.4V5h-2.6',
    'M13.4 9.8A5.6 5.6 0 0 1 2.8 11',
    'M2.8 13.6V11h2.6',
  ],
  dot: ['M8 5.6a2.4 2.4 0 1 0 0 4.8 2.4 2.4 0 0 0 0-4.8z'],
  grip: ['M6 4.2v.1', 'M10 4.2v.1', 'M6 8v.1', 'M10 8v.1', 'M6 11.8v.1', 'M10 11.8v.1'],
  copy: [
    'M6 4.4h5.6a1 1 0 0 1 1 1v5.6a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V5.4a1 1 0 0 1 1-1z',
    'M3.4 10.6H3a1 1 0 0 1-1-1V3.4a1 1 0 0 1 1-1h6.2a1 1 0 0 1 1 1v.4',
  ],
  download: ['M8 2.5v7.4', 'M4.7 6.8L8 10l3.3-3.2', 'M2.8 12.6h10.4'],
  upload: ['M8 13.5V3', 'M4.7 6.3L8 3l3.3 3.3', 'M2.8 13.5h10.4'],
}

const paths = computed(() => ICONS[props.name] || [])
const px = computed(() => (typeof props.size === 'number' ? `${props.size}px` : props.size))
</script>

<template>
  <svg
    class="pbi-icon"
    :style="{ width: px, height: px }"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    stroke-width="1.4"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path v-for="(d, index) in paths" :key="index" :d="d" />
  </svg>
</template>

<style scoped>
.pbi-icon {
  flex: none;
  display: block;
}
</style>
