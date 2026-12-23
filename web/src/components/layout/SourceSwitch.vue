<script setup>
import { computed } from 'vue'

import { appState, setSource } from '@/stores/app'
import Icon from '@/components/common/Icon.vue'

const active = computed(() => appState.status?.activeSource || 'tangl')
const native = computed(() => appState.status?.sources?.bimcontour || null)
const nativeAvailable = computed(() => native.value?.available !== false)
const nativeTitle = computed(() => {
  if (!nativeAvailable.value) {
    return 'BimContour недоступен: ' + (native.value?.reason || 'источник не подключён')
  }
  const info = native.value
  const counts = info
    ? ` · моделей: ${info.models ?? 0}, версий: ${info.versions ?? 0}`
    : ''
  return `BimContour — данные, выгруженные Revit-плагином BimContour BI${counts}`
})

function choose(source) {
  if (source === active.value || appState.dataRefreshing) return
  if (source === 'bimcontour' && !nativeAvailable.value) return
  setSource(source)
}
</script>

<template>
  <div class="source-switch" role="group" aria-label="Источник данных">
    <button
      type="button"
      class="source-switch__item"
      :class="{ 'is-active': active === 'tangl' }"
      :disabled="appState.dataRefreshing"
      title="Tangl Cloud — основной источник (Platform API)"
      @click="choose('tangl')"
    >
      <span class="pbi-dot" :class="appState.status?.sources?.tangl?.available === false ? 'pbi-dot--bad' : 'pbi-dot--good'" />
      <Icon name="database" :size="12" />
      <span>Tangl</span>
    </button>
    <button
      type="button"
      class="source-switch__item"
      :class="{ 'is-active': active === 'bimcontour' }"
      :disabled="!nativeAvailable || appState.dataRefreshing"
      :title="nativeTitle"
      @click="choose('bimcontour')"
    >
      <span class="pbi-dot" :class="nativeAvailable ? 'pbi-dot--good' : 'pbi-dot--bad'" />
      <Icon name="database" :size="12" />
      <span>BimContour</span>
    </button>
  </div>
</template>

<style scoped>
.source-switch {
  display: inline-flex;
  align-items: center;
  height: 26px;
  padding: 1px;
  border: 1px solid var(--pbi-border-strong);
  border-radius: 13px;
  background: var(--pbi-bg);
  flex: none;
}

.source-switch__item {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  padding: 0 8px;
  border: none;
  border-radius: 11px;
  background: transparent;
  font-size: var(--pbi-fs-small);
  color: var(--pbi-fg-2);
  white-space: nowrap;
}

.source-switch__item .pbi-dot {
  width: 6px;
  height: 6px;
  box-shadow: none;
}

.source-switch__item:hover:not(:disabled) {
  color: var(--pbi-fg);
}

.source-switch__item.is-active {
  background: var(--pbi-surface);
  color: var(--pbi-fg);
  font-family: var(--pbi-font-semibold);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.14);
}

.source-switch__item:disabled {
  opacity: 0.55;
  cursor: default;
}
</style>
