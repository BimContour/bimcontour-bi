<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'

import { apiState } from '@/api/state'
import { appState, refreshToken } from '@/stores/app'
import { fmtDateTime, fmtTimeLeft } from '@/utils/format'
import Icon from '@/components/common/Icon.vue'

const now = ref(Date.now())
let timer = null

onMounted(() => {
  timer = setInterval(() => {
    now.value = Date.now()
  }, 30000)
})
onBeforeUnmount(() => clearInterval(timer))

const token = computed(() => appState.status?.token || null)
const valid = computed(
  () => !!token.value?.valid && new Date(token.value.expiresAt).getTime() > now.value,
)
const timeLeft = computed(() => (token.value ? fmtTimeLeft(token.value.expiresAt) : '—'))
const tooltip = computed(() => {
  if (!token.value) return 'Статус токена неизвестен — API не отвечает'
  return [
    `Токен Tangl: ${token.value.user || '—'}`,
    `Действует до ${fmtDateTime(token.value.expiresAt)}`,
    `Источник: ${token.value.source || '—'}`,
    'Клик — перечитать токен из конфига Revit',
  ].join('\n')
})
const busy = computed(() => appState.statusLoading)
const demo = computed(() => apiState.mode === 'mock')

async function onClick() {
  if (busy.value) return
  await refreshToken()
}
</script>

<template>
  <button
    type="button"
    class="token-chip"
    :class="{ 'is-bad': token && !valid, 'is-muted': !token }"
    :title="tooltip"
    :disabled="busy"
    @click="onClick"
  >
    <span
      class="pbi-dot"
      :class="demo ? 'pbi-dot--warn' : valid ? 'pbi-dot--good' : 'pbi-dot--bad'"
    />
    <Icon name="key" :size="13" class="token-chip__key" />
    <span class="token-chip__text">
      <template v-if="!token">Токен: нет данных</template>
      <template v-else-if="valid">Токен&nbsp;·&nbsp;{{ timeLeft }}</template>
      <template v-else>Токен истёк</template>
    </span>
    <span v-if="busy" class="pbi-spinner pbi-spinner--sm" />
    <Icon v-else name="refresh" :size="11" class="token-chip__refresh" />
  </button>
</template>

<style scoped>
.token-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 9px;
  border: 1px solid var(--pbi-border-strong);
  border-radius: 13px;
  background: var(--pbi-surface);
  color: var(--pbi-fg);
  font-size: var(--pbi-fs-small);
  white-space: nowrap;
  flex: none;
}

.token-chip:hover:not(:disabled) {
  background: var(--pbi-bg);
  border-color: #a19f9d;
}

.token-chip:disabled {
  cursor: default;
}

.token-chip .pbi-dot {
  width: 6px;
  height: 6px;
  box-shadow: none;
}

.token-chip__key {
  color: var(--pbi-fg-2);
}

.token-chip__text {
  font-variant-numeric: tabular-nums;
}

.token-chip__refresh {
  color: var(--pbi-fg-3);
}

.token-chip:hover .token-chip__refresh {
  color: var(--pbi-accent);
}

.token-chip.is-bad {
  border-color: rgba(214, 69, 84, 0.5);
  background: rgba(214, 69, 84, 0.06);
}

.token-chip.is-muted {
  color: var(--pbi-fg-2);
}
</style>
