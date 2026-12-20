<script setup>
import { computed, ref } from 'vue'

import { apiState, probeBackend } from '@/api'
import { appState, showToast } from '@/stores/app'
import Icon from '@/components/common/Icon.vue'

const busy = ref(false)

const show = computed(() => apiState.mode === 'mock' || !!appState.bootError)

const text = computed(() => {
  if (apiState.mode === 'mock') {
    return (
      'API недоступен: сервер BimContour BI на порту 8790 не отвечает. Показаны нейтральные демонстрационные данные ' +
      '(синтетические статьи, лист «ТЭП» и учебная модель DEMO-01). ' +
      (apiState.lastError ? `Причина: ${apiState.lastError}.` : '')
    )
  }
  if (appState.bootError) return `Ошибка запуска клиента: ${appState.bootError}`
  return ''
})

async function retry() {
  if (busy.value) return
  busy.value = true
  const ok = await probeBackend()
  busy.value = false
  if (ok) showToast('Соединение с API восстановлено — данные перезагружены', 'success')
  else showToast('API по-прежнему недоступен (порт 8790)', 'error')
}
</script>

<template>
  <div v-if="show" class="api-banner" role="status">
    <Icon name="warning" :size="14" class="api-banner__icon" />
    <span class="api-banner__text grow">{{ text }}</span>
    <button type="button" class="pbi-btn pbi-btn--sm api-banner__retry" :disabled="busy" @click="retry">
      <span v-if="busy" class="pbi-spinner pbi-spinner--sm" />
      <Icon v-else name="refresh" :size="12" />
      Повторить подключение
    </button>
  </div>
</template>

<style scoped>
.api-banner {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
  min-height: 30px;
  padding: 4px 12px;
  background: rgba(217, 179, 0, 0.13);
  border-bottom: 1px solid rgba(217, 179, 0, 0.45);
  font-size: var(--pbi-fs-small);
  color: #5c4d00;
}

.api-banner__icon {
  color: #8a7400;
}

.api-banner__text {
  line-height: 1.3;
}

.api-banner__retry {
  flex: none;
  background: rgba(255, 255, 255, 0.75);
}
</style>
