import { computed, onBeforeUnmount, onDeactivated, shallowRef } from 'vue'
import { focusViewerItems } from '@/stores/app'
import { modelElementKey } from '@/components/semantic/planUtils'

export function useLinkedSelection() {
  const items = shallowRef([])
  const keys = computed(() => items.value.map(modelElementKey))

  function setLinkedSelection(selection, label = '') {
    const unique = new Map()
    for (const item of selection || []) {
      const key = modelElementKey(item)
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
