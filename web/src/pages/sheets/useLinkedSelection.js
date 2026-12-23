import { computed, onBeforeUnmount, onDeactivated, shallowRef } from 'vue'
import { focusViewerItems } from '@/stores/app'
import { planItemKey } from '@/components/semantic/planUtils'

export function useLinkedSelection() {
  const items = shallowRef([])
  const keys = computed(() => items.value.map(planItemKey))

  function setLinkedSelection(selection, label = '') {
    const unique = new Map()
    for (const item of selection || []) {
      const key = planItemKey(item)
      if (key) unique.set(key, item)
    }
    items.value = [...unique.values()]
    focusViewerItems(items.value, items.value.length ? { label } : {})
  }

  function clearLinkedSelection() {
    if (items.value.length) setLinkedSelection([])
  }

  onDeactivated(clearLinkedSelection)
  onBeforeUnmount(clearLinkedSelection)

  return { keys, setLinkedSelection, clearLinkedSelection }
}
