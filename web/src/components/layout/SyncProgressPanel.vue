<script setup>
import { computed } from 'vue'

import { refreshData, showToast } from '@/stores/app'
import { closeSync, cancelSync, syncState } from '@/stores/sync'
import { fmtInt, fmtPercent, itemStateLabel, jobStateLabel, stageLabel } from '@/utils/format'
import Icon from '@/components/common/Icon.vue'
import ProgressBar from '@/components/common/ProgressBar.vue'

const props = defineProps({
  inline: { type: Boolean, default: false },
})

const job = computed(() => syncState.job)
/** После синхронизации автоматически обновляется снимок отчёта — это ещё «идёт работа». */
const postProcessing = computed(() => syncState.postProcessing === 'report')
const active = computed(() =>
  ['queued', 'running'].includes(job.value?.state) || postProcessing.value,
)
const percent = computed(() => Number(job.value?.progress?.percent) || 0)
const indeterminate = computed(() => active.value && !job.value?.progress?.done && !postProcessing.value)
const badgeClass = computed(() => {
  if (postProcessing.value) return 'pbi-badge--accent'
  return (
    ({
      queued: 'pbi-badge--muted',
      running: 'pbi-badge--accent',
      done: 'pbi-badge--good',
      error: 'pbi-badge--bad',
      cancelled: 'pbi-badge--muted',
    })[job.value?.state] || 'pbi-badge--muted'
  )
})
const badgeLabel = computed(() =>
  postProcessing.value ? 'Обновление отчёта' : jobStateLabel(job.value?.state),
)
const totalModels = computed(
  () => job.value?.progress?.total ?? job.value?.items?.length ?? 0,
)
const doneModels = computed(() => {
  const items = job.value?.items || []
  const finished = items.filter((item) =>
    ['done', 'skipped', 'error'].includes(item.state),
  ).length
  return Math.max(Number(job.value?.progress?.done) || 0, finished)
})
const modelsProgressLabel = computed(() => {
  if (!job.value || totalModels.value < 2) return ''
  const current = Math.min(doneModels.value + 1, totalModels.value)
  return `модель ${current} из ${totalModels.value} · готово ${doneModels.value}`
})

const footerHint = computed(() => {
  if (syncState.error) return 'Задача не запущена'
  if (syncState.starting) return 'Отправка запроса на сервер…'
  if (postProcessing.value) return 'Обновляю снимок отчёта до свежих версий…'
  if (active.value) return `${stageLabel(job.value?.stage)} · ${fmtPercent(percent.value)}`
  if (job.value?.state === 'done') {
    return `Завершено в ${formatTime(job.value.finishedAt)}`
  }
  return job.value?.message || ''
})

function formatTime(iso) {
  if (!iso) return '—'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '—'
  return date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

function logTime(iso) {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

function itemDotClass(item) {
  switch (item?.state) {
    case 'done':
      return 'pbi-dot--good'
    case 'error':
      return 'pbi-dot--bad'
    case 'running':
      return 'pbi-dot--warn'
    default:
      return ''
  }
}

function refreshAndClose() {
  refreshData()
  closeSync()
}

function onClose() {
  closeSync()
  if (syncState.error) showToast(syncState.error, 'error')
}
</script>

<template>
  <div class="sync-panel" :class="{ 'sync-panel--inline': props.inline }" role="dialog" aria-label="Прогресс синхронизации">
    <header class="sync-panel__header">
      <Icon name="sync" :size="14" :class="{ 'sync-panel__spin': active }" class="sync-panel__icon" />
      <span class="sync-panel__title">Синхронизация данных</span>
      <span v-if="job" class="pbi-badge" :class="badgeClass">{{ badgeLabel }}</span>
      <span v-else-if="syncState.starting" class="pbi-spinner pbi-spinner--sm" />
      <span class="pbi-card__spacer" />
      <button type="button" class="pbi-btn pbi-btn--icon pbi-btn--sm" title="Свернуть панель" @click="onClose">
        <Icon name="close" :size="12" />
      </button>
    </header>

    <div class="sync-panel__body">
      <div v-if="syncState.error" class="sync-panel__error">
        <Icon name="warning" :size="14" />
        <span class="grow">{{ syncState.error }}</span>
      </div>

      <div v-else-if="syncState.starting" class="sync-panel__loading">
        <span class="pbi-spinner pbi-spinner--sm" />
        Запуск задачи синхронизации…
      </div>

      <template v-else-if="job">
        <div class="sync-panel__progress-row">
          <span class="sync-panel__stage">{{ postProcessing ? 'Обновление отчёта' : job.state === 'done' ? 'Готово' : stageLabel(job.stage) }}</span>
          <span v-if="modelsProgressLabel" class="sync-panel__models">{{ modelsProgressLabel }}</span>
          <span class="sync-panel__percent num">{{ fmtPercent(percent) }}</span>
        </div>
        <ProgressBar :percent="percent" :indeterminate="indeterminate" :height="8" />
        <div class="sync-panel__message">{{ job.message || '—' }}</div>

        <div v-if="job.items?.length" class="sync-panel__items">
          <div v-for="(item, index) in job.items" :key="(item.versionId || index) + item.modelName" class="sync-panel__item">
            <span class="sync-panel__item-index tiny muted">{{ index + 1 }}.</span>
            <span class="pbi-dot" :class="itemDotClass(item)" />
            <span class="sync-panel__item-name ellipsis" :title="item.modelName">{{ item.modelName }}</span>
            <span v-if="item.versionId" class="tiny muted mono">{{ item.versionId.slice(0, 8) }}</span>
            <span class="tiny sync-panel__item-state">{{ itemStateLabel(item.state) }}</span>
            <span v-if="item.elements" class="tiny muted num">{{ fmtInt(item.elements) }} эл.</span>
          </div>
        </div>

        <div v-if="job.result?.sets?.length" class="sync-panel__result">
          <div v-for="set in job.result.sets" :key="set.setId" class="sync-panel__result-item">
            <Icon name="check" :size="13" class="sync-panel__result-icon" />
            <span class="ellipsis grow">Набор №{{ set.setId }} · {{ set.modelName || set.versionId }}</span>
            <span class="tiny num">{{ fmtInt(set.elements) }} эл. · {{ set.fields }} полей</span>
          </div>
        </div>

        <details v-if="job.log?.length" class="sync-panel__log" :open="job.log.length < 10">
          <summary class="sync-panel__log-summary">Лог синхронизации ({{ job.log.length }})</summary>
          <div class="sync-panel__log-lines">
            <div
              v-for="(line, index) in job.log"
              :key="index"
              class="sync-panel__log-line"
              :class="`is-${line.level || 'info'}`"
            >
              <span class="sync-panel__log-time">{{ logTime(line.ts) }}</span>
              <span>{{ line.text }}</span>
            </div>
          </div>
        </details>
      </template>

      <div v-else class="sync-panel__loading">Задача не запущена</div>
    </div>

    <footer class="sync-panel__footer">
      <span class="grow ellipsis">{{ footerHint }}</span>
      <button
        v-if="job && ['done', 'error', 'cancelled'].includes(job.state)"
        type="button"
        class="pbi-btn pbi-btn--sm"
        :disabled="postProcessing"
        @click="refreshAndClose"
      >
        <span v-if="postProcessing" class="pbi-spinner pbi-spinner--sm" />
        <Icon v-else name="refresh" :size="11" />
        {{ postProcessing ? 'Обновление отчёта…' : 'Обновить данные' }}
      </button>
      <button v-else type="button" class="pbi-btn pbi-btn--sm" @click="cancelSync">
        Свернуть
      </button>
    </footer>
  </div>
</template>

<style scoped>
.sync-panel {
  position: fixed;
  right: 14px;
  bottom: 14px;
  z-index: 95;
  width: 440px;
  max-width: calc(100vw - 28px);
  max-height: min(70vh, 560px);
  display: flex;
  flex-direction: column;
  background: var(--pbi-surface);
  border: 1px solid var(--pbi-border-strong);
  border-radius: var(--pbi-radius);
  box-shadow: var(--pbi-shadow-pop);
  overflow: hidden;
}

.sync-panel--inline {
  position: static;
  width: 100%;
  max-width: none;
  max-height: 380px;
  box-shadow: none;
  flex: none;
}

.sync-panel__header {
  display: flex;
  align-items: center;
  gap: 7px;
  flex: none;
  padding: 6px 8px 6px 10px;
  border-bottom: 1px solid var(--pbi-border);
  background: var(--pbi-surface-alt);
}

.sync-panel__icon {
  color: var(--pbi-accent-dark);
}

.sync-panel__spin {
  animation: sync-rotate 1.4s linear infinite;
}

@keyframes sync-rotate {
  to {
    transform: rotate(360deg);
  }
}

.sync-panel__title {
  font-family: var(--pbi-font-semibold);
  font-size: 13px;
  font-weight: 600;
}

.sync-panel__body {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.sync-panel__error {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border: 1px solid rgba(214, 69, 84, 0.45);
  border-radius: var(--pbi-radius-sm);
  background: rgba(214, 69, 84, 0.08);
  color: #8a2c38;
  font-size: var(--pbi-fs-small);
}

.sync-panel__loading {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 0;
  color: var(--pbi-fg-2);
  font-size: var(--pbi-fs-small);
}

.sync-panel__progress-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}

.sync-panel__stage {
  font-family: var(--pbi-font-semibold);
  font-size: var(--pbi-fs-body);
}

.sync-panel__models {
  font-size: var(--pbi-fs-label);
  color: var(--pbi-accent-dark);
  background: var(--pbi-accent-tint);
  border-radius: 8px;
  padding: 1px 7px;
  white-space: nowrap;
}

.sync-panel__percent {
  font-family: var(--pbi-font-display);
  font-size: 20px;
  font-weight: 700;
  color: var(--pbi-accent-dark);
}

.sync-panel__message {
  font-size: var(--pbi-fs-small);
  color: var(--pbi-fg-2);
  font-variant-numeric: tabular-nums;
}

.sync-panel__items {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 5px 6px;
  border: 1px solid var(--pbi-border);
  border-radius: var(--pbi-radius-sm);
  background: var(--pbi-surface-alt);
}

.sync-panel__item {
  display: flex;
  align-items: center;
  gap: 7px;
  min-height: 20px;
  font-size: var(--pbi-fs-small);
}

.sync-panel__item .pbi-dot {
  width: 6px;
  height: 6px;
  box-shadow: none;
}

.sync-panel__item-name {
  flex: 1;
  min-width: 0;
}

.sync-panel__item-state {
  color: var(--pbi-fg-2);
  white-space: nowrap;
}

.sync-panel__result {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 5px 6px;
  border: 1px solid rgba(26, 171, 64, 0.35);
  border-radius: var(--pbi-radius-sm);
  background: rgba(26, 171, 64, 0.07);
  font-size: var(--pbi-fs-small);
}

.sync-panel__result-item {
  display: flex;
  align-items: center;
  gap: 6px;
}

.sync-panel__result-icon {
  color: var(--pbi-good);
}

.sync-panel__log {
  border-top: 1px solid var(--pbi-border);
  padding-top: 6px;
}

.sync-panel__log-summary {
  cursor: pointer;
  font-size: var(--pbi-fs-small);
  color: var(--pbi-fg-2);
  user-select: none;
}

.sync-panel__log-lines {
  margin-top: 4px;
  max-height: 150px;
  overflow: auto;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.sync-panel__log-line {
  display: flex;
  gap: 6px;
  font-size: 11px;
  color: var(--pbi-fg-2);
  line-height: 1.35;
}

.sync-panel__log-line.is-success {
  color: #137a2d;
}

.sync-panel__log-line.is-warn {
  color: #7a6500;
}

.sync-panel__log-line.is-error {
  color: #a32a37;
}

.sync-panel__log-time {
  flex: none;
  font-variant-numeric: tabular-nums;
  color: var(--pbi-fg-3);
}

.sync-panel__footer {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
  padding: 5px 10px;
  border-top: 1px solid var(--pbi-border);
  background: var(--pbi-surface-alt);
  font-size: var(--pbi-fs-small);
  color: var(--pbi-fg-2);
}

.mono {
  font-family: Consolas, 'Courier New', monospace;
}
</style>
