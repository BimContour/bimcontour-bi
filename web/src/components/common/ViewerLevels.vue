<script setup>
import { computed } from 'vue'
import { fmtNumber } from '@/utils/format'

const props = defineProps({
  levels: { type: Array, default: () => [] },
  error: { type: String, default: '' },
  loading: { type: Boolean, default: false },
})

const levels = computed(() => {
  const unique = new Map(props.levels.map((level) => [JSON.stringify([level.name, level.elevation]), level]))
  return [...unique.values()].sort((a, b) => a.elevation - b.elevation || a.name.localeCompare(b.name, 'ru'))
})
</script>

<template>
  <section class="viewer-levels" aria-label="Уровни модели">
    <div v-if="loading" role="status">Загрузка уровней…</div>
    <div v-else-if="error" role="alert">{{ error }}</div>
    <div v-else-if="!levels.length">В модели нет отметок уровней</div>
    <dl v-else>
      <div v-for="({ name, elevation }, index) in levels" :key="index">
        <dt>{{ name }}</dt>
        <dd>{{ fmtNumber(elevation, 3) }} м</dd>
      </div>
    </dl>
  </section>
</template>

<style scoped>
.viewer-levels {
  max-width: min(320px, 85%);
  max-height: 65%;
  overflow: auto;
  padding: 8px 10px;
  font-size: var(--pbi-fs-small);
  color: var(--pbi-fg);
  background: var(--pbi-surface);
  border: 1px solid var(--pbi-border);
  border-radius: 4px;
  box-shadow: 0 2px 6px #0002;
  overscroll-behavior: contain;
}

dl { margin: 0; }
dl > div { display: flex; justify-content: space-between; gap: 16px; padding: 3px 0; }
dd { margin: 0; white-space: nowrap; font-variant-numeric: tabular-nums; }
</style>
