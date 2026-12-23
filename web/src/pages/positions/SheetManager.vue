<script setup>
/**
 * Управление листами отчёта: создание, переименование и удаление.
 * Лист — отдельная страница отчёта и отдельный список позиций.
 * «Общее» — основной лист, его нельзя переименовать/удалить; при удалении листа
 * его позиции сервер переносит на «Общее» (данные не теряются).
 */
import { computed, reactive, ref } from 'vue'

import { appState, createReportSheet, deleteReportSheet, renameReportSheet } from '@/stores/app'
import {
  positionsDerived,
  setPositionsSheetFilter,
} from '@/stores/positions'
import Icon from '@/components/common/Icon.vue'

const emit = defineEmits(['close'])
const newName = ref('')
const preset = ref('')
const busy = ref(false)
const error = ref('')
const editing = reactive({})

const dirty = positionsDerived.isDirty
const sheets = computed(() => {
  const list = appState.report?.settings?.sheets
  return Array.isArray(list) ? [...list].sort((a, b) => (a.order || 0) - (b.order || 0)) : []
})
const counts = computed(() => {
  const map = new Map()
  for (const sheet of appState.report?.sheets || []) map.set(sheet.id, sheet.positionsCount)
  return map
})
const pagePresets = [
  { id: 'monolith', name: 'Монолит' },
  { id: 'facade', name: 'Фасад' },
  { id: 'doors', name: 'Двери' },
  { id: 'premises', name: 'Помещения' },
]
const availablePresets = computed(() => pagePresets.filter((page) => !sheets.value.some((sheet) => sheet.id === page.id)))
const selectedPreset = computed(() => availablePresets.value.find((page) => page.id === preset.value))

function valueOf(sheet) {
  return editing[sheet.id] ?? sheet.name
}

function isChanged(sheet) {
  return String(valueOf(sheet)).trim() !== sheet.name
}

function setEditing(sheet, value) {
  editing[sheet.id] = value
}

async function onRename(sheet) {
  if (busy.value || !isChanged(sheet)) return
  const name = String(valueOf(sheet)).trim()
  if (!name) {
    error.value = 'Название листа не может быть пустым'
    return
  }
  busy.value = true
  error.value = ''
  try {
    await renameReportSheet(sheet.id, name)
    editing[sheet.id] = name
  } catch (e) {
    error.value = e.message || 'Не удалось переименовать лист'
  } finally {
    busy.value = false
  }
}

async function onCreate() {
  const name = newName.value.trim()
  if (busy.value || (!name && !selectedPreset.value)) return
  busy.value = true
  error.value = ''
  try {
    const sheet = await createReportSheet(name || undefined, selectedPreset.value?.id)
    if (sheet) {
      setPositionsSheetFilter(sheet.id)
      newName.value = ''
      preset.value = ''
    }
  } catch (e) {
    error.value = e.message || 'Не удалось создать лист'
  } finally {
    busy.value = false
  }
}

async function onDelete(sheet) {
  if (busy.value) return
  if (dirty.value) {
    error.value = 'В конструкторе есть несохранённые изменения. Сохраните или отмените их перед удалением листа.'
    return
  }
  const count = counts.value.get(sheet.id) || 0
  const ok = window.confirm(
    `Удалить лист «${sheet.name}»?` +
      (count ? `\n\nПозиции листа (${count}) будут перенесены на лист «Общее» — данные не потеряются.` : ''),
  )
  if (!ok) return
  busy.value = true
  error.value = ''
  try {
    await deleteReportSheet(sheet.id)
    delete editing[sheet.id]
  } catch (e) {
    error.value = e.message || 'Не удалось удалить лист'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <Teleport to="body">
    <div class="sheet-modal" role="dialog" aria-modal="true" aria-label="Листы отчёта" @keydown.esc="emit('close')">
      <div class="sheet-modal__backdrop" @click="emit('close')" />
      <section class="sheet-modal__card">
        <header class="sheet-modal__head">
          <Icon name="layers" :size="14" class="sheet-modal__icon" />
          <span class="pbi-card__title">Листы отчёта</span>
          <span class="pbi-card__spacer" />
          <button type="button" class="pbi-btn pbi-btn--xs pbi-btn--ghost" title="Закрыть" @click="emit('close')">
            <Icon name="close" :size="11" />
          </button>
        </header>

        <p class="sheet-modal__hint tiny muted">
          Лист — отдельная страница отчёта и отдельный список позиций. «Общее» — основной лист,
          его нельзя переименовать или удалить.
        </p>

        <div class="sheet-modal__list">
          <div v-for="sheet in sheets" :key="sheet.id" class="sheet-row" :data-sheet-id="sheet.id">
            <Icon :name="sheet.id === 'general' ? 'table' : 'layers'" :size="12" class="sheet-row__icon" />
            <input
              class="pbi-input sheet-row__name"
              :value="valueOf(sheet)"
              :disabled="sheet.id === 'general' || busy"
              :title="sheet.id === 'general' ? 'Основной лист' : 'Название листа'"
              @input="setEditing(sheet, $event.target.value)"
              @keydown.enter="onRename(sheet)"
            />
            <span class="sheet-row__count tiny muted">{{ counts.get(sheet.id) || 0 }} поз.</span>
            <button
              v-if="sheet.id !== 'general'"
              type="button"
              class="pbi-btn pbi-btn--xs"
              :disabled="busy || !isChanged(sheet)"
              title="Сохранить название"
              @click="onRename(sheet)"
            >
              <Icon name="check" :size="10" />
            </button>
            <button
              v-if="sheet.id !== 'general'"
              type="button"
              class="pbi-btn pbi-btn--xs sheet-row__delete"
              :disabled="busy"
              title="Удалить лист (позиции переедут на «Общее»)"
              @click="onDelete(sheet)"
            >
              <Icon name="close" :size="10" />
            </button>
          </div>
        </div>

        <div class="sheet-modal__create">
          <select v-if="availablePresets.length" v-model="preset" class="pbi-input" aria-label="Тип нового листа" :disabled="busy">
            <option value="">Пользовательский лист</option>
            <option v-for="page in availablePresets" :key="page.id" :value="page.id">{{ page.name }}</option>
          </select>
          <input
            v-model="newName"
            class="pbi-input"
            :placeholder="selectedPreset?.name || 'Название нового листа'"
            aria-label="Название нового листа"
            :disabled="busy"
            @keydown.enter="onCreate"
          />
          <button
            type="button"
            class="pbi-btn pbi-btn--primary pbi-btn--sm"
            :disabled="busy || (!newName.trim() && !selectedPreset)"
            @click="onCreate"
          >
            <span v-if="busy" class="pbi-spinner pbi-spinner--sm pbi-spinner--light" />
            <Icon v-else name="plus" :size="11" />
            Создать лист
          </button>
        </div>

        <p v-if="error" class="sheet-modal__error">
          <Icon name="warning" :size="12" />
          {{ error }}
        </p>

        <footer class="sheet-modal__foot">
          <button type="button" class="pbi-btn pbi-btn--sm" @click="emit('close')">Готово</button>
        </footer>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.sheet-modal {
  position: fixed;
  inset: 0;
  z-index: 120;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
}

.sheet-modal__backdrop {
  position: absolute;
  inset: 0;
  background: rgba(16, 24, 40, 0.38);
}

.sheet-modal__card {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 10px;
  width: min(560px, 100%);
  max-height: min(640px, 90vh);
  overflow: auto;
  padding: 12px;
  border: 1px solid var(--pbi-border);
  border-radius: var(--pbi-radius);
  background: var(--pbi-surface);
  box-shadow: var(--pbi-shadow-pop);
}

.sheet-modal__head {
  display: flex;
  align-items: center;
  gap: 7px;
}

.sheet-modal__icon {
  color: var(--pbi-accent-dark);
}

.sheet-modal__hint {
  margin: 0;
  line-height: 1.35;
}

.sheet-modal__list {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.sheet-row {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 3px 4px;
  border: 1px solid var(--pbi-border);
  border-radius: var(--pbi-radius-sm);
  background: var(--pbi-surface-alt);
}

.sheet-row__icon {
  color: var(--pbi-accent-dark);
  flex: none;
}

.sheet-row__name {
  flex: 1;
  min-width: 0;
  height: 24px;
  font-size: var(--pbi-fs-small);
}

.sheet-row__count {
  flex: none;
  white-space: nowrap;
}

.sheet-row__delete:hover {
  color: var(--pbi-bad);
  border-color: rgba(214, 69, 84, 0.5);
}

.sheet-modal__create {
  display: flex;
  align-items: center;
  gap: 6px;
  padding-top: 8px;
  border-top: 1px solid var(--pbi-border);
}

.sheet-modal__create .pbi-input {
  flex: 1;
  height: 26px;
}

.sheet-modal__error {
  display: flex;
  align-items: flex-start;
  gap: 5px;
  margin: 0;
  padding: 5px 7px;
  border: 1px solid rgba(214, 69, 84, 0.4);
  border-radius: var(--pbi-radius-sm);
  background: rgba(214, 69, 84, 0.08);
  color: #8a2c38;
  font-size: var(--pbi-fs-small);
}

.sheet-modal__foot {
  display: flex;
  justify-content: flex-end;
}
</style>
