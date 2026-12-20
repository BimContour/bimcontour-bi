<script setup>
/**
 * «Конструктор позиций отчёта».
 *
 * Позиция = лист матрицы отчёта. У каждой — условия отбора элементов по полям Tangl
 * и формула количества (КЛ_Объем). Элемент попадает во все подошедшие позиции.
 * Сохранение пересчитывает report_matches отчёта по снимку его наборов.
 */
import { computed, onActivated, onBeforeUnmount, onMounted, watch } from 'vue'

import { apiState } from '@/api/state'
import { appState, showToast } from '@/stores/app'
import {
  cancelChanges,
  ensurePositionsLoaded,
  positionsDerived,
  positionsState,
  reloadPositions,
  resetPositionsFromSeed,
  savePositions,
} from '@/stores/positions'
import { fmtDateTime, fmtInt } from '@/utils/format'
import EmptyState from '@/components/common/EmptyState.vue'
import Icon from '@/components/common/Icon.vue'
import SplitPane from '@/components/common/SplitPane.vue'
import PositionList from '@/pages/positions/PositionList.vue'
import PositionEditor from '@/pages/positions/PositionEditor.vue'
import PositionsCatalog from '@/pages/positions/PositionsCatalog.vue'

const dirtyCount = positionsDerived.dirtyCount
const isDirty = positionsDerived.isDirty

const demo = computed(() => apiState.mode === 'mock')
const hasData = computed(() => positionsState.positions.length > 0)

const updatedLabel = computed(() =>
  positionsState.updatedAt ? `сохранено ${fmtDateTime(positionsState.updatedAt)}` : '',
)

/* ------------------------------------------------------------------ */
/* действия                                                            */
/* ------------------------------------------------------------------ */

async function onSave() {
  await savePositions()
}

function onCancel() {
  if (!isDirty.value) return
  cancelChanges()
}

async function onReset() {
  const ok = window.confirm(
    'Сбросить справочник позиций текущего отчёта из сида (server/seed/positions.seed.json и positions-tep.seed.json)?\n\n' +
      'Все изменения условий и формул этого отчёта будут потеряны, совпадения пересчитаются. Действие нельзя отменить.',
  )
  if (!ok) return
  await resetPositionsFromSeed()
}

/* ------------------------------------------------------------------ */
/* несохранённые изменения                                             */
/* ------------------------------------------------------------------ */

function onBeforeUnload(event) {
  if (!isDirty.value) return undefined
  event.preventDefault()
  event.returnValue = ''
  return ''
}

function onKeydown(event) {
  if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 's') return
  if (appState.page !== 'report' || appState.section !== 'positions') return
  event.preventDefault()
  if (isDirty.value) onSave()
}

/** Навигационный guard: не терять несохранённые позиции при уходе из раздела. */
function beforeLeave(info) {
  if (appState.page !== 'report' || appState.section !== 'positions') return true
  if (info?.page === 'report' && String(info.reportId) === String(appState.reportId) && info.section === 'positions') {
    return true
  }
  if (!isDirty.value) return true
  const ok = window.confirm(
    'В конструкторе позиций есть несохранённые изменения.\n\nУйти без сохранения?',
  )
  if (ok) cancelChanges({ silent: true })
  return ok
}

watch(
  () => (appState.reportSets || []).map((set) => set.set_id).join(','),
  (next, previous) => {
    if (!previous || next === previous) return
    if (appState.section !== 'positions') return
    if (isDirty.value) {
      showToast('Снимок данных отчёта изменился. Сохраните или отмените правки, затем обновите позиции.', 'warn', 7000)
      return
    }
    reloadPositions()
  },
)

onMounted(async () => {
  appState.beforeLeave = beforeLeave
  window.addEventListener('beforeunload', onBeforeUnload)
  window.addEventListener('keydown', onKeydown)
  await ensurePositionsLoaded(appState.reportId)
})

onActivated(async () => {
  await ensurePositionsLoaded(appState.reportId)
})

onBeforeUnmount(() => {
  if (appState.beforeLeave === beforeLeave) appState.beforeLeave = null
  window.removeEventListener('beforeunload', onBeforeUnload)
  window.removeEventListener('keydown', onKeydown)
})
</script>

<template>
  <div class="positions-page">
    <div class="page-titlebar">
      <h1 class="page-titlebar__title">Конструктор позиций отчёта</h1>
      <div class="page-titlebar__meta">
        <span v-if="updatedLabel" class="page-titlebar__updated tiny">{{ updatedLabel }}</span>
        <span v-if="demo" class="pbi-badge pbi-badge--warn">Backend недоступен</span>
        <span v-if="isDirty" class="page-titlebar__dirty" :title="`Изменено позиций: ${dirtyCount} — нажмите «Сохранить»`">
          <span class="page-titlebar__dot" /> изменено {{ fmtInt(dirtyCount) }}
        </span>
        <span v-else class="page-titlebar__clean">изменений нет</span>

        <div class="page-titlebar__actions">
          <button
            type="button"
            class="pbi-btn pbi-btn--sm page-titlebar__btn"
            :disabled="positionsState.resetting || positionsState.loading"
            title="Сбросить позиции из сида (необратимо)"
            @click="onReset"
          >
            <span v-if="positionsState.resetting" class="pbi-spinner pbi-spinner--sm pbi-spinner--light" />
            <Icon v-else name="refresh" :size="11" />
            Сбросить из сида
          </button>
          <button
            type="button"
            class="pbi-btn pbi-btn--sm page-titlebar__btn"
            :disabled="!isDirty || positionsState.saving"
            title="Отменить несохранённые изменения"
            @click="onCancel"
          >
            <Icon name="close" :size="11" />
            Отменить
          </button>
          <button
            type="button"
            class="pbi-btn pbi-btn--sm page-titlebar__btn page-titlebar__btn--primary"
            :disabled="!isDirty || positionsState.saving"
            :title="isDirty ? 'Сохранить справочник и пересчитать совпадения (PUT /api/reports/:id/positions)' : 'Нет несохранённых изменений'"
            @click="onSave"
          >
            <span v-if="positionsState.saving" class="pbi-spinner pbi-spinner--sm" />
            <Icon v-else name="check" :size="11" />
            {{ positionsState.saving ? 'Сохранение…' : 'Сохранить' }}
          </button>
        </div>
      </div>
    </div>

    <div v-if="positionsState.loading && !hasData" class="positions-state">
      <span class="pbi-spinner" />
      <span>Загрузка позиций, каталога полей и статистики версии…</span>
    </div>

    <div v-else-if="positionsState.error && !hasData" class="positions-state">
      <EmptyState
        icon="warning"
        title="Не удалось загрузить конструктор позиций"
        :text="positionsState.error"
        action-label="Повторить"
        @action="ensurePositionsLoaded"
      />
    </div>

    <template v-else>
      <!-- три панели: список | редактор | каталог; между ними перетаскиваемые линии.
           Правая линия меняет только редактор и каталог: список держит ширину в px
           (keep-first-width), иначе он масштабировался бы вместе с редактором. -->
      <SplitPane
        class="positions-panels"
        storage-key="bimcontour:positions:split-details"
        :default-ratio="0.62"
        :min-first="580"
        :min-second="260"
        :min-container="820"
        stack-query="(max-width: 1100px), (max-height: 640px)"
        label="Ширина списка с редактором и каталога полей"
      >
        <template #first>
          <SplitPane
            class="positions-panels__inner"
            storage-key="bimcontour:positions:split-list-editor"
            :default-ratio="0.34"
            :min-first="240"
            :min-second="320"
            keep-first-width
            stack-query="(max-width: 1100px), (max-height: 640px)"
            label="Ширина списка позиций и редактора"
          >
            <template #first>
              <PositionList />
            </template>
            <template #second>
              <PositionEditor />
            </template>
          </SplitPane>
        </template>

        <template #second>
          <PositionsCatalog />
        </template>
      </SplitPane>
    </template>

    <!-- общий список полей для ввода в условиях -->
    <datalist id="position-field-list">
      <option v-for="field in positionsState.columns" :key="field.key" :value="field.key">
        {{ field.label }}
      </option>
    </datalist>
  </div>
</template>

<style scoped>
.positions-page {
  display: flex;
  flex-direction: column;
  gap: var(--pbi-gap);
  flex: 1;
  min-height: 0;
}

/* --- заголовок страницы --- */
.page-titlebar {
  display: flex;
  align-items: center;
  gap: 12px;
  flex: none;
  height: var(--pbi-page-title-h);
  padding: 0 12px;
  border-radius: var(--pbi-radius);
  background: linear-gradient(90deg, #12239e 0%, #1a3bb5 60%, #118dff 140%);
  color: #ffffff;
  box-shadow: 0 1px 2px rgba(18, 35, 158, 0.25);
}

.page-titlebar__title {
  font-family: var(--pbi-font-display);
  font-size: var(--pbi-fs-page-title);
  font-weight: 700;
  letter-spacing: 0.1px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.page-titlebar__meta {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-left: auto;
  font-size: var(--pbi-fs-small);
  color: rgba(255, 255, 255, 0.82);
  min-width: 0;
}

.page-titlebar__updated {
  flex: none;
}

/* статус несохранённых правок — в заголовке, на синей плашке */
.page-titlebar__dirty {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex: none;
  padding: 2px 9px;
  border: 1px solid rgba(255, 196, 0, 0.65);
  border-radius: 10px;
  background: rgba(255, 196, 0, 0.2);
  color: #ffe9a6;
  font-size: var(--pbi-fs-small);
  font-family: var(--pbi-font-semibold);
  white-space: nowrap;
}

.page-titlebar__dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #ffc400;
}

.page-titlebar__clean {
  flex: none;
  color: rgba(255, 255, 255, 0.66);
  white-space: nowrap;
}

.page-titlebar__actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
}

.page-titlebar__btn {
  height: 24px;
  color: #ffffff;
  border-color: rgba(255, 255, 255, 0.45);
  background: rgba(255, 255, 255, 0.12);
  font-size: var(--pbi-fs-small);
}

.page-titlebar__btn:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.22);
  border-color: rgba(255, 255, 255, 0.7);
}

.page-titlebar__btn--primary {
  color: #12239e;
  border-color: #ffffff;
  background: #ffffff;
  font-family: var(--pbi-font-semibold);
}

.page-titlebar__btn--primary:hover:not(:disabled) {
  color: #12239e;
  border-color: #eef5ff;
  background: #eef5ff;
}

/* --- состояния --- */
.positions-state {
  flex: 1;
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  color: var(--pbi-fg-2);
  background: var(--pbi-surface);
  border: 1px solid var(--pbi-border);
  border-radius: var(--pbi-radius);
}

/* --- три панели с перетаскиваемыми разделителями --- */
.positions-panels {
  flex: 1;
  min-height: 0;
}

/* Разделитель рисует сам SplitPane; панели — карточки, поэтому даём им
   заполнить высоту слота (иначе список/редактор растягивали страницу). */
.positions-panels :deep(.split-pane__pane > .pbi-card) {
  flex: 1 1 auto;
}

@media (max-width: 1100px), (max-height: 640px) {
  .positions-page {
    min-height: 1300px;
  }

  .positions-panels {
    flex: none;
  }

  /* В стопке высоту задаём карточкам, а не слотам: слот с каталогом растягивался
     до высоты всего дерева полей (13 000 px) и выталкивал страницу. */
  .positions-panels :deep(.split-pane__pane > .pbi-card) {
    flex: 0 0 380px;
    height: 380px;
    max-height: 380px;
  }

}
</style>
