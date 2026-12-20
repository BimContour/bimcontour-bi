<script setup>
import Icon from './Icon.vue'

defineProps({
  icon: { type: String, default: 'cube' },
  title: { type: String, default: '' },
  text: { type: String, default: '' },
  actionLabel: { type: String, default: '' },
  hint: { type: String, default: '' },
  compact: { type: Boolean, default: false },
})

defineEmits(['action'])
</script>

<template>
  <div class="empty-state" :class="{ 'empty-state--compact': compact }">
    <div class="empty-state__icon">
      <Icon :name="icon" :size="compact ? 26 : 36" />
    </div>
    <h3 v-if="title" class="empty-state__title">{{ title }}</h3>
    <p v-if="text" class="empty-state__text">{{ text }}</p>
    <button v-if="actionLabel" class="pbi-btn pbi-btn--primary empty-state__action" @click="$emit('action')">
      {{ actionLabel }}
    </button>
    <p v-if="hint" class="empty-state__hint">{{ hint }}</p>
  </div>
</template>

<style scoped>
.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 32px 24px;
  text-align: center;
  height: 100%;
  min-height: 160px;
  color: var(--pbi-fg-2);
}

.empty-state__icon {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 64px;
  height: 64px;
  margin-bottom: 4px;
  border-radius: 50%;
  background: var(--pbi-bg);
  color: var(--pbi-fg-3);
}

.empty-state--compact .empty-state__icon {
  width: 46px;
  height: 46px;
}

.empty-state__title {
  font-family: var(--pbi-font-semibold);
  font-size: 14px;
  font-weight: 600;
  color: var(--pbi-fg);
}

.empty-state__text {
  max-width: 440px;
  font-size: var(--pbi-fs-body);
  line-height: 1.45;
}

.empty-state__action {
  margin-top: 6px;
}

.empty-state__hint {
  margin-top: 2px;
  font-size: var(--pbi-fs-label);
  color: var(--pbi-fg-3);
  max-width: 420px;
}
</style>
