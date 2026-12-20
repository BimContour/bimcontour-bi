<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'

import Icon from '@/components/common/Icon.vue'

const props = defineProps({
  open: { type: Boolean, default: false },
  reports: { type: Array, default: () => [] },
  /** [{ value, label, sheets }] — поддерживаемые типы отчётов и их базовые форматы */
  types: { type: Array, default: () => [] },
  defaultCopyId: { type: [Number, String], default: null },
  creating: { type: Boolean, default: false },
  error: { type: String, default: '' },
})

const emit = defineEmits(['close', 'create'])

const name = ref('')
const mode = ref('empty')
const type = ref('budget')
const copyFromId = ref('')
const nameInput = ref(null)

const hasReports = computed(() => props.reports.length > 0)
const typeItems = computed(() => (
  props.types.length
    ? props.types
    : [{ value: 'budget', label: 'Бюджетный', sheets: ['Общее'] }]
))
const selectedType = computed(
  () => typeItems.value.find((item) => item.value === type.value) || typeItems.value[0],
)
const sourceReport = computed(
  () => props.reports.find((report) => String(report.id) === String(copyFromId.value)) || null,
)

const baseFormatHint = computed(() => {
  if (mode.value === 'copy') return 'Копия сохраняет тип и базовый формат исходного отчёта.'
  const sheets = selectedType.value?.sheets || []
  return sheets.length
    ? `Базовый формат: ${sheets.join(' · ')}`
    : 'Базовый формат: лист «Общее»'
})

function suggestName(nextMode = mode.value, source = sourceReport.value) {
  if (nextMode === 'copy' && source) return `Копия — ${source.name}`
  return `Отчёт ${props.reports.length + 1}`
}

function reset() {
  const preferred = props.defaultCopyId && hasReports.value
    ? String(props.defaultCopyId)
    : (hasReports.value ? String(props.reports[0].id) : '')
  copyFromId.value = preferred
  mode.value = hasReports.value ? 'copy' : 'empty'
  const source = props.reports.find((report) => String(report.id) === String(preferred)) || null
  type.value = source?.type || typeItems.value[0]?.value || 'budget'
  name.value = suggestName(mode.value, source)
}

watch(
  () => props.open,
  (open) => {
    if (!open) return
    reset()
    nextTick(() => {
      nameInput.value?.focus()
      nameInput.value?.select()
    })
  },
)

function onModeChange(next) {
  if (next === 'copy' && !hasReports.value) return
  mode.value = next
  if (next === 'copy') type.value = sourceReport.value?.type || type.value
  name.value = suggestName(next, sourceReport.value)
}

function onCopyChange() {
  if (mode.value !== 'copy') return
  type.value = sourceReport.value?.type || type.value
  name.value = suggestName('copy', sourceReport.value)
}

function submit() {
  const value = name.value.trim()
  if (!value || props.creating) return
  emit('create', {
    name: value,
    type: type.value,
    copyFromId: mode.value === 'copy' ? Number(copyFromId.value) || null : null,
  })
}

function onKeydown(event) {
  if (!props.open) return
  if (event.key === 'Escape' && !props.creating) emit('close')
}

onMounted(() => document.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => document.removeEventListener('keydown', onKeydown))
</script>

<template>
  <Teleport to="body">
    <Transition name="dialog">
      <div v-if="open" class="report-dialog" @click.self="!creating && emit('close')">
        <div class="report-dialog__card" role="dialog" aria-modal="true" aria-labelledby="report-dialog-title">
          <header class="report-dialog__header">
            <Icon name="plus" :size="15" class="report-dialog__icon" />
            <h2 id="report-dialog-title" class="report-dialog__title">Новый отчёт</h2>
            <span class="pbi-card__spacer" />
            <button
              type="button"
              class="pbi-btn pbi-btn--xs report-dialog__close"
              title="Закрыть"
              :disabled="creating"
              @click="emit('close')"
            >
              <Icon name="close" :size="12" />
            </button>
          </header>

          <div class="report-dialog__body">
            <label class="report-dialog__field">
              <span class="report-dialog__label">Имя отчёта</span>
              <input
                ref="nameInput"
                v-model="name"
                class="pbi-input"
                maxlength="200"
                placeholder="Например, Отчёт — Корпус A"
                :disabled="creating"
                @keydown.enter.prevent="submit"
              />
            </label>

            <label class="report-dialog__field">
              <span class="report-dialog__label">Тип отчёта</span>
              <select
                v-model="type"
                class="pbi-select report-dialog__type-select"
                :disabled="creating || mode === 'copy'"
                :title="
                  mode === 'copy'
                    ? 'Копия наследует тип исходного отчёта'
                    : 'Тип определяет базовый формат пустого отчёта'
                "
              >
                <option v-for="item in typeItems" :key="item.value" :value="item.value">
                  {{ item.label }}
                </option>
              </select>
              <span class="report-dialog__hint">{{ baseFormatHint }}</span>
            </label>

            <div class="report-dialog__mode">
              <button
                type="button"
                class="report-dialog__option"
                :class="{ 'is-active': mode === 'copy' }"
                :disabled="!hasReports || creating"
                :title="hasReports ? 'Скопировать существующий отчёт' : 'Пока нет отчётов для копирования'"
                @click="onModeChange('copy')"
              >
                <span class="report-dialog__radio" :class="{ 'is-checked': mode === 'copy' }" />
                <span class="report-dialog__option-text">
                  <span class="report-dialog__option-title">Копия существующего отчёта</span>
                  <span class="report-dialog__option-hint">
                    Позиции, модели, фильтры и настройки 3D будут скопированы.
                  </span>
                </span>
              </button>

              <div v-if="mode === 'copy'" class="report-dialog__copy">
                <select
                  v-model="copyFromId"
                  class="pbi-input report-dialog__select"
                  :disabled="creating"
                  @change="onCopyChange"
                >
                  <option v-for="report in reports" :key="report.id" :value="String(report.id)">
                    {{ report.name }}
                  </option>
                </select>
              </div>

              <button
                type="button"
                class="report-dialog__option"
                :class="{ 'is-active': mode === 'empty' }"
                :disabled="creating"
                @click="onModeChange('empty')"
              >
                <span class="report-dialog__radio" :class="{ 'is-checked': mode === 'empty' }" />
                <span class="report-dialog__option-text">
                  <span class="report-dialog__option-title">Пустой отчёт</span>
                  <span class="report-dialog__option-hint">
                    Без позиций и моделей — наполните конструктор вручную.
                  </span>
                </span>
              </button>
            </div>

            <div v-if="error" class="report-dialog__error">
              <Icon name="warning" :size="13" />
              {{ error }}
            </div>
          </div>

          <footer class="report-dialog__footer">
            <span class="tiny muted">
              {{ mode === 'copy' ? 'Будет создана независимая копия' : 'Новый отчёт начнётся с чистого листа' }}
            </span>
            <span class="pbi-card__spacer" />
            <button type="button" class="pbi-btn pbi-btn--sm" :disabled="creating" @click="emit('close')">
              Отмена
            </button>
            <button
              type="button"
              class="pbi-btn pbi-btn--primary pbi-btn--sm"
              :disabled="creating || !name.trim()"
              @click="submit"
            >
              <span v-if="creating" class="pbi-spinner pbi-spinner--sm pbi-spinner--light" />
              <Icon v-else name="check" :size="11" />
              {{ creating ? 'Создание…' : 'Создать' }}
            </button>
          </footer>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.report-dialog {
  position: fixed;
  inset: 0;
  z-index: 130;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: rgba(32, 31, 30, 0.38);
  backdrop-filter: blur(1px);
}

.report-dialog__card {
  width: min(540px, calc(100vw - 32px));
  max-height: calc(100vh - 48px);
  display: flex;
  flex-direction: column;
  border: 1px solid var(--pbi-border);
  border-radius: var(--pbi-radius);
  background: var(--pbi-surface);
  box-shadow: var(--pbi-shadow-pop);
  overflow: hidden;
}

.report-dialog__header {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
  padding: 10px 12px;
  border-bottom: 1px solid var(--pbi-border);
  background: var(--pbi-surface-alt);
}

.report-dialog__icon {
  color: var(--pbi-accent);
}

.report-dialog__title {
  font-family: var(--pbi-font-semibold);
  font-size: 14px;
  font-weight: 600;
}

.report-dialog__close {
  width: 22px;
  height: 22px;
  padding: 0;
}

.report-dialog__body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 12px;
  overflow: auto;
}

.report-dialog__field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.report-dialog__label {
  font-size: var(--pbi-fs-small);
  color: var(--pbi-fg-2);
}

.report-dialog__field .pbi-input,
.report-dialog__field .pbi-select {
  width: 100%;
  height: 30px;
}

.report-dialog__type-select:disabled {
  opacity: 0.72;
  cursor: default;
}

.report-dialog__hint {
  font-size: var(--pbi-fs-label);
  color: var(--pbi-fg-2);
}

.report-dialog__mode {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.report-dialog__option {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 8px 10px;
  border: 1px solid var(--pbi-border);
  border-radius: var(--pbi-radius-sm);
  background: var(--pbi-surface);
  text-align: left;
}

.report-dialog__option:hover:not(:disabled) {
  border-color: var(--pbi-border-strong);
  background: var(--pbi-bg);
}

.report-dialog__option.is-active {
  border-color: var(--pbi-accent);
  background: var(--pbi-accent-soft);
}

.report-dialog__option:disabled {
  opacity: 0.55;
  cursor: default;
}

.report-dialog__radio {
  width: 14px;
  height: 14px;
  margin-top: 2px;
  border: 1px solid var(--pbi-border-strong);
  border-radius: 50%;
  background: var(--pbi-surface);
  flex: none;
}

.report-dialog__radio.is-checked {
  border-color: var(--pbi-accent);
  background: radial-gradient(circle, var(--pbi-accent) 0 4px, var(--pbi-surface) 4.5px 100%);
}

.report-dialog__option-text {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}

.report-dialog__option-title {
  font-size: var(--pbi-fs-body);
  color: var(--pbi-fg);
}

.report-dialog__option-hint {
  font-size: var(--pbi-fs-label);
  color: var(--pbi-fg-2);
}

.report-dialog__copy {
  padding-left: 26px;
}

.report-dialog__select {
  width: 100%;
  height: 28px;
  font-size: var(--pbi-fs-small);
}

.report-dialog__error {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 8px;
  border: 1px solid rgba(214, 69, 84, 0.45);
  border-radius: var(--pbi-radius-sm);
  background: rgba(214, 69, 84, 0.08);
  color: #a32a37;
  font-size: var(--pbi-fs-small);
}

.report-dialog__footer {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
  padding: 8px 12px;
  border-top: 1px solid var(--pbi-border);
  background: var(--pbi-surface-alt);
}

.dialog-enter-active,
.dialog-leave-active {
  transition: opacity 0.16s ease;
}
.dialog-enter-from,
.dialog-leave-to {
  opacity: 0;
}
</style>
