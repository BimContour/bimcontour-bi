<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'

import { api } from '@/api'
import {
  appState,
  isModelSelected,
  navigate,
  selectedSyncedModels,
  toggleModelSelection,
} from '@/stores/app'
import { fmtDate, fmtInt, fmtModelsCount, shortModelName } from '@/utils/format'
import Icon from '@/components/common/Icon.vue'

const open = ref(false)
const root = ref(null)
const search = ref('')
const loading = ref(false)
const loadingMore = ref(false)
const items = ref([])
const total = ref(0)
const page = ref(1)
const pageSize = 40
const error = ref(null)
let debounceTimer = null

/* Оптимистичное состояние чекбокса: клик анимируется сразу, а пересчёт отчёта
   (PUT + перерисовка матрицы) запускается после кадра — иначе UI-поток занят
   и чекбокс визуально «залипает» до ответа сервера. */
const pendingChecks = ref(new Map())
const toggleBusy = ref(false)

/* Пикер стоит в тулбаре страницы отчёта: поповер раскрывается вниз от кнопки. */

const selectedCount = computed(() => appState.selectedModels.length)
const syncedCount = computed(() => selectedSyncedModels().length)
const selectedNames = computed(() =>
  appState.selectedModels.map((model) => shortModelName(model.modelName)),
)
const triggerTitle = computed(() =>
  selectedCount.value
    ? `${fmtModelsCount(selectedCount.value)}: ${appState.selectedModels.map((m) => m.modelName).join(', ')}`
    : 'Выбрать модели для отчёта (можно несколько)',
)
const triggerName = computed(() => {
  if (!selectedCount.value) return 'Выбрать модели'
  if (selectedCount.value === 1) return appState.selectedModels[0].modelName
  return selectedNames.value.join(', ')
})
const triggerMeta = computed(() => {
  if (!selectedCount.value) return 'можно выбрать несколько'
  return `${fmtModelsCount(selectedCount.value)} · загружено ${syncedCount.value}`
})

function syncSetOf(model) {
  if (!model?.id) return null
  return appState.syncSets
    .filter((set) => String(set.modelId) === String(model.id))
    .reduce((best, set) => {
      if (!best) return set
      return Number(set.versionIndex) > Number(best.versionIndex) ? set : best
    }, null)
}

async function load({ reset = true } = {}) {
  if (reset) {
    page.value = 1
    items.value = []
    loading.value = true
  } else {
    loadingMore.value = true
  }
  error.value = null
  try {
    const result = await api.models({
      search: search.value,
      page: page.value,
      pageSize,
    })
    const nextItems = result.items || []
    items.value = reset ? nextItems : items.value.concat(nextItems)
    total.value = result.total ?? items.value.length
  } catch (err) {
    error.value = err.message
  } finally {
    loading.value = false
    loadingMore.value = false
  }
}

function loadMore() {
  if (loading.value || loadingMore.value) return
  if (items.value.length >= total.value) return
  page.value += 1
  load({ reset: false })
}

function toggleOpen() {
  open.value = !open.value
  if (open.value) {
    search.value = ''
    load()
  }
}

function onSearchInput(event) {
  search.value = event.target.value
  if (debounceTimer) clearTimeout(debounceTimer)
  debounceTimer = setTimeout(() => load(), 260)
}

function isModelChecked(model) {
  const id = String(model.id)
  const pending = pendingChecks.value.get(id)
  return pending === undefined ? isModelSelected(model.id) : pending
}

/** Ждём два кадра, чтобы анимация чекбокса успела отрисоваться до пересчёта отчёта.
 *  В фоновой вкладке rAF может быть заморожен — тогда страхуемся таймером. */
function nextFrame() {
  return new Promise((resolve) => {
    let done = false
    const finish = () => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(finish, 100)
    requestAnimationFrame(() => requestAnimationFrame(finish))
  })
}

async function onToggleModel(model) {
  if (toggleBusy.value) return
  const exists = isModelSelected(model.id)
  // Несинхронизированную модель в отчёт не добавить — пусть стор покажет подсказку,
  // не включая оптимистичный чекбокс, который пришлось бы сразу откатывать.
  if (appState.reportId && !exists && !syncSetOf(model)) {
    toggleModelSelection(model)
    return
  }

  const id = String(model.id)
  const desired = !isModelChecked(model)
  const pending = new Map(pendingChecks.value)
  pending.set(id, desired)
  pendingChecks.value = pending
  toggleBusy.value = true

  await nextTick()
  await nextFrame()

  try {
    await toggleModelSelection(model)
  } finally {
    const rest = new Map(pendingChecks.value)
    rest.delete(id)
    pendingChecks.value = rest
    toggleBusy.value = false
  }
}

function goModels() {
  open.value = false
  navigate('/models')
}

function onDocClick(event) {
  if (open.value && root.value && !root.value.contains(event.target)) open.value = false
}

function onKeydown(event) {
  if (event.key === 'Escape') open.value = false
}

onMounted(() => {
  document.addEventListener('click', onDocClick)
  document.addEventListener('keydown', onKeydown)
})
onBeforeUnmount(() => {
  document.removeEventListener('click', onDocClick)
  document.removeEventListener('keydown', onKeydown)
  if (debounceTimer) clearTimeout(debounceTimer)
})
</script>

<template>
  <div ref="root" class="model-picker">
    <button
      type="button"
      class="model-picker__button"
      :class="{ 'is-open': open }"
      :title="triggerTitle"
      @click.stop="toggleOpen"
    >
      <Icon name="layers" :size="14" class="model-picker__icon" />
      <span class="model-picker__text">
        <span class="model-picker__name ellipsis">{{ triggerName }}</span>
        <span class="model-picker__meta">{{ triggerMeta }}</span>
      </span>
      <span v-if="selectedCount" class="model-picker__count">{{ selectedCount }}</span>
      <Icon :name="open ? 'chevronUp' : 'chevronDown'" :size="11" />
    </button>

    <div v-if="open" class="pbi-popover model-picker__popover" @click.stop>
      <div class="model-picker__header">
        <span class="semibold">Модели для отчёта</span>
        <span class="pbi-badge pbi-badge--accent">{{ fmtModelsCount(selectedCount) }}</span>
      </div>

      <div class="model-picker__search">
        <input
          class="pbi-input pbi-input--search"
          placeholder="Поиск модели (792)"
          :value="search"
          @input="onSearchInput"
        />
      </div>

      <div class="pbi-popover__list" :class="{ 'is-busy': toggleBusy }">
        <div v-if="loading" class="pbi-popover__empty">
          <span class="pbi-spinner pbi-spinner--sm" /> Загрузка…
        </div>
        <div v-else-if="error" class="pbi-popover__empty">
          <Icon name="warning" :size="13" /> {{ error }}
        </div>
        <div v-else-if="!items.length" class="pbi-popover__empty">Модели не найдены</div>
        <button
          v-for="model in items"
          :key="model.id"
          type="button"
          class="pbi-popover__item model-picker__item"
          :class="{ 'is-selected': isModelChecked(model), 'is-pending': pendingChecks.has(String(model.id)) }"
          @click="onToggleModel(model)"
        >
          <span class="model-picker__check" :class="{ 'is-checked': isModelChecked(model) }">
            <Icon v-if="isModelChecked(model)" name="check" :size="10" />
          </span>
          <span class="col grow model-picker__item-text">
            <span class="ellipsis">{{ model.name }}</span>
            <span class="tiny muted">
              {{ fmtInt(model.versionsCount) }} версий ·
              {{ model.latest?.versionIndex ? 'v' + model.latest.versionIndex : '—' }} ·
              {{ fmtDate(model.latest?.date) }} ·
              {{ fmtInt(model.latest?.totalElementsCount) }} эл.
            </span>
          </span>
          <span
            v-if="syncSetOf(model)"
            class="pbi-badge pbi-badge--good"
            :title="`Синхронизирована: набор №${syncSetOf(model).setId}, ${fmtInt(syncSetOf(model).elements)} элементов`"
          >
            набор №{{ syncSetOf(model).setId }}
          </span>
          <span v-else class="pbi-badge pbi-badge--muted">не загружена</span>
        </button>
        <button
          v-if="items.length < total"
          type="button"
          class="pbi-btn pbi-btn--sm model-picker__more"
          :disabled="loadingMore"
          @click="loadMore"
        >
          <span v-if="loadingMore" class="pbi-spinner pbi-spinner--sm" />
          Показать ещё ({{ fmtInt(total - items.length) }})
        </button>
      </div>

      <div class="model-picker__footer">
        <span class="tiny muted model-picker__summary">
          Выбрано {{ fmtInt(selectedCount) }} · загружено {{ fmtInt(syncedCount) }}
        </span>
        <button type="button" class="pbi-btn pbi-btn--sm pbi-btn--ghost" @click="goModels">
          Все модели →
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.model-picker {
  position: relative;
  flex: none;
}

.model-picker__button {
  display: flex;
  align-items: center;
  gap: 6px;
  /* Ширина фиксирована: переключение моделей не должно дёргать тулбар. */
  width: 320px;
  height: 30px;
  padding: 0 9px;
  border: 1px solid var(--pbi-border-strong);
  border-radius: var(--pbi-radius-sm);
  background: var(--pbi-surface);
  color: var(--pbi-fg);
  text-align: left;
}

.model-picker__button:hover {
  background: var(--pbi-bg);
  border-color: #a19f9d;
}

.model-picker__button.is-open {
  border-color: var(--pbi-accent);
  box-shadow: 0 0 0 1px var(--pbi-accent);
}

.model-picker__icon {
  color: var(--pbi-accent-dark);
}

.model-picker__text {
  display: flex;
  flex-direction: column;
  min-width: 0;
  flex: 1;
  line-height: 1.15;
}

.model-picker__name {
  font-size: var(--pbi-fs-small);
  color: var(--pbi-fg);
}

.model-picker__meta {
  font-size: 9.5px;
  color: var(--pbi-fg-2);
}

.model-picker__count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 16px;
  height: 16px;
  padding: 0 4px;
  border-radius: 8px;
  background: var(--pbi-accent);
  color: #fff;
  font-size: 9.5px;
  font-weight: 700;
  flex: none;
}

.model-picker__popover {
  top: calc(100% + 4px);
  right: 0;
  width: 480px;
}

.model-picker__header {
  display: flex;
  flex: none;
  align-items: center;
  gap: 6px;
  padding: 6px;
  border-bottom: 1px solid var(--pbi-border);
  background: var(--pbi-surface-alt);
}

.model-picker__search {
  flex: none;
  padding: 6px;
  border-bottom: 1px solid var(--pbi-border);
}

.model-picker__search .pbi-input {
  width: 100%;
}

.model-picker__item {
  gap: 8px;
  align-items: flex-start;
  transition: background-color 0.12s ease;
}

.pbi-popover__list.is-busy .model-picker__item {
  cursor: progress;
}

.model-picker__item .pbi-badge {
  margin-top: 2px;
}

.model-picker__item-text {
  gap: 1px;
}

.model-picker__check {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 15px;
  height: 15px;
  margin-top: 1px;
  border: 1px solid var(--pbi-border-strong);
  border-radius: 2px;
  background: var(--pbi-surface);
  color: #fff;
  flex: none;
  transition:
    background-color 0.12s ease,
    border-color 0.12s ease,
    transform 0.12s ease;
}

/* Нажатие реагирует сразу (CSS), не дожидаясь ответа сервера и пересчёта отчёта. */
.model-picker__item:active .model-picker__check {
  transform: scale(0.84);
}

.model-picker__check.is-checked {
  background: var(--pbi-accent);
  border-color: var(--pbi-accent);
}

/* Поп-анимация только у переключаемой строки: при открытии поповера уже выбранные
   чекбоксы не «прыгают». */
.model-picker__item.is-pending .model-picker__check {
  animation: model-picker-check-pop 0.18s ease-out;
}

@keyframes model-picker-check-pop {
  0% {
    transform: scale(0.8);
  }
  55% {
    transform: scale(1.12);
  }
  100% {
    transform: scale(1);
  }
}

@media (prefers-reduced-motion: reduce) {
  .model-picker__item,
  .model-picker__check {
    transition: none;
  }
  .model-picker__item.is-pending .model-picker__check {
    animation: none;
  }
  .model-picker__item:active .model-picker__check {
    transform: none;
  }
}

.model-picker__more {
  align-self: center;
  margin: 6px auto 2px;
  display: flex;
}

.model-picker__footer {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 4px 6px;
  border-top: 1px solid var(--pbi-border);
  background: var(--pbi-surface-alt);
}

/* Однострочная сводка: подпись не должна менять высоту поповера при выборе моделей. */
.model-picker__summary {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

@media (max-width: 1500px) {
  .model-picker__button {
    width: 230px;
  }
  .model-picker__popover {
    width: 440px;
  }
}
</style>
