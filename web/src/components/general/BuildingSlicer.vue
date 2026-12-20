<script setup>
import { computed } from 'vue'

import Icon from '@/components/common/Icon.vue'

/**
 * Чипы-срез «Корпус» (как на «Общем»): выбор корпуса или «Все корпусы».
 * Компонент управляемый: родитель задаёт `active` и обрабатывает `select`.
 */
const props = defineProps({
  buildings: { type: Array, default: () => [] },
  active: { type: String, default: '' },
  /** Показывать ли чип «Все корпусы» (на «Помещениях» корпус всегда выбран планом). */
  showAll: { type: Boolean, default: true },
})

const emit = defineEmits(['select'])

const activeValue = computed(() => String(props.active ?? '').trim())

const items = computed(() => {
  const active = activeValue.value
  const seen = new Set()
  const names = []
  for (const raw of props.buildings || []) {
    const text = String(raw ?? '').trim()
    if (!text || seen.has(text)) continue
    seen.add(text)
    names.push(text)
  }
  // Активный корпус мог пропасть из данных после смены моделей/набора — не теряем его из среза.
  if (active && !seen.has(active)) names.unshift(active)
  return [
    ...(props.showAll ? [{ value: '', label: 'Все корпусы' }] : []),
    ...names.map((name) => ({ value: name, label: name })),
  ]
})

function select(item) {
  emit('select', item?.value ?? '')
}
</script>

<template>
  <div class="building-slicer" role="group" aria-label="Срез по корпусу">
    <span class="building-slicer__label">
      <Icon name="building" :size="13" />
      Корпус
    </span>
    <button
      v-for="item in items"
      :key="item.value || '__all__'"
      type="button"
      class="pbi-chip"
      :class="{ 'is-active': activeValue === item.value, 'pbi-chip--all': !item.value }"
      :data-building="item.value"
      :aria-pressed="activeValue === item.value"
      @click="select(item)"
    >
      <span v-if="!item.value" class="pbi-chip__dot" />
      {{ item.label }}
    </button>
    <span
      v-if="activeValue"
      class="building-slicer__hint"
      :title="`Срез «Корпус»: показаны только элементы корпуса «${activeValue}». Выберите «Все корпусы», чтобы увидеть элементы остальных корпусов.`"
    >
      Остальные корпуса скрыты
    </span>
  </div>
</template>

<style scoped>
.building-slicer {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  row-gap: 4px;
  gap: 6px;
  min-width: 0;
}

.building-slicer__label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-right: 2px;
  font-family: var(--pbi-font-semibold);
  font-size: var(--pbi-fs-small);
  color: var(--pbi-fg-2);
  white-space: nowrap;
}

/* Активный срез скрывает элементы остальных корпусов (в т.ч. в 3D-клике и индексе статей). */
.building-slicer__hint {
  font-size: var(--pbi-fs-label);
  color: var(--pbi-fg-3);
  white-space: nowrap;
}
</style>
