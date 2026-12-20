<script setup>
/**
 * Компактные иконки тулбара 3D-вьюера (24×24, stroke = currentColor).
 *
 * Набор повторяет иконки BudgetCalculation (fit/isolate/hide/eye/focus/axes/settings),
 * но описания хранятся прямо в компоненте: отдельные SVG-файлы в web/dist не нужны.
 */
import { computed } from 'vue'

const props = defineProps({
  name: { type: String, default: 'settings' },
  size: { type: [Number, String], default: 15 },
})

/* Только path-команды: circle/rect выражаются дугами — так проще хранить все иконки одним массивом. */
const ICONS = {
  /* Вписать всю модель в окно. */
  'fit-all': [
    'M8 3H5a2 2 0 0 0-2 2v3',
    'M16 3h3a2 2 0 0 1 2 2v3',
    'M21 16v3a2 2 0 0 1-2 2h-3',
    'M8 21H5a2 2 0 0 1-2-2v-3',
  ],
  /* Приблизить выделение (фокус). */
  focus: [
    'M12 9a3 3 0 1 0 0 6a3 3 0 1 0 0-6',
    'M12 3v3',
    'M12 18v3',
    'M3 12h3',
    'M18 12h3',
  ],
  /* Оставить только выделенные элементы. */
  isolate: [
    'M4 8V6a2 2 0 0 1 2-2h2',
    'M16 4h2a2 2 0 0 1 2 2v2',
    'M20 16v2a2 2 0 0 1-2 2h-2',
    'M8 20H6a2 2 0 0 1-2-2v-2',
    'M7 12s2.2-3.5 5-3.5 5 3.5 5 3.5-2.2 3.5-5 3.5S7 12 7 12Z',
    'M12 10.4a1.6 1.6 0 1 0 0 3.2a1.6 1.6 0 1 0 0-3.2',
  ],
  /* Скрыть выделенные элементы. */
  hide: [
    'M3 3l18 18',
    'M6.71 6.71C4.27 8.36 2.5 12 2.5 12s3.5 6 9.5 6c1.6 0 3.03-.43 4.24-1.09',
    'M10.73 5.15A9.77 9.77 0 0 1 12 5c6 0 9.5 7 9.5 7a17.7 17.7 0 0 1-2.27 3.13',
    'M9.88 9.88a3 3 0 0 0 4.24 4.24',
  ],
  /* Показать все элементы. */
  eye: [
    'M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z',
    'M12 9a3 3 0 1 0 0 6a3 3 0 1 0 0-6',
  ],
  /* Снять выделение / закрыть. */
  close: ['M6 6l12 12', 'M18 6L6 18'],
  /* Переключение между выбранными элементами. */
  'chevron-left': ['M15 5l-7 7 7 7'],
  'chevron-right': ['M9 5l7 7-7 7'],
  /* Режим вращения (орбита). */
  orbit: [
    'M20.5 12a8.5 8.5 0 1 1-2.7-6.2',
    'M21 3.5v5h-5',
    'M12 9.5a2.5 2.5 0 1 0 0 5a2.5 2.5 0 1 0 0-5',
  ],
  /* Режим полёта. */
  fly: ['M3 11l18-8-8 18-2.5-7.5L3 11Z', 'M10.5 13.5L21 3'],
  /* Осевые линии модели. */
  axes: [
    'M3.5 3.5h17v17h-17z',
    'M9 3.5v17',
    'M15 3.5v17',
    'M3.5 9h17',
    'M3.5 15h17',
  ],
  /* Рамка сечения. */
  crop: [
    'M6 3v13a2 2 0 0 0 2 2h13',
    'M3 6h13a2 2 0 0 1 2 2v13',
  ],
  /* Куб границ. */
  bounds: [
    'M21 8l-9-5-9 5 9 5 9-5Z',
    'M3 8v8l9 5 9-5V8',
    'M12 13v8',
  ],
  /* Свойства элемента. */
  properties: [
    'M9 6h11',
    'M9 12h11',
    'M9 18h11',
    'M4 6h1',
    'M4 12h1',
    'M4 18h1',
  ],
  /* Настройки графики. */
  settings: [
    'M4 7h16',
    'M4 17h16',
    'M9 5a2 2 0 1 0 0 4a2 2 0 1 0 0-4',
    'M15 15a2 2 0 1 0 0 4a2 2 0 1 0 0-4',
  ],
}

const paths = computed(() => ICONS[props.name] || ICONS.settings)
const pixels = computed(() => (typeof props.size === 'number' ? `${props.size}px` : props.size))
</script>

<template>
  <svg
    class="tanglv-icon"
    :width="pixels"
    :height="pixels"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.7"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
    focusable="false"
  >
    <path v-for="(d, index) in paths" :key="index" :d="d" />
  </svg>
</template>

<style scoped>
.tanglv-icon {
  display: block;
  flex: 0 0 auto;
  pointer-events: none;
}
</style>
