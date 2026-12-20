import { reactive } from 'vue'

/**
 * Состояние соединения с backend (порт 8790).
 * mode:
 *   connecting — идёт первая проверка /api/health
 *   live       — API отвечает, данные настоящие
 *   mock       — API недоступен, показываем демонстрационные данные и баннер
 */
export const apiState = reactive({
  mode: 'connecting',
  lastError: null,
  lastCheckAt: null,
  backendDown: false,
})

export function markLive() {
  apiState.mode = 'live'
  apiState.backendDown = false
  apiState.lastError = null
  apiState.lastCheckAt = Date.now()
}

export function markDown(error) {
  const message =
    error?.message || 'Нет связи с API (сервер на порту 8790 не отвечает)'
  apiState.mode = 'mock'
  apiState.backendDown = true
  apiState.lastError = message
  apiState.lastCheckAt = Date.now()
}
