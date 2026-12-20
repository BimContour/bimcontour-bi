<script setup>
import { computed } from 'vue'

import { apiState } from '@/api/state'
import { appState, loadModels, navigate, refreshData } from '@/stores/app'
import { syncSelectedModels, syncState } from '@/stores/sync'
import Icon from '@/components/common/Icon.vue'
import SourceSwitch from './SourceSwitch.vue'
import TokenChip from './TokenChip.vue'

const inReports = computed(() => appState.page === 'reports' || appState.page === 'report')
const inModels = computed(() => appState.page === 'models' || appState.page === 'model-view')
const reportName = computed(() =>
  appState.report?.name || (appState.reportId ? `Отчёт #${appState.reportId}` : ''),
)
const reportCurrent = computed(() => appState.page === 'report')

const demo = computed(() => apiState.mode === 'mock')
const activeSource = computed(() => appState.status?.activeSource || 'tangl')
const isBimContour = computed(() => activeSource.value === 'bimcontour')
const brandSub = computed(() => (
  activeSource.value === 'bimcontour'
    ? 'BIM-данные BimContour · выгрузка из Revit'
    : activeSource.value === 'dwh' ? 'BIM-данные DWH' : 'BIM-данные Tangl Cloud'
))
const nativeHint = computed(() => {
  const info = appState.status?.sources?.bimcontour || {}
  return `BimContour: ${info.models ?? 0} моделей, ${info.versions ?? 0} версий, ${info.elements ?? 0} элементов. Выгрузка — плагином BimContour BI в Revit.`
})
/**
 * Идёт любая работа с данными: синхронизация (в т.ч. запущенная с листа/вьюера),
 * автоматическое обновление снимка отчёта после неё или ручное «Обновить отчёт».
 * Пока busy — кнопка «Обновить данные» заблокирована, чтобы не запустить второй цикл.
 */
const syncing = computed(() => {
  if (appState.reportRefreshing) return true
  if (!syncState.open) return false
  if (syncState.starting || syncState.postProcessing === 'report') return true
  return ['queued', 'running'].includes(syncState.job?.state)
})
/** Общий цикл «Обновить данные» из шапки (каталог → синхронизация → снимок). */
const refreshing = computed(() => appState.dataRefreshing)
const selectedCount = computed(() => appState.selectedModels.length)
const refreshDisabled = computed(() => refreshing.value || syncState.starting || syncing.value)
const refreshLabel = computed(() => {
  if (refreshing.value) return 'Обновление…'
  return selectedCount.value > 1 ? `Обновить данные (${selectedCount.value})` : 'Обновить данные'
})
const refreshTitle = computed(() => {
  if (appState.reportRefreshing) return 'Обновляю данные отчёта до свежих версий'
  if (syncing.value) return 'Синхронизация выбранных моделей уже идёт'
  if (refreshing.value) {
    return appState.reportId
      ? 'Синхронизирую модели отчёта и обновляю его данные'
      : 'Перечитываю данные и запускаю синхронизацию'
  }
  if (selectedCount.value) {
    return appState.reportId
      ? `Синхронизировать модели отчёта (${selectedCount.value}) и обновить отчёт до свежих версий`
      : `Синхронизировать выбранные модели (${selectedCount.value}) и перечитать данные всех экранов`
  }
  return 'Перечитать данные: каталог моделей, наборы, список отчётов и открытый отчёт'
})

async function onRefreshData() {
  if (refreshDisabled.value) return
  appState.dataRefreshing = true
  try {
    // Одна кнопка на всё. Сначала каталог: синхронизация без versionId берёт
    // последнюю версию из model_versions, поэтому каталог должен быть свежим.
    await loadModels({ refresh: true })
    if (appState.reportId) {
      // Открыт отчёт: синхронизируем его модели и автоматически переводим снимок
      // на свежие наборы — без ручного «Обновить отчёт» и без страницы «Модели».
      // syncSelectedModels() в контексте отчёта дожидается задачи, обновляет снимок
      // и перечитывает данные; jobId === null — синхронизация не запускалась
      // (нет моделей / только демо-наборы), тогда просто перечитываем данные.
      const jobId = selectedCount.value ? await syncSelectedModels() : null
      if (!jobId) await refreshData()
    } else {
      const reload = refreshData()
      if (selectedCount.value) await syncSelectedModels()
      await reload
    }
  } finally {
    appState.dataRefreshing = false
  }
}

/* --- навигация: реестр отчётов и открытый отчёт --- */
function goReports() {
  navigate('/reports')
}

function goCurrentReport() {
  if (!appState.reportId) return
  navigate(`/reports/${appState.reportId}/general`)
}

function goModels() {
  navigate('/models')
}
</script>

<template>
  <header class="app-header">
    <button type="button" class="app-header__brand" title="BimContour BI — на главную" @click="navigate('/general')">
      <span class="app-logo" aria-hidden="true">BI</span>
      <span class="app-brand">
        <span class="app-brand__name">BimContour BI</span>
        <span class="app-brand__sub">{{ brandSub }}</span>
      </span>
      <span v-if="demo" class="pbi-badge pbi-badge--warn app-header__demo">Демо</span>
    </button>

    <nav class="app-nav" aria-label="Разделы">
      <button
        type="button"
        class="app-nav__tab"
        :class="{ 'is-active': inReports }"
        :aria-current="inReports ? 'page' : undefined"
        title="Таблица отчётов"
        @click="goReports"
      >
        Отчеты
      </button>

      <button
        type="button"
        class="app-nav__tab"
        :class="{ 'is-active': inModels }"
        :aria-current="inModels ? 'page' : undefined"
        @click="goModels"
      >
        Модели
      </button>

      <template v-if="reportCurrent && reportName">
        <span class="app-nav__divider" aria-hidden="true" />
        <button
          type="button"
          class="app-nav__crumb app-nav__crumb--report is-current"
          aria-current="page"
          :title="reportName"
          @click="goCurrentReport"
        >
          {{ reportName }}
        </button>
      </template>
    </nav>

    <div class="app-header__spacer" />

    <div class="app-header__controls">
      <SourceSwitch />
      <span class="pbi-sep app-header__sep" />
      <TokenChip v-if="!isBimContour" />
      <span v-else class="app-header__native" :title="nativeHint">
        <span class="pbi-dot pbi-dot--good" />
        <Icon name="database" :size="13" />
        <span>Локальное хранилище</span>
      </span>
      <button
        type="button"
        class="pbi-btn pbi-btn--primary app-header__refresh"
        :disabled="refreshDisabled"
        :title="refreshTitle"
        @click="onRefreshData"
      >
        <span v-if="refreshing || syncing" class="pbi-spinner pbi-spinner--sm pbi-spinner--light" />
        <Icon v-else name="refresh" :size="14" />
        <span class="app-header__refresh-label">{{ refreshLabel }}</span>
      </button>
    </div>
  </header>
</template>

<style scoped>
.app-header {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: none;
  height: var(--pbi-header-h);
  padding: 0 12px;
  background: var(--pbi-surface);
  border-bottom: 1px solid var(--pbi-border);
  position: relative;
  z-index: 40;
}

.app-header__brand {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0;
  border: none;
  background: transparent;
  flex: none;
}

.app-logo {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border-radius: 6px;
  background: linear-gradient(135deg, #12239e 0%, #118dff 100%);
  color: #ffffff;
  font-family: var(--pbi-font-display);
  font-size: 12px;
  font-weight: 700;
  line-height: 1;
  letter-spacing: 0.2px;
  padding-bottom: 1px;
}

.app-brand {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  line-height: 1.12;
}

.app-brand__name {
  font-family: var(--pbi-font-semibold);
  font-size: 14px;
  font-weight: 600;
  color: var(--pbi-fg);
}

.app-brand__sub {
  font-size: 9px;
  color: var(--pbi-fg-2);
  letter-spacing: 0.2px;
}

.app-header__demo {
  margin-left: 2px;
}

.app-header__native {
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

.app-header__native .pbi-dot {
  width: 6px;
  height: 6px;
  box-shadow: none;
}

.app-nav {
  display: flex;
  align-items: stretch;
  height: 100%;
  margin-left: 8px;
  gap: 2px;
}

.app-nav__tab {
  position: relative;
  padding: 0 12px;
  border: none;
  background: transparent;
  color: var(--pbi-fg-2);
  font-size: var(--pbi-fs-body);
  white-space: nowrap;
}

.app-nav__tab:hover {
  color: var(--pbi-fg);
  background: var(--pbi-bg);
}

.app-nav__tab.is-active {
  color: var(--pbi-fg);
  font-family: var(--pbi-font-semibold);
  font-weight: 600;
}

.app-nav__tab.is-active::after {
  content: '';
  position: absolute;
  left: 8px;
  right: 8px;
  bottom: 0;
  height: 2px;
  background: var(--pbi-accent);
  border-radius: 1px 1px 0 0;
}

.app-nav__divider {
  width: 1px;
  height: 18px;
  margin: 0 6px;
  align-self: center;
  background: var(--pbi-border-strong);
  flex: none;
}

.app-nav__crumb {
  position: relative;
  height: 100%;
  padding: 0 10px;
  border: none;
  background: transparent;
  color: var(--pbi-fg-2);
  font-size: var(--pbi-fs-body);
  white-space: nowrap;
  max-width: 220px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.app-nav__crumb:hover {
  color: var(--pbi-fg);
  background: var(--pbi-bg);
}

.app-nav__crumb.is-current {
  color: var(--pbi-fg);
  font-family: var(--pbi-font-semibold);
  font-weight: 600;
}

.app-nav__crumb.is-current::after {
  content: '';
  position: absolute;
  left: 8px;
  right: 8px;
  bottom: 0;
  height: 2px;
  background: var(--pbi-accent);
}

.app-nav__crumb--report {
  max-width: 280px;
}

.app-header__spacer {
  flex: 1;
  min-width: 0;
}

.app-header__controls {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
}

.app-header__sep {
  height: 18px;
}

.app-header__refresh {
  height: 30px;
  /* Счётчик выбранных моделей меняет текст кнопки — резервируем ширину,
     чтобы переключение моделей не дёргало контролы шапки. */
  min-width: 180px;
  justify-content: center;
}

@media (max-width: 1480px) {
  .app-brand__sub {
    display: none;
  }
  .app-header__refresh-label {
    display: none;
  }
  .app-header__refresh {
    width: 30px;
    min-width: 30px;
    padding: 0;
  }
}

@media (max-width: 1180px) {
  .app-nav__tab {
    padding: 0 8px;
  }
  .app-nav__crumb {
    padding: 0 7px;
    max-width: 150px;
  }
  .app-header__demo {
    display: none;
  }
}
</style>
