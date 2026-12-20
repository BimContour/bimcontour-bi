<script setup>
/**
 * Панель настроек графики 3D-вьюера (по мотивам BudgetCalculation: фон, тени, качество,
 * плюс камера/эффекты из возможностей tangl-viewer 0.9.5).
 *
 * Компонент «глупый»: не хранит состояние, а отдаёт изменения наверх через `update`.
 */
import { computed } from 'vue'
import { BACKGROUND_PRESETS } from './viewer-settings.js'
import ViewerIcon from './ViewerIcon.vue'

const props = defineProps({
  settings: { type: Object, required: true },
})

const emit = defineEmits(['close', 'update', 'reset'])

function patch(patch) {
  emit('update', patch)
}

function sameColor(left, right) {
  return String(left || '').toLowerCase() === String(right || '').toLowerCase()
}

const quality = computed({
  get: () => (props.settings.antialiasing ? 'high' : 'standard'),
  set: (value) => patch({ antialiasing: value === 'high' }),
})

const projection = computed({
  get: () => (props.settings.perspective ? 'perspective' : 'orthographic'),
  set: (value) => patch({ perspective: value === 'perspective' }),
})

const fov = computed(() => Number(props.settings.fov) || 45)

function onBackgroundInput(event) {
  const value = String(event?.target?.value || '')
  if (/^#[0-9a-f]{6}$/i.test(value)) patch({ background: value })
}

function onFovInput(event) {
  patch({ fov: Number(event?.target?.value) || 45 })
}
</script>

<template>
  <section class="graphics-panel" role="dialog" aria-label="Настройки графики" @click.stop>
    <header class="graphics-panel__head">
      <ViewerIcon name="settings" :size="14" />
      <strong class="graphics-panel__title">Настройки графики</strong>
      <button
        type="button"
        class="graphics-panel__close"
        title="Закрыть настройки графики"
        aria-label="Закрыть настройки графики"
        @click="emit('close')"
      >
        <ViewerIcon name="close" :size="14" />
      </button>
    </header>

    <div class="graphics-panel__body">
      <section class="graphics-section">
        <h4 class="graphics-section__title">Фон</h4>
        <div class="graphics-swatches" role="group" aria-label="Цвет фона">
          <button
            v-for="preset in BACKGROUND_PRESETS"
            :key="preset.value"
            type="button"
            class="graphics-swatch"
            :class="{ 'is-active': sameColor(settings.background, preset.value) }"
            :style="{ backgroundColor: preset.value }"
            :title="`Фон: ${preset.label}`"
            :aria-label="`Фон: ${preset.label}`"
            :aria-pressed="sameColor(settings.background, preset.value)"
            @click="patch({ background: preset.value })"
          />
          <label class="graphics-swatch graphics-swatch--custom" title="Свой цвет фона">
            <input
              type="color"
              :value="settings.background"
              aria-label="Свой цвет фона"
              @input="onBackgroundInput"
            />
          </label>
        </div>
      </section>

      <section class="graphics-section">
        <h4 class="graphics-section__title">Качество</h4>
        <label class="graphics-row">
          <span class="graphics-row__label">Сглаживание (AA)</span>
          <select v-model="quality" class="graphics-select" aria-label="Качество графики">
            <option value="standard">Обычное</option>
            <option value="high">Высокое</option>
          </select>
        </label>
        <label class="graphics-row graphics-row--check">
          <span class="graphics-row__label">Прогрессивная отрисовка</span>
          <input
            type="checkbox"
            :checked="settings.progressive"
            @change="patch({ progressive: $event.target.checked })"
          />
        </label>
        <label class="graphics-row graphics-row--check">
          <span class="graphics-row__label">Динамический LOD</span>
          <input
            type="checkbox"
            :checked="settings.lods"
            @change="patch({ lods: $event.target.checked })"
          />
        </label>
        <label class="graphics-row graphics-row--check">
          <span class="graphics-row__label">Ambient occlusion (GTAO)</span>
          <input
            type="checkbox"
            :checked="settings.gtao"
            @change="patch({ gtao: $event.target.checked })"
          />
        </label>
      </section>

      <section class="graphics-section">
        <h4 class="graphics-section__title">Эффекты</h4>
        <label class="graphics-row graphics-row--check">
          <span class="graphics-row__label">Тени на земле</span>
          <input
            type="checkbox"
            :checked="settings.shadow"
            @change="patch({ shadow: $event.target.checked })"
          />
        </label>
        <label class="graphics-row graphics-row--check">
          <span class="graphics-row__label">Туман</span>
          <input
            type="checkbox"
            :checked="settings.fog"
            @change="patch({ fog: $event.target.checked })"
          />
        </label>
        <label class="graphics-row graphics-row--check">
          <span class="graphics-row__label">Обводка контуров</span>
          <input
            type="checkbox"
            :checked="settings.edges"
            @change="patch({ edges: $event.target.checked })"
          />
        </label>
        <label class="graphics-row graphics-row--check">
          <span class="graphics-row__label">Небо</span>
          <input
            type="checkbox"
            :checked="settings.sky"
            @change="patch({ sky: $event.target.checked })"
          />
        </label>
        <label class="graphics-row graphics-row--check">
          <span class="graphics-row__label">Режим эскиза</span>
          <input
            type="checkbox"
            :checked="settings.sketch"
            @change="patch({ sketch: $event.target.checked })"
          />
        </label>
      </section>

      <section class="graphics-section">
        <h4 class="graphics-section__title">Камера</h4>
        <label class="graphics-row">
          <span class="graphics-row__label">Проекция</span>
          <select v-model="projection" class="graphics-select" aria-label="Проекция камеры">
            <option value="perspective">Перспективная</option>
            <option value="orthographic">Ортогональная</option>
          </select>
        </label>
        <label class="graphics-row graphics-row--fov">
          <span class="graphics-row__label">Угол обзора, °</span>
          <input
            type="range"
            min="20"
            max="90"
            step="1"
            :value="fov"
            aria-label="Угол обзора камеры"
            @input="onFovInput"
          />
          <span class="graphics-row__value">{{ fov }}</span>
        </label>
      </section>
    </div>

    <footer class="graphics-panel__foot">
      <span class="graphics-panel__hint">Настройки сохраняются в этом браузере</span>
      <button type="button" class="graphics-panel__reset" @click="emit('reset')">Сбросить</button>
    </footer>
  </section>
</template>

<style scoped>
.graphics-panel {
  position: absolute;
  top: 8px;
  right: 8px;
  z-index: 6;
  display: flex;
  flex-direction: column;
  width: 272px;
  max-height: calc(100% - 16px);
  overflow: hidden;
  border: 1px solid var(--pbi-border-strong, #c8c6c4);
  border-radius: var(--pbi-radius-sm, 2px);
  background: var(--pbi-surface, #ffffff);
  color: var(--pbi-fg, #201f1e);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.16);
  font-family: var(--pbi-font, 'Segoe UI', system-ui, sans-serif);
  font-size: var(--pbi-fs-small, 11px);
}

.graphics-panel__head {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 0 0 auto;
  padding: 7px 8px;
  border-bottom: 1px solid var(--pbi-border, #e1dfdd);
  background: var(--pbi-surface-alt, #faf9f8);
  color: var(--pbi-fg-2, #605e5c);
}

.graphics-panel__title {
  flex: 1 1 auto;
  font-weight: 600;
  color: var(--pbi-fg, #201f1e);
}

.graphics-panel__close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 2px;
  background: transparent;
  color: var(--pbi-fg-2, #605e5c);
  cursor: pointer;
}

.graphics-panel__close:hover {
  border-color: var(--pbi-border-strong, #c8c6c4);
  color: var(--pbi-fg, #201f1e);
}

.graphics-panel__body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 2px 8px 6px;
}

.graphics-section {
  padding: 7px 0;
  border-bottom: 1px solid var(--pbi-border, #e1dfdd);
}

.graphics-section:last-child {
  border-bottom: 0;
}

.graphics-section__title {
  margin: 0 0 6px;
  color: var(--pbi-fg-3, #8a8886);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}

.graphics-swatches {
  display: flex;
  align-items: center;
  gap: 6px;
}

.graphics-swatch {
  position: relative;
  width: 26px;
  height: 22px;
  padding: 0;
  border: 1px solid var(--pbi-border-strong, #c8c6c4);
  border-radius: 2px;
  cursor: pointer;
}

.graphics-swatch.is-active {
  outline: 2px solid var(--pbi-accent, #118dff);
  outline-offset: 1px;
}

.graphics-swatch--custom {
  overflow: hidden;
  display: inline-flex;
  background: linear-gradient(135deg, #ff5f57 0 25%, #febc2e 25% 50%, #28c840 50% 75%, #1e90ff 75% 100%);
}

.graphics-swatch--custom input {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  padding: 0;
  border: 0;
  opacity: 0;
  cursor: pointer;
}

.graphics-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 24px;
  margin: 2px 0;
}

.graphics-row__label {
  flex: 1 1 auto;
  min-width: 0;
  color: var(--pbi-fg, #201f1e);
}

.graphics-row--check {
  cursor: pointer;
}

.graphics-row--check input {
  flex: 0 0 auto;
  width: 14px;
  height: 14px;
  margin: 0;
  accent-color: var(--pbi-accent, #118dff);
  cursor: pointer;
}

.graphics-select {
  flex: 0 0 118px;
  height: 22px;
  padding: 0 4px;
  border: 1px solid var(--pbi-border-strong, #c8c6c4);
  border-radius: 2px;
  background: var(--pbi-surface, #ffffff);
  color: var(--pbi-fg, #201f1e);
  font: inherit;
  font-size: 11px;
}

.graphics-row--fov input[type='range'] {
  flex: 1 1 auto;
  min-width: 0;
  accent-color: var(--pbi-accent, #118dff);
}

.graphics-row__value {
  flex: 0 0 24px;
  text-align: right;
  font-variant-numeric: tabular-nums;
  color: var(--pbi-fg-2, #605e5c);
}

.graphics-panel__foot {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 0 0 auto;
  padding: 6px 8px;
  border-top: 1px solid var(--pbi-border, #e1dfdd);
  background: var(--pbi-surface-alt, #faf9f8);
}

.graphics-panel__hint {
  flex: 1 1 auto;
  min-width: 0;
  color: var(--pbi-fg-3, #8a8886);
  font-size: 10px;
  line-height: 1.25;
}

.graphics-panel__reset {
  flex: 0 0 auto;
  height: 22px;
  padding: 0 8px;
  border: 1px solid var(--pbi-border-strong, #c8c6c4);
  border-radius: 2px;
  background: var(--pbi-surface, #ffffff);
  color: var(--pbi-fg, #201f1e);
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}

.graphics-panel__reset:hover {
  border-color: var(--pbi-accent, #118dff);
  color: var(--pbi-accent-dark, #12239e);
}
</style>
