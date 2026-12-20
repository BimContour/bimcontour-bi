<script setup>
defineProps({
  label: { type: String, required: true },
  value: { type: String, default: '—' },
  unit: { type: String, default: '' },
  hint: { type: String, default: '' },
  tone: { type: String, default: 'accent' },
  loading: { type: Boolean, default: false },
})
</script>

<template>
  <div class="pbi-card kpi-card">
    <span class="kpi-card__strip" :class="`kpi-card__strip--${tone}`" aria-hidden="true" />
    <div class="kpi-card__content">
      <div class="kpi-card__value display-font">
        <span v-if="loading" class="kpi-card__skeleton" />
        <template v-else>
          {{ value }}<span v-if="unit" class="kpi-card__unit">{{ unit }}</span>
        </template>
      </div>
      <div class="kpi-card__label">{{ label }}</div>
      <div v-if="hint" class="kpi-card__hint">{{ hint }}</div>
    </div>
  </div>
</template>

<style scoped>
.kpi-card {
  flex-direction: row;
  overflow: hidden;
}

.kpi-card__strip {
  width: 3px;
  flex: none;
  background: var(--pbi-accent);
}

.kpi-card__strip--accent {
  background: var(--pbi-accent);
}
.kpi-card__strip--dark {
  background: var(--pbi-accent-dark);
}
.kpi-card__strip--good {
  background: var(--pbi-good);
}
.kpi-card__strip--neutral {
  background: var(--pbi-neutral);
}
.kpi-card__strip--bad {
  background: var(--pbi-bad);
}

.kpi-card__content {
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 1px;
  padding: 8px 12px;
  min-width: 0;
  flex: 1;
}

.kpi-card__value {
  font-size: 26px;
  font-weight: 700;
  line-height: 1.05;
  color: var(--pbi-fg);
  letter-spacing: 0.2px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.kpi-card__unit {
  margin-left: 4px;
  font-family: var(--pbi-font);
  font-size: 12px;
  font-weight: 400;
  color: var(--pbi-fg-2);
  letter-spacing: 0;
}

.kpi-card__label {
  font-size: var(--pbi-fs-small);
  color: var(--pbi-fg-2);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.kpi-card__hint {
  font-size: var(--pbi-fs-label);
  color: var(--pbi-fg-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.kpi-card__skeleton {
  display: inline-block;
  width: 90px;
  height: 22px;
  border-radius: 3px;
  background: linear-gradient(90deg, #f3f2f1 25%, #eae8e6 50%, #f3f2f1 75%);
  background-size: 200% 100%;
  animation: kpi-shimmer 1.2s ease-in-out infinite;
}

@keyframes kpi-shimmer {
  0% {
    background-position: 200% 0;
  }
  100% {
    background-position: -200% 0;
  }
}
</style>
