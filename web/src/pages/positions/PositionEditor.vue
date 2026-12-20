<script setup>
/**
 * Редактор выбранной позиции: место в матрице, формула количества, условия отбора,
 * поля Tangl для колонок «Элементов статьи» и связь с типом-проекцией.
 */
import { computed, ref, watch } from 'vue'

import {
  addConditionWithField,
  copyPosition,
  insertPositionField,
  movePositionField,
  positionsDerived,
  positionsState,
  previewItemFor,
  removePosition,
  removePositionField,
  setFormula,
  setPositionField,
  setPositionLevelNum,
  setPositionPath,
  setPositionSheet,
  sheetOptions,
  toggleSelectedEnabled,
} from '@/stores/positions'
import {
  FORMULA_FUNCTIONS,
  UNIT_OPTIONS,
  conditionLeafCount,
  formulaFields,
} from '@/pages/positions/positionUtils'
import {
  FIELD_DRAG_TYPE,
  FIELD_KIND_LABELS,
  POSITION_FIELD_DRAG_TYPE,
  fieldUnit,
} from '@/pages/positions/fieldUtils'
import { fmtInt, fmtValue } from '@/utils/format'
import EmptyState from '@/components/common/EmptyState.vue'
import Icon from '@/components/common/Icon.vue'
import ConditionBuilder from '@/pages/positions/ConditionBuilder.vue'

const position = positionsDerived.selectedPosition
const dirtyByKey = positionsDerived.dirtyByKey

const isDirtyType = computed(() => Boolean(position.value && dirtyByKey.value[position.value._key]))
const enabled = computed(() => position.value?.enabled !== false)
const leaves = computed(() => conditionLeafCount(position.value?.conditions))
const fields = computed(() => (position.value ? formulaFields(position.value.formula) : []))

/** Каталог полей версии: key → label/unit/kind (для списка полей позиции). */
const columnsByKey = computed(() => {
  const map = new Map()
  for (const item of positionsState.columns) map.set(item.key, item)
  return map
})

/** Выбранные поля колонок «Элементы статьи» (порядок = порядок колонок). */
const positionFields = computed(() =>
  (position.value?.fields || []).map((key) => {
    const info = columnsByKey.value.get(key)
    return {
      key,
      label: info?.label || key,
      unit: info?.unit || fieldUnit(key),
      kindLabel: info ? FIELD_KIND_LABELS[info.kind] : '',
    }
  }),
)
const pathRows = computed(() => {
  if (!position.value) return []
  return [0, 1, 2, 3].map((index) => ({
    index,
    label: position.value.path?.[index] || '',
    num: position.value.levels?.[`level${index + 1}`]?.num ?? 0,
  }))
})

const stats = computed(() => {
  if (!position.value) return null
  const preview = previewItemFor(position.value)
  if (preview) return { matched: preview.matched, measureSum: preview.measureSum, source: 'предпросмотр' }
  const saved = position.value.stats
  if (saved && (saved.elements || saved.measure)) {
    return { matched: saved.elements, measureSum: saved.measure, source: 'статистика версии' }
  }
  return null
})

function onFormulaInput(event) {
  setFormula(event.target.value)
}

function insertFunction(name) {
  const current = position.value?.formula || ''
  const needsSpace = current && !/[\s(=+\-*/,]$/.test(current)
  setFormula(`${current}${needsSpace ? ' ' : ''}${name}(`)
}

function onUnitChange(event) {
  setPositionField('unit', event.target.value)
}

/* --- drop из каталога в «Условия отбора» --------------------------- */

const conditionsDropActive = ref(false)
let conditionsEnterDepth = 0

/** Дополнительная зона drop — весь блок «Условия отбора», включая заголовок. */
function onConditionsDragEnter(event) {
  const types = event.dataTransfer?.types
  if (!types || !Array.from(types).includes(FIELD_DRAG_TYPE)) return
  event.preventDefault()
  conditionsEnterDepth += 1
  conditionsDropActive.value = true
}

function onConditionsDragOver(event) {
  const types = event.dataTransfer?.types
  if (!types || !Array.from(types).includes(FIELD_DRAG_TYPE)) return
  event.preventDefault()
  conditionsDropActive.value = true
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
}

function onConditionsDragLeave(event) {
  const types = event.dataTransfer?.types
  if (!types || !Array.from(types).includes(FIELD_DRAG_TYPE)) return
  conditionsEnterDepth = Math.max(0, conditionsEnterDepth - 1)
  if (!conditionsEnterDepth) conditionsDropActive.value = false
}

function onConditionsDrop(event) {
  conditionsEnterDepth = 0
  conditionsDropActive.value = false
  if (event.__tangFieldHandled) return
  let key = ''
  try {
    key = event.dataTransfer?.getData(FIELD_DRAG_TYPE) || ''
  } catch {
    key = ''
  }
  if (!key) return
  event.preventDefault()
  if (addConditionWithField(key, [])) event.__tangFieldHandled = true
}

/* --- drag & drop в «Поля Tangl позиции» ----------------------------- */

const fieldsDropActive = ref(false)
const fieldsDropIndex = ref(-1)
const draggingFieldKey = ref('')
let fieldsEnterDepth = 0

function dragTypes(event) {
  const types = event?.dataTransfer?.types
  return types ? Array.from(types) : []
}

function isCatalogFieldDrag(event) {
  return dragTypes(event).includes(FIELD_DRAG_TYPE)
}

function isPositionFieldDrag(event) {
  return dragTypes(event).includes(POSITION_FIELD_DRAG_TYPE)
}

function readFieldDragKey(event) {
  try {
    return (
      event?.dataTransfer?.getData(POSITION_FIELD_DRAG_TYPE) ||
      event?.dataTransfer?.getData(FIELD_DRAG_TYPE) ||
      ''
    )
  } catch {
    return ''
  }
}

/** Позиция вставки: перед строкой, над серединой которой находится курсор. */
function fieldDropIndexAt(event) {
  const container = event?.currentTarget
  const rows = container ? Array.from(container.querySelectorAll('.field-row[data-field-key]')) : []
  for (let index = 0; index < rows.length; index += 1) {
    const rect = rows[index].getBoundingClientRect()
    if (event.clientY < rect.top + rect.height / 2) return index
  }
  return rows.length
}

function resetFieldsDrop() {
  fieldsEnterDepth = 0
  fieldsDropActive.value = false
  fieldsDropIndex.value = -1
}

function onFieldsDragEnter(event) {
  if (!isCatalogFieldDrag(event) && !isPositionFieldDrag(event)) return
  event.preventDefault()
  fieldsEnterDepth += 1
  fieldsDropActive.value = true
  fieldsDropIndex.value = fieldDropIndexAt(event)
}

function onFieldsDragOver(event) {
  if (!isCatalogFieldDrag(event) && !isPositionFieldDrag(event)) return
  event.preventDefault()
  fieldsDropActive.value = true
  if (event.dataTransfer) {
    event.dataTransfer.dropEffect = isPositionFieldDrag(event) ? 'move' : 'copy'
  }
  fieldsDropIndex.value = fieldDropIndexAt(event)
}

function onFieldsDragLeave(event) {
  if (!isCatalogFieldDrag(event) && !isPositionFieldDrag(event)) return
  fieldsEnterDepth = Math.max(0, fieldsEnterDepth - 1)
  if (!fieldsEnterDepth) resetFieldsDrop()
}

function onFieldsDrop(event) {
  if (!isCatalogFieldDrag(event) && !isPositionFieldDrag(event)) return
  event.preventDefault()
  const index = fieldDropIndexAt(event)
  const key = readFieldDragKey(event)
  resetFieldsDrop()
  if (!key) return
  event.__tangFieldHandled = true
  insertPositionField(key, index)
}

function onFieldRowDragStart(field, event) {
  const key = field?.key
  if (!key) return
  try {
    event.dataTransfer?.setData(POSITION_FIELD_DRAG_TYPE, key)
    event.dataTransfer?.setData('text/plain', key)
    if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move'
  } catch {
    /* некоторые браузеры запрещают запись в dataTransfer */
  }
  draggingFieldKey.value = key
}

function onFieldRowDragEnd() {
  draggingFieldKey.value = ''
  resetFieldsDrop()
}

/* Отмена перетаскивания из каталога снимает подсветку обеих зон. */
watch(
  () => positionsState.dragFieldKey,
  (key) => {
    if (key) return
    conditionsEnterDepth = 0
    conditionsDropActive.value = false
    resetFieldsDrop()
  },
)

async function onRemove() {
  if (!position.value) return
  const ok = window.confirm(
    `Удалить позицию «${position.value.name}»?\n\n` +
      'Совпадения элементов будут пересчитаны. Связанный тип-лист отключится.',
  )
  if (!ok) return
  await removePosition(position.value._key)
}

/** Копия позиции: «… - копия N» и уникальный код, правки сохраняются как обычно. */
function onCopy() {
  if (!position.value) return
  copyPosition(position.value._key)
}
</script>

<template>
  <section class="pbi-card editor">
    <EmptyState
      v-if="!position"
      icon="layers"
      title="Выберите позицию отчёта"
      text="Слева — справочник позиций отчёта. Выберите позицию, чтобы настроить условия отбора по полям BIM и формулу количества."
    />

    <template v-else>
      <header class="pbi-card__header editor__header">
        <span class="editor__title-block">
          <input
            class="pbi-input editor__name"
            :value="position.name"
            placeholder="Название позиции"
            title="Название строки отчёта"
            @input="setPositionField('name', $event.target.value)"
          />
          <input
            class="pbi-input editor__code num"
            :value="position.code"
            placeholder="1.2.3.4.0"
            title="Код / ключ КЛ_Ключ (уникальный)"
            @input="setPositionField('code', $event.target.value)"
          />
          <button
            type="button"
            class="pbi-btn pbi-btn--xs editor__copy"
            title="Создать копию позиции: имя «… - копия N» и новый уникальный код"
            @click="onCopy"
          >
            <Icon name="copy" :size="10" />
            Копировать
          </button>
        </span>
        <span v-if="isDirtyType" class="pbi-badge pbi-badge--warn" title="Есть несохранённые изменения">изменена</span>
        <span v-if="!leaves" class="pbi-badge pbi-badge--bad" title="Условия не заданы — позиция не сработает">не настроена</span>
        <label class="switch" :class="{ 'is-on': enabled }" title="Участие позиции в отборе элементов">
          <input type="checkbox" class="switch__input" :checked="enabled" @change="toggleSelectedEnabled" />
          <span class="switch__track"><span class="switch__thumb" /></span>
          <span class="switch__text">{{ enabled ? 'Включена' : 'Выключена' }}</span>
        </label>
      </header>

      <div class="editor__body">
        <!-- место в матрице: лист → Ур.1…Ур.4, единица и показатель -->
        <div class="block">
          <div class="block__head">
            <span class="block__title">Место в матрице</span>
            <span class="tiny muted">лист → Ур.1 → Ур.4, код = ключ иерархии</span>
          </div>
          <div class="matrix">
            <div class="matrix__row matrix__row--sheet">
              <span class="matrix__lvl tiny">Лист</span>
              <select
                class="pbi-input matrix__sheet"
                :value="position.sheet || 'general'"
                title="Лист отчёта, на котором показывается позиция"
                @change="setPositionSheet($event.target.value)"
              >
                <option v-for="sheet in sheetOptions" :key="sheet.id" :value="sheet.id">{{ sheet.name }}</option>
              </select>
            </div>
            <div v-for="row in pathRows" :key="row.index" class="matrix__row">
              <span class="matrix__lvl tiny">Ур.{{ row.index + 1 }}</span>
              <input
                class="pbi-input matrix__num num"
                :value="row.num"
                type="number"
                min="0"
                :title="`Числовой код уровня ${row.index + 1}`"
                @input="setPositionLevelNum(row.index, $event.target.value)"
              />
              <input
                class="pbi-input matrix__label"
                :value="row.label"
                :placeholder="row.index === 3 ? 'название листа' : 'название уровня'"
                :title="`Подпись уровня ${row.index + 1}`"
                @input="setPositionPath(row.index, $event.target.value)"
              />
            </div>
            <div class="matrix__row matrix__row--unit">
              <span class="matrix__lvl tiny">Ед.изм.</span>
              <input
                class="pbi-input matrix__unit"
                :value="position.unit"
                list="position-unit-options"
                placeholder="м3"
                title="Единица измерения показателя"
                @input="onUnitChange"
              />
              <input
                class="pbi-input matrix__measure"
                :value="position.measure"
                placeholder="Показатель (напр. Объем)"
                title="Подпись показателя (КЛ_Объем)"
                @input="setPositionField('measure', $event.target.value)"
              />
            </div>
            <datalist id="position-unit-options">
              <option v-for="unit in UNIT_OPTIONS" :key="unit" :value="unit" />
            </datalist>
          </div>
        </div>

        <!-- формула -->
        <div class="block">
          <div class="block__head">
            <span class="block__title">Формула количества</span>
            <span class="tiny muted">поля — в [квадратных скобках], проверяется при сохранении</span>
            <span class="pbi-card__spacer" />
            <span class="tiny muted">клик по полю в каталоге справа добавляет его в формулу</span>
          </div>

          <textarea
            class="pbi-input formula__text"
            rows="3"
            spellcheck="false"
            :value="position.formula"
            placeholder="[Pars.Объем]"
            @input="onFormulaInput"
          />

          <div class="formula__tools">
            <span class="tiny muted">функции:</span>
            <button
              v-for="fn in FORMULA_FUNCTIONS"
              :key="fn.name"
              type="button"
              class="pbi-chip formula__fn"
              :title="fn.hint"
              @click="insertFunction(fn.name)"
            >
              {{ fn.name }}
            </button>
          </div>

          <div v-if="fields.length" class="formula__fields">
            <span class="tiny muted">поля формулы:</span>
            <span v-for="field in fields" :key="field" class="pill mono" :title="field">{{ field }}</span>
          </div>
        </div>

        <!-- условия -->
        <div
          class="block"
          :class="{ 'block--drag': conditionsDropActive }"
          @dragenter="onConditionsDragEnter"
          @dragover="onConditionsDragOver"
          @dragleave="onConditionsDragLeave"
          @drop="onConditionsDrop"
        >
          <div class="block__head">
            <span class="block__title">Условия отбора</span>
            <span class="pbi-badge" :class="leaves ? 'pbi-badge--accent' : 'pbi-badge--bad'">{{ leaves }} усл.</span>
            <span class="tiny muted">элемент попадает во все подошедшие позиции</span>
            <span v-if="conditionsDropActive" class="conditions__drag-hint tiny">
              <Icon name="grip" :size="10" />
              отпустите поле на условии или группе
            </span>
          </div>

          <ConditionBuilder :node="position.conditions" :path="[]" :depth="0" />

          <p v-if="!leaves" class="conditions__hint tiny">
            <Icon name="info" :size="11" />
            Условия не заданы — позиция не сработает. Перетащите поле из «Полей Tangl» справа
            или нажмите «условие».
          </p>
        </div>

        <!-- поля Tangl для колонок «Элементы статьи» -->
        <div
          class="block"
          :class="{ 'block--drag': fieldsDropActive }"
          @dragenter="onFieldsDragEnter"
          @dragover="onFieldsDragOver"
          @dragleave="onFieldsDragLeave"
          @drop="onFieldsDrop"
        >
          <div class="block__head">
            <span class="block__title">Поля Tangl позиции</span>
            <span class="pbi-badge" :class="positionFields.length ? 'pbi-badge--accent' : 'pbi-badge--muted'">
              {{ positionFields.length }} пол.
            </span>
            <span class="tiny muted">колонки в «Элементах статьи», порядок = порядок колонок</span>
            <span class="pbi-card__spacer" />
            <span class="tiny muted">перетащите поле из каталога справа на нужное место</span>
          </div>

          <p v-if="!positionFields.length" class="fields__empty" :class="{ 'is-drop': fieldsDropActive }">
            Поля не выбраны — в таблице элементов будут только базовые колонки. Перетащите поле из каталога справа.
          </p>

          <ul v-else class="field-list">
            <li
              v-for="(field, index) in positionFields"
              :key="field.key"
              class="field-row"
              :class="{
                'is-dragging': draggingFieldKey === field.key,
                'is-drop-before': fieldsDropActive && fieldsDropIndex === index,
                'is-drop-after':
                  fieldsDropActive &&
                  fieldsDropIndex === positionFields.length &&
                  index === positionFields.length - 1,
              }"
              :data-field-key="field.key"
              :draggable="true"
              :title="`Перетащите, чтобы изменить порядок колонки «${field.label}»`"
              @dragstart="onFieldRowDragStart(field, $event)"
              @dragend="onFieldRowDragEnd"
            >
              <span class="field-row__grip" aria-hidden="true">
                <Icon name="grip" :size="10" />
              </span>
              <span class="field-row__index num">{{ index + 1 }}</span>
              <span class="field-row__main">
                <span class="field-row__line">
                  <span class="field-row__label ellipsis" :title="field.key">{{ field.label }}</span>
                  <span v-if="field.unit" class="field-row__unit">{{ field.unit }}</span>
                  <span v-if="field.kindLabel" class="kind">{{ field.kindLabel }}</span>
                </span>
                <span class="field-row__key mono tiny ellipsis" :title="field.key">{{ field.key }}</span>
              </span>
              <span class="field-row__actions">
                <button
                  type="button"
                  class="pbi-btn pbi-btn--xs pbi-btn--ghost"
                  :disabled="index === 0"
                  title="Выше"
                  @click="movePositionField(field.key, -1)"
                >
                  <Icon name="arrowUp" :size="10" />
                </button>
                <button
                  type="button"
                  class="pbi-btn pbi-btn--xs pbi-btn--ghost"
                  :disabled="index === positionFields.length - 1"
                  title="Ниже"
                  @click="movePositionField(field.key, 1)"
                >
                  <Icon name="arrowDown" :size="10" />
                </button>
                <button
                  type="button"
                  class="pbi-btn pbi-btn--xs pbi-btn--ghost field-row__remove"
                  title="Убрать поле из позиции"
                  @click="removePositionField(field.key)"
                >
                  <Icon name="close" :size="10" />
                </button>
              </span>
            </li>
          </ul>
        </div>

        <!-- связь и статистика -->
        <div class="block block--footer">
          <div class="footer__stats">
            <template v-if="stats">
              <span class="num semibold">{{ fmtInt(stats.matched) }}</span> эл.
              <span class="muted">·</span>
              <span class="num semibold">{{ fmtValue(stats.measureSum, 2) }}</span> {{ position.unit }}
              <span class="tiny muted">({{ stats.source }})</span>
            </template>
            <span v-else class="muted tiny">нет данных на версии — нажмите «Проверить»</span>
          </div>
          <span class="pbi-card__spacer" />
          <button type="button" class="pbi-btn pbi-btn--xs editor__remove" title="Удалить позицию" @click="onRemove">
            <Icon name="close" :size="10" />
            Удалить
          </button>
        </div>
      </div>
    </template>
  </section>
</template>

<style scoped>
.editor {
  flex: 1 1 auto;
  min-height: 0;
  overflow: hidden;
}

.editor__header {
  flex: none;
  gap: 6px;
  flex-wrap: wrap;
  row-gap: 4px;
}

.editor__title-block {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 1;
}

.editor__name {
  flex: 1;
  min-width: 120px;
  height: 24px;
  font-family: var(--pbi-font-semibold);
  font-size: var(--pbi-fs-body);
}

.editor__code {
  flex: none;
  width: 126px;
  height: 24px;
  font-size: var(--pbi-fs-label);
}

.editor__copy {
  flex: none;
  gap: 3px;
  padding: 0 6px;
  color: var(--pbi-accent-dark);
  border-color: rgba(17, 141, 255, 0.35);
  background: var(--pbi-accent-tint);
}

.editor__copy:hover {
  border-color: var(--pbi-accent);
  background: rgba(17, 141, 255, 0.16);
}

.editor__body {
  flex: 1;
  min-height: 0;
  overflow: auto;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 8px;
}

.block {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 7px 8px;
  border: 1px solid var(--pbi-border);
  border-radius: var(--pbi-radius-sm);
  background: var(--pbi-surface-alt);
}

.block__head {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.block__title {
  font-family: var(--pbi-font-semibold);
  font-size: var(--pbi-fs-header);
}

/* --- матрица --- */
.matrix {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.matrix__row {
  display: flex;
  align-items: center;
  gap: 5px;
}

.matrix__sheet {
  flex: 1;
  min-width: 0;
  height: 22px;
  font-size: var(--pbi-fs-label);
}

.matrix__lvl {
  flex: none;
  width: 40px;
  color: var(--pbi-fg-2);
}

.matrix__num {
  flex: none;
  width: 56px;
  height: 22px;
  font-size: var(--pbi-fs-label);
}

.matrix__label {
  flex: 1;
  min-width: 0;
  height: 22px;
  font-size: var(--pbi-fs-label);
}

.matrix__row--unit {
  margin-top: 3px;
}

.matrix__unit {
  flex: none;
  width: 80px;
  height: 22px;
  font-size: var(--pbi-fs-label);
}

.matrix__measure {
  flex: 1;
  min-width: 0;
  height: 22px;
  font-size: var(--pbi-fs-label);
}

/* --- формула --- */
.formula__text {
  width: 100%;
  min-height: 58px;
  resize: vertical;
  font-family: Consolas, 'Cascadia Mono', monospace;
  font-size: var(--pbi-fs-small);
  line-height: 1.4;
}

.formula__tools {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}

.formula__fn {
  height: 19px;
  padding: 0 6px;
  font-size: var(--pbi-fs-label);
  border-radius: 9px;
}

.formula__fields {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
  color: var(--pbi-fg-2);
}

.pill {
  font-size: var(--pbi-fs-label);
  color: var(--pbi-accent-dark);
  background: var(--pbi-accent-tint);
  border: 1px solid rgba(17, 141, 255, 0.3);
  border-radius: 9px;
  padding: 0 6px;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.conditions__hint {
  display: flex;
  align-items: flex-start;
  gap: 5px;
  margin: 0;
  color: var(--pbi-fg-2);
  line-height: 1.35;
}

.conditions__hint :deep(.pbi-icon) {
  margin-top: 1px;
  color: var(--pbi-accent);
  flex: none;
}

/* Блок-цель подсвечивается, пока из каталога тянут поле. */
.block--drag {
  border-color: var(--pbi-accent);
  box-shadow: inset 0 0 0 1px rgba(17, 141, 255, 0.22);
}

.conditions__drag-hint {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--pbi-accent-dark);
  font-family: var(--pbi-font-semibold);
}

.conditions__drag-hint :deep(.pbi-icon) {
  color: var(--pbi-accent-dark);
}

/* --- поля Tangl --- */
.fields__empty {
  padding: 8px;
  border: 1px dashed var(--pbi-border-strong);
  border-radius: var(--pbi-radius-sm);
  color: var(--pbi-fg-2);
  font-size: var(--pbi-fs-small);
  text-align: center;
}

.fields__empty.is-drop {
  border-color: var(--pbi-accent);
  background: var(--pbi-accent-tint);
  color: var(--pbi-accent-dark);
  font-family: var(--pbi-font-semibold);
}

.field-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.field-row {
  position: relative;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 3px 6px;
  border: 1px solid var(--pbi-border);
  border-radius: var(--pbi-radius-sm);
  background: var(--pbi-surface);
  cursor: grab;
  user-select: none;
}

/* Линия-указатель, куда встанет перетаскиваемое поле (без сдвига списка). */
.field-row.is-drop-before::before,
.field-row.is-drop-after::after {
  content: '';
  position: absolute;
  left: 2px;
  right: 2px;
  height: 2px;
  border-radius: 1px;
  background: var(--pbi-accent);
  box-shadow: 0 0 0 1px rgba(17, 141, 255, 0.22);
  pointer-events: none;
}

.field-row.is-drop-before::before {
  top: -2px;
}

.field-row.is-drop-after::after {
  bottom: -2px;
}

.field-row:active {
  cursor: grabbing;
}

.field-row:hover {
  border-color: var(--pbi-border-strong);
}

.field-row.is-dragging {
  opacity: 0.45;
  border-color: var(--pbi-accent);
  border-style: dashed;
}

.field-row__grip {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 10px;
  flex: none;
  color: var(--pbi-fg-3);
  opacity: 0.35;
}

.field-row:hover .field-row__grip {
  opacity: 0.8;
  color: var(--pbi-accent-dark);
}

.field-row__index {
  flex: none;
  width: 14px;
  font-size: var(--pbi-fs-label);
  color: var(--pbi-fg-3);
}

.field-row__main {
  display: flex;
  flex-direction: column;
  min-width: 0;
  flex: 1;
  gap: 0;
}

.field-row__line {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}

.field-row__label {
  font-size: var(--pbi-fs-body);
  font-weight: 600;
}

.field-row__unit {
  flex: none;
  font-size: var(--pbi-fs-label);
  color: var(--pbi-fg-2);
}

.field-row__key {
  color: var(--pbi-fg-3);
  max-width: 100%;
}

.field-row__actions {
  display: flex;
  align-items: center;
  gap: 0;
  flex: none;
}

.field-row__remove:hover {
  color: var(--pbi-bad);
}

.kind {
  flex: none;
  font-size: 9px;
  line-height: 12px;
  padding: 0 4px;
  border-radius: 3px;
  border: 1px solid var(--pbi-border);
  color: var(--pbi-fg-2);
  background: var(--pbi-bg);
  white-space: nowrap;
}

/* --- футер --- */
.block--footer {
  flex-direction: row;
  align-items: center;
  gap: 8px;
}

.footer__stats {
  display: flex;
  align-items: baseline;
  gap: 5px;
  font-size: var(--pbi-fs-small);
}

/* --- переключатель --- */
.switch {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-left: auto;
  cursor: pointer;
  user-select: none;
  font-size: var(--pbi-fs-small);
  color: var(--pbi-fg-2);
  white-space: nowrap;
}

.switch__input {
  position: absolute;
  opacity: 0;
  width: 0;
  height: 0;
}

.switch__track {
  position: relative;
  display: inline-block;
  width: 28px;
  height: 14px;
  border-radius: 7px;
  background: var(--pbi-border-strong);
  transition: background-color 0.12s ease;
  flex: none;
}

.switch__thumb {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: #ffffff;
  transition: transform 0.12s ease;
}

.switch.is-on .switch__track {
  background: var(--pbi-good);
}

.switch.is-on .switch__thumb {
  transform: translateX(14px);
}

.switch.is-on .switch__text {
  color: #137a2d;
  font-family: var(--pbi-font-semibold);
}

.mono {
  font-family: Consolas, 'Cascadia Mono', monospace;
}

.editor__remove:hover {
  color: var(--pbi-bad);
  border-color: rgba(214, 69, 84, 0.5);
}
</style>
