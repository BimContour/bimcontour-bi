<script setup>
import { computed, onMounted } from 'vue'

import { appState, initApp } from '@/stores/app'
import { syncState } from '@/stores/sync'
import AppHeader from '@/components/layout/AppHeader.vue'
import ErrorBanner from '@/components/layout/ErrorBanner.vue'
import SyncProgressPanel from '@/components/layout/SyncProgressPanel.vue'
import ElementsDrawer from '@/components/general/ElementsDrawer.vue'
import ReportsPage from '@/pages/ReportsPage.vue'
import ModelsPage from '@/pages/ModelsPage.vue'
import ModelViewerPage from '@/pages/ModelViewerPage.vue'
import ReportWorkspace from '@/pages/ReportWorkspace.vue'

const currentPage = computed(() => {
  if (appState.page === 'models') return ModelsPage
  if (appState.page === 'model-view') return ModelViewerPage
  if (appState.page === 'report') return ReportWorkspace
  return ReportsPage
})
const showFloatingSync = computed(() => syncState.open && appState.page !== 'models')
const toastClass = computed(() => `app-toast--${appState.toast?.type || 'info'}`)

onMounted(() => {
  initApp()
})
</script>

<template>
  <div class="app-shell">
    <AppHeader />
    <ErrorBanner />
    <main class="app-main">
      <component :is="currentPage" :key="appState.page === 'report' ? 'report-workspace' : appState.route" />
    </main>

    <ElementsDrawer />
    <SyncProgressPanel v-if="showFloatingSync" />

    <Transition name="toast">
      <div v-if="appState.toast" class="app-toast" :class="toastClass" role="status">
        <span class="app-toast__icon">
          {{ appState.toast.type === 'error' ? '!' : appState.toast.type === 'success' ? '✓' : 'i' }}
        </span>
        <span class="app-toast__text">{{ appState.toast.text }}</span>
      </div>
    </Transition>
  </div>
</template>

<style scoped>
.app-toast {
  position: fixed;
  left: 50%;
  bottom: 16px;
  transform: translateX(-50%);
  z-index: 120;
  display: flex;
  align-items: center;
  gap: 8px;
  max-width: min(620px, calc(100vw - 32px));
  padding: 7px 12px;
  border-radius: var(--pbi-radius);
  background: rgba(37, 36, 35, 0.94);
  color: #ffffff;
  font-size: var(--pbi-fs-body);
  box-shadow: var(--pbi-shadow-pop);
}

.app-toast__icon {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.18);
  font-size: 10px;
  font-weight: 700;
  flex: none;
}

.app-toast--success {
  background: rgba(19, 122, 45, 0.96);
}

.app-toast--error {
  background: rgba(163, 42, 55, 0.96);
}

.app-toast--warn {
  background: rgba(122, 101, 0, 0.96);
}

.app-toast__text {
  min-width: 0;
}

.toast-enter-active,
.toast-leave-active {
  transition:
    opacity 0.16s ease,
    transform 0.16s ease;
}

.toast-enter-from,
.toast-leave-to {
  opacity: 0;
  transform: translate(-50%, 8px);
}
</style>
