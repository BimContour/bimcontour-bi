<script setup>
import { computed, ref } from 'vue'

import { api } from '@/api'
import {
  appState,
  enterReport,
  navigate,
  recalculateCurrentReport,
  refreshCurrentReport,
  showToast,
} from '@/stores/app'
import { syncState } from '@/stores/sync'
import { fmtCount, fmtDateTime, fmtInt, fmtModelsCount } from '@/utils/format'
import EmptyState from '@/components/common/EmptyState.vue'
import Icon from '@/components/common/Icon.vue'
import GeneralPage from '@/pages/GeneralPage.vue'
import PositionsPage from '@/pages/PositionsPage.vue'
import ReportSettingsPage from '@/pages/ReportSettingsPage.vue'
import MonolithPage from '@/pages/sheets/MonolithPage.vue'
import FacadePage from '@/pages/sheets/FacadePage.vue'
import DoorsPage from '@/pages/sheets/DoorsPage.vue'
import PremisesPage from '@/pages/sheets/PremisesPage.vue'
import ComparisonPage from '@/pages/sheets/ComparisonPage.vue'

const LS_COLLAPSED = 'bimcontour:reportPanelCollapsed'

/**
 * Детальные листы отчёта рендерятся собственными страницами (по id листа).
 * «Общее» и любые другие (пользовательские) листы остаются на GeneralPage.
 */
const DETAIL_PAGE_COMPONENTS = {
  monolith: MonolithPage,
  facade: FacadePage,
  doors: DoorsPage,
  premises: PremisesPage,
  comparison: ComparisonPage,
}

function readCollapsed() {
  try {
    return window.localStorage.getItem(LS_COLLAPSED) === '1'
  } catch {
    return false
  }
}

const collapsed = ref(readCollapsed())
const reportId = computed(() => appState.reportId)
const report = computed(() => appState.report)
const section = computed(() => appState.section || 'general')
const sectionComponent = computed(() => {
  if (section.value === 'positions') return PositionsPage
  if (section.value === 'settings') return ReportSettingsPage
  // Детальные листы (monolith/facade/doors/premises) — свои страницы; «Общее» и прочие — GeneralPage.
  return DETAIL_PAGE_COMPONENTS[appState.sheetId] || GeneralPage
})
const sheets = computed(() => {
  const list = appState.report?.sheets
  if (Array.isArray(list) && list.length) return [...list].sort((a, b) => (a.order || 0) - (b.order || 0))
  const settingsSheets = appState.report?.settings?.sheets
  if (Array.isArray(settingsSheets) && settingsSheets.length) {
    return [...settingsSheets].sort((a, b) => (a.order || 0) - (b.order || 0))
  }
  return [{ id: 'general', name: 'Общее', order: 0, positionsCount: 0 }]
})
const loading = computed(() => appState.reportLoading)
const error = computed(() => appState.reportError)
const recalculating = computed(() => appState.reportRecalculating)
const refreshing = computed(() => appState.reportRefreshing)
/** Идёт цикл «Обновить данные»/синхронизация: ручные кнопки баннера не должны мешать. */
const syncBusy = computed(() => {
  if (appState.dataRefreshing) return true
  if (!syncState.open) return false
  if (syncState.starting || syncState.postProcessing === 'report') return true
  return ['queued', 'running'].includes(syncState.job?.state)
})
const refreshBusy = computed(() => refreshing.value || recalculating.value || syncBusy.value)
const savingVersion = ref(false)
const versionsCount = computed(() => Number(report.value?.versionsCount) || 0)

/**
 * Число статей листа — включённые позиции листа. Выключенная позиция не даёт статьи
 * на странице листа, поэтому счётчик у листа не должен показывать её (иначе в панели
 * «Монолит 1», а на странице листа статей 0). Старый ответ без поля — все позиции листа.
 */
function sheetArticlesCount(sheet) {
  const raw = sheet?.enabledPositionsCount
  return Number(raw === undefined || raw === null ? sheet?.positionsCount : raw) || 0
}

const positionsTotal = computed(() => Number(report.value?.positionsCount) || 0)
const positionsEnabled = computed(() => {
  const raw = report.value?.enabledPositionsCount
  return Number(raw === undefined || raw === null ? positionsTotal.value : raw) || 0
})
const positionsFootLabel = computed(() => {
  const total = positionsTotal.value
  const enabled = positionsEnabled.value
  return enabled < total ? `${fmtInt(total)} поз., ${fmtInt(enabled)} вкл.` : `${fmtInt(total)} поз.`
})
const positionsFootTitle = computed(() => {
  const total = positionsTotal.value
  const enabled = positionsEnabled.value
  if (enabled >= total) return 'Позиции отчёта — все включены'
  return `Позиции отчёта: ${fmtInt(total)}, включено ${fmtInt(enabled)}. `
    + 'Выключенные позиции не дают статей на листах.'
})

const hasNewerVersions = computed(() => Boolean(report.value?.hasNewerVersions))
const needsAttention = computed(() => Boolean(report.value?.needsRecalc) || hasNewerVersions.value)
const newerModelsLabel = computed(() =>
  (report.value?.newerSets || [])
    .map((set) => set.modelName || set.modelId)
    .filter(Boolean)
    .join(', '),
)

const attentionText = computed(() => {
  if (hasNewerVersions.value) {
    const models = newerModelsLabel.value ? `: ${newerModelsLabel.value}` : ''
    return `Доступны новые версии моделей${models}. Снимок отчёта не изменится, пока вы его не обновите.`
  }
  return 'Отчёт требует пересчёта совпадений.'
})

function toggleCollapsed() {
  collapsed.value = !collapsed.value
  try {
    window.localStorage.setItem(LS_COLLAPSED, collapsed.value ? '1' : '0')
  } catch {
    /* localStorage может быть недоступен */
  }
}

function go(nextSection) {
  if (!reportId.value || nextSection === section.value) return
  navigate(`/reports/${reportId.value}/${nextSection}`)
}

function isSheetActive(sheet) {
  if (sheet.id === 'general') return section.value === 'general'
  return section.value === 'sheet' && appState.sheetId === sheet.id
}

function goSheet(sheet) {
  if (!reportId.value) return
  if (sheet.id === 'general') {
    if (section.value === 'general') return
    navigate(`/reports/${reportId.value}/general`)
    return
  }
  if (isSheetActive(sheet)) return
  navigate(`/reports/${reportId.value}/sheet/${sheet.id}`)
}

function retry() {
  if (reportId.value) enterReport(reportId.value)
}

/** Ручной снимок текущего состояния отчёта (автоматические — в истории версий). */
async function saveVersion() {
  if (!reportId.value || savingVersion.value) return
  savingVersion.value = true
  try {
    const result = await api.reportVersionCreate(reportId.value, null)
    if (result.created) {
      if (report.value) {
        report.value.versionsCount = versionsCount.value + 1
        report.value.latestVersion = {
          versionIndex: result.version.versionIndex,
          createdAt: result.version.createdAt,
          reason: result.version.reason,
          label: result.version.label,
        }
      }
      showToast(`Версия v${result.version.versionIndex} сохранена`, 'success')
    } else {
      showToast('Изменений с последней версии нет — новая версия не создана', 'info', 4000)
    }
  } catch (error) {
    showToast(`Не удалось сохранить версию: ${error.message}`, 'error', 6000)
  } finally {
    savingVersion.value = false
  }
}
</script>

<template>
  <div class="report-workspace">
    <aside class="report-nav" :class="{ 'is-collapsed': collapsed }" aria-label="Разделы отчёта">
      <div class="report-nav__top">
        <button
          type="button"
          class="report-nav__collapse"
          :title="collapsed ? 'Развернуть панель' : 'Свернуть панель'"
          :aria-expanded="!collapsed"
          @click="toggleCollapsed"
        >
          <Icon :name="collapsed ? 'chevronRight' : 'chevronLeft'" :size="12" />
        </button>
        <span v-if="!collapsed" class="report-nav__caption">Отчёт</span>
      </div>

      <nav class="report-nav__items" aria-label="Страницы отчёта">
        <button
          v-for="sheet in sheets"
          :key="sheet.id"
          type="button"
          class="report-nav__item"
          :class="{ 'is-active': isSheetActive(sheet) }"
          :title="collapsed ? sheet.name : undefined"
          :aria-current="isSheetActive(sheet) ? 'page' : undefined"
          @click="goSheet(sheet)"
        >
          <Icon :name="sheet.id === 'general' ? 'table' : 'layers'" :size="14" class="report-nav__icon" />
          <span v-if="!collapsed" class="report-nav__label">{{ sheet.name }}</span>
          <span v-if="!collapsed && sheetArticlesCount(sheet)" class="report-nav__count num">{{ fmtInt(sheetArticlesCount(sheet)) }}</span>
        </button>

        <div class="report-nav__divider" role="separator" aria-orientation="horizontal" />

        <button
          type="button"
          class="report-nav__item"
          :class="{ 'is-active': section === 'positions' }"
          :title="collapsed ? 'Позиции' : undefined"
          :aria-current="section === 'positions' ? 'page' : undefined"
          @click="go('positions')"
        >
          <Icon name="list" :size="14" class="report-nav__icon" />
          <span v-if="!collapsed" class="report-nav__label">Позиции</span>
        </button>

        <button
          type="button"
          class="report-nav__item"
          :class="{ 'is-active': section === 'settings' }"
          :title="collapsed ? 'Настройки' : undefined"
          :aria-current="section === 'settings' ? 'page' : undefined"
          @click="go('settings')"
        >
          <Icon name="sliders" :size="14" class="report-nav__icon" />
          <span v-if="!collapsed" class="report-nav__label">Настройки</span>
        </button>
      </nav>

      <span class="report-nav__spacer" />

      <div v-if="!collapsed && report" class="report-nav__foot">
        <span class="report-nav__foot-line" :title="positionsFootTitle">{{ positionsFootLabel }}</span>
        <span class="report-nav__foot-line">{{ fmtModelsCount(report.modelsCount) }}</span>
        <span class="report-nav__foot-line">
          {{ fmtCount(versionsCount, 'версия', 'версии', 'версий') }} отчёта
        </span>
        <span class="report-nav__foot-line" :title="'Снимок данных: ' + fmtDateTime(report.recalculatedAt)">
          снимок {{ fmtDateTime(report.recalculatedAt) }}
        </span>
        <button
          type="button"
          class="report-nav__save-version"
          :disabled="savingVersion"
          title="Сохранить текущее состояние отчёта как версию"
          @click="saveVersion"
        >
          <span v-if="savingVersion" class="pbi-spinner pbi-spinner--sm" />
          <Icon v-else name="layers" :size="10" />
          Сохранить версию
        </button>
      </div>
    </aside>

    <div class="report-workspace__content">
      <div v-if="needsAttention && report" class="report-attention">
        <Icon name="warning" :size="13" class="report-attention__icon" />
        <span class="report-attention__text">{{ attentionText }}</span>
        <span class="pbi-card__spacer" />
        <button
          v-if="hasNewerVersions"
          type="button"
          class="pbi-btn pbi-btn--primary pbi-btn--xs"
          :disabled="refreshBusy"
          @click="refreshCurrentReport"
        >
          <span v-if="refreshing" class="pbi-spinner pbi-spinner--sm pbi-spinner--light" />
          <Icon v-else name="refresh" :size="11" />
          {{ refreshing ? 'Обновление…' : 'Обновить отчёт' }}
        </button>
        <button
          v-else
          type="button"
          class="pbi-btn pbi-btn--sm"
          :disabled="refreshBusy"
          @click="recalculateCurrentReport"
        >
          <span v-if="recalculating" class="pbi-spinner pbi-spinner--sm" />
          <Icon v-else name="refresh" :size="11" />
          {{ recalculating ? 'Пересчёт…' : 'Пересчитать' }}
        </button>
      </div>

      <div v-if="loading && !report" class="report-workspace__state">
        <span class="pbi-spinner" />
        <span>Загрузка отчёта…</span>
      </div>

      <div v-else-if="error && !report" class="report-workspace__state">
        <EmptyState
          icon="warning"
          title="Не удалось открыть отчёт"
          :text="error"
          action-label="Повторить"
          @action="retry"
        />
      </div>

      <template v-else-if="report">
        <div v-if="recalculating" class="report-recalc" role="status">
          <span class="pbi-spinner pbi-spinner--sm" />
          Пересчёт совпадений по снимку отчёта…
        </div>
        <KeepAlive :max="2">
          <component :is="sectionComponent" :key="`${reportId}:${section}:${appState.sheetId}`" />
        </KeepAlive>
      </template>
    </div>
  </div>
</template>

<style scoped>
.report-workspace {
  display: flex;
  align-items: stretch;
  gap: var(--pbi-gap);
  flex: 1;
  min-height: 0;
}

.report-nav {
  display: flex;
  flex-direction: column;
  flex: none;
  width: 196px;
  min-height: 0;
  padding: 4px;
  border: 1px solid var(--pbi-border);
  border-radius: var(--pbi-radius);
  background: var(--pbi-surface);
  box-shadow: var(--pbi-shadow-card);
  transition: width 0.16s ease;
}

.report-nav.is-collapsed {
  width: 40px;
}

.report-nav__top {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
  min-height: 24px;
  padding: 0 2px 4px;
}

.report-nav__collapse {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border: none;
  border-radius: 2px;
  background: transparent;
  color: var(--pbi-fg-2);
}

.report-nav__collapse:hover {
  background: var(--pbi-bg);
  color: var(--pbi-fg);
}

.report-nav__caption {
  font-family: var(--pbi-font-semibold);
  font-size: var(--pbi-fs-small);
  font-weight: 600;
  color: var(--pbi-fg-2);
  letter-spacing: 0.2px;
}

.report-nav__items {
  display: flex;
  flex-direction: column;
  gap: 2px;
  flex: none;
}

.report-nav__item {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 34px;
  padding: 0 8px;
  border: none;
  border-radius: 2px;
  background: transparent;
  color: var(--pbi-fg-2);
  font-size: var(--pbi-fs-body);
  text-align: left;
  white-space: nowrap;
}

.report-nav__item:hover {
  color: var(--pbi-fg);
  background: var(--pbi-bg);
}

.report-nav__item.is-active {
  color: var(--pbi-fg);
  background: var(--pbi-accent-soft);
  font-family: var(--pbi-font-semibold);
  font-weight: 600;
  box-shadow: inset 3px 0 0 var(--pbi-accent);
}

.report-nav__icon {
  flex: none;
  color: var(--pbi-accent-dark);
}

.report-nav__label {
  overflow: hidden;
  text-overflow: ellipsis;
}

.report-nav__count {
  margin-left: auto;
  color: var(--pbi-fg-3);
  font-size: var(--pbi-fs-label);
}

.report-nav__divider {
  flex: none;
  height: 1px;
  margin: 5px 8px;
  background: var(--pbi-border);
}

.report-nav.is-collapsed .report-nav__divider {
  margin: 5px 2px;
}

.report-nav__spacer {
  flex: 1;
  min-height: 8px;
}

.report-nav__foot {
  display: flex;
  flex-direction: column;
  gap: 2px;
  flex: none;
  padding: 8px 8px 2px;
  border-top: 1px solid var(--pbi-border);
  color: var(--pbi-fg-2);
  font-size: var(--pbi-fs-label);
  line-height: 1.3;
}

.report-nav__foot-line {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.report-nav__save-version {
  display: inline-flex;
  align-items: center;
  align-self: flex-start;
  gap: 5px;
  height: 24px;
  margin-top: 5px;
  padding: 0 7px;
  border: 1px solid var(--pbi-border);
  border-radius: var(--pbi-radius-sm);
  background: var(--pbi-surface-alt);
  color: var(--pbi-fg-2);
  font-size: var(--pbi-fs-label);
  white-space: nowrap;
}

.report-nav__save-version:hover:not(:disabled) {
  border-color: var(--pbi-accent);
  color: var(--pbi-accent-dark);
  background: var(--pbi-accent-soft);
}

.report-workspace__content {
  display: flex;
  flex-direction: column;
  gap: var(--pbi-gap);
  flex: 1;
  min-width: 0;
  min-height: 0;
}

.report-attention {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
  min-height: 30px;
  padding: 3px 8px;
  border: 1px solid rgba(217, 179, 0, 0.45);
  border-radius: var(--pbi-radius-sm);
  background: rgba(217, 179, 0, 0.1);
  color: #7a6500;
  font-size: var(--pbi-fs-small);
}

.report-attention__icon {
  flex: none;
}

.report-attention__text {
  min-width: 0;
}

.report-workspace__state {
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

.report-recalc {
  /* Статус пересчёта — поверх контента: вставка строки в поток сдвигала всю страницу
     и вьюер при переключении моделей. */
  position: fixed;
  right: 16px;
  bottom: 16px;
  z-index: 110;
  display: flex;
  align-items: center;
  gap: 8px;
  max-width: calc(100vw - 32px);
  padding: 6px 10px;
  border: 1px solid var(--pbi-border);
  border-radius: var(--pbi-radius-sm);
  background: rgba(255, 255, 255, 0.98);
  color: var(--pbi-fg-2);
  font-size: var(--pbi-fs-small);
  box-shadow: var(--pbi-shadow-pop);
  pointer-events: none;
}

@media (max-width: 1100px) {
  .report-nav {
    width: 44px;
  }
  .report-nav__caption,
  .report-nav__label,
  .report-nav__foot {
    display: none;
  }
  .report-nav__item {
    justify-content: center;
    padding: 0;
  }
}
</style>
