<script setup>
/**
 * Строка дерева каталога полей Tangl (рекурсивный компонент).
 *
 * Группа — сегмент пути (`Pars`, `Тип`, `Materials`…): раскрывается стрелкой и
 * показывает число полей в ветке, как счётчик параметров в панели свойств элемента.
 * Поле — лист: его можно перетащить в «Условия отбора» (dataTransfer с FIELD_DRAG_TYPE),
 * вставить в выбранное условие или добавить в колонки «Элементы статьи».
 */
import { computed } from 'vue'

import {
  insertFieldIntoCondition,
  insertFieldIntoFormula,
  positionsDerived,
  positionsState,
  setDraggingField,
} from '@/stores/positions'
import {
  BASE_COLUMN_KEYS,
  FIELD_DRAG_TYPE,
  FIELD_KIND_LABELS,
  FIELD_ROOT_HINTS,
} from '@/pages/positions/fieldUtils'
import Icon from '@/components/common/Icon.vue'

defineOptions({ name: 'CatalogTreeNode' })

const props = defineProps({
  node: { type: Object, required: true },
  depth: { type: Number, default: 0 },
  openPaths: { type: Set, default: () => new Set() },
})

const emit = defineEmits(['toggle'])

const selectedPosition = positionsDerived.selectedPosition
const fieldUsage = positionsDerived.fieldUsage

const isOpen = computed(() => props.node.isGroup && props.openPaths.has(props.node.id))
const childCount = computed(() => props.node.count || 0)
const usage = computed(() => fieldUsage.value.get(props.node.key) || 0)
const isBase = computed(() => BASE_COLUMN_KEYS.has(props.node.key))
const inFields = computed(() => Boolean(selectedPosition.value?.fields?.includes(props.node.key)))
const rootHint = computed(() => (props.depth === 0 ? FIELD_ROOT_HINTS[props.node.label] || '' : ''))
const pathText = computed(() => (props.node.path || []).join(' / '))
const dragTitle = computed(
  () =>
    `${props.node.key}\nПеретащите в «Условия отбора» или «Поля Tangl позиции» на нужное место; ` +
    'клик — вставка в формулу',
)

function toggle() {
  if (props.node.isGroup) emit('toggle', props.node)
}

function onDragStart(event) {
  if (props.node.isGroup) return
  const key = props.node.key
  try {
    event.dataTransfer?.setData(FIELD_DRAG_TYPE, key)
    event.dataTransfer?.setData('text/plain', key)
    if (event.dataTransfer) event.dataTransfer.effectAllowed = 'copy'
  } catch {
    /* некоторые браузеры запрещают запись в dataTransfer */
  }
  setDraggingField(key)
}

function onDragEnd() {
  setDraggingField('')
}

function onFormula(event) {
  if (event?.target?.closest?.('button')) return
  insertFieldIntoFormula(props.node.key)
}

function onCondition() {
  insertFieldIntoCondition(props.node.key)
}
</script>

<template>
  <div v-if="node.isGroup" class="cat-node">
    <div
      class="cat-group"
      :class="{ 'is-open': isOpen }"
      role="treeitem"
      :aria-expanded="isOpen"
      :aria-level="depth + 1"
      tabindex="0"
      :title="pathText"
      @click="toggle"
      @keydown.enter.prevent="toggle"
      @keydown.space.prevent="toggle"
    >
      <span class="cat-group__caret" aria-hidden="true">
        <Icon name="chevronRight" :size="9" class="cat-group__caret-icon" />
      </span>
      <span class="cat-group__line">
        <span class="cat-group__label ellipsis">{{ node.label }}</span>
        <span v-if="rootHint" class="cat-group__hint">{{ rootHint }}</span>
      </span>
      <span class="cat-group__count" :title="`Полей в ветке: ${childCount}`">{{ childCount }}</span>
    </div>

    <div v-if="isOpen" class="cat-children" role="group">
      <CatalogTreeNode
        v-for="child in node.children"
        :key="child.id"
        :node="child"
        :depth="depth + 1"
        :open-paths="openPaths"
        @toggle="emit('toggle', $event)"
      />
    </div>
  </div>

  <div
    v-else
    class="cat-leaf"
    :class="{ 'is-in-fields': inFields, 'is-dragging': node.key === positionsState.dragFieldKey }"
    :draggable="true"
    role="button"
    tabindex="0"
    :title="dragTitle"
    @click="onFormula"
    @keydown.enter.prevent="onFormula"
    @dragstart="onDragStart"
    @dragend="onDragEnd"
  >
    <span class="cat-leaf__grip" aria-hidden="true">
      <Icon name="grip" :size="10" />
    </span>
    <span class="cat-leaf__main">
      <span class="cat-leaf__line">
        <span class="cat-leaf__label ellipsis">{{ node.label }}</span>
        <span v-if="node.unit" class="cat-leaf__unit">{{ node.unit }}</span>
        <span v-if="isBase" class="cat-leaf__base" title="Базовое поле — приходит всегда, в колонках не нужно">база</span>
        <span v-if="inFields" class="cat-leaf__in-fields" title="Поле уже в колонках «Элементы статьи»">в полях</span>
        <span v-if="usage" class="cat-leaf__used" :title="`Поле используется в ${usage} позициях`">×{{ usage }}</span>
      </span>
      <span class="cat-leaf__key mono ellipsis">{{ node.key }}</span>
    </span>
    <span class="cat-leaf__kind" :class="`cat-leaf__kind--${node.kind}`">{{ FIELD_KIND_LABELS[node.kind] }}</span>
    <span class="cat-leaf__actions">
      <button
        type="button"
        class="pbi-btn pbi-btn--xs pbi-btn--ghost cat-leaf__action"
        :disabled="!selectedPosition"
        :title="positionsState.conditionTarget
          ? 'Вставить поле в выбранное условие'
          : 'Сначала выберите условие или просто перетащите поле в «Условия отбора»'"
        aria-label="Вставить поле в выбранное условие"
        @click.stop="onCondition"
      >
        <Icon name="filter" :size="10" />
      </button>
    </span>
  </div>
</template>

<style scoped>
.cat-node {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

/* --- группа (сегмент пути) --- */
.cat-group {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  margin: 1px 2px 1px 0;
  padding: 3px 6px;
  border: 1px solid var(--pbi-border);
  border-radius: var(--pbi-radius-sm);
  background: var(--pbi-surface-alt);
  color: var(--pbi-fg-2);
  font-family: var(--pbi-font-semibold);
  /* Параметр с дочерними элементами — на 2 кегля крупнее листа (10 → 12): заголовок ветки. */
  font-size: calc(var(--pbi-fs-label) + 2px);
  cursor: pointer;
  user-select: none;
}

.cat-group:hover {
  border-color: var(--pbi-border-strong);
  color: var(--pbi-fg);
}

.cat-group:focus-visible {
  outline: 1px solid var(--pbi-accent);
  outline-offset: -1px;
}

.cat-group__caret {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 12px;
  height: 14px;
  flex: none;
}

.cat-group__caret-icon {
  transition: transform 0.12s ease;
}

.cat-group.is-open .cat-group__caret-icon {
  transform: rotate(90deg);
}

.cat-group__line {
  display: flex;
  align-items: baseline;
  gap: 5px;
  min-width: 0;
  flex: 1;
}

.cat-group__label {
  color: var(--pbi-fg);
  font-family: var(--pbi-font-semibold);
}

.cat-group__hint {
  flex: none;
  color: var(--pbi-fg-3);
  font-family: var(--pbi-font);
  font-weight: 400;
  font-size: 9px;
  white-space: nowrap;
}

.cat-group__count {
  flex: none;
  min-width: 18px;
  padding: 0 4px;
  border: 1px solid var(--pbi-border);
  border-radius: 9px;
  background: var(--pbi-surface);
  color: var(--pbi-fg-3);
  font-family: var(--pbi-font);
  font-weight: 400;
  font-size: 9px;
  text-align: center;
}

.cat-children {
  display: flex;
  flex-direction: column;
  min-width: 0;
  margin-left: 10px;
  padding-left: 2px;
  border-left: 1px solid var(--pbi-border);
}

/* --- поле (лист) --- */
.cat-leaf {
  display: flex;
  align-items: center;
  gap: 3px;
  min-width: 0;
  padding: 2px 5px;
  border: 1px solid transparent;
  border-radius: var(--pbi-radius-sm);
  cursor: grab;
  user-select: none;
}

.cat-leaf:hover {
  background: var(--pbi-bg);
}

.cat-leaf:active {
  cursor: grabbing;
}

.cat-leaf:focus-visible {
  outline: 1px solid var(--pbi-accent);
  outline-offset: -1px;
}

.cat-leaf.is-in-fields {
  border-color: rgba(17, 141, 255, 0.28);
  background: var(--pbi-accent-tint);
}

.cat-leaf.is-dragging {
  opacity: 0.45;
  border-color: var(--pbi-accent);
  border-style: dashed;
}

.cat-leaf__grip {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 10px;
  flex: none;
  color: var(--pbi-fg-3);
  opacity: 0.35;
}

.cat-leaf:hover .cat-leaf__grip {
  opacity: 0.8;
  color: var(--pbi-accent-dark);
}

.cat-leaf__main {
  display: flex;
  flex-direction: column;
  min-width: 0;
  flex: 1;
}

.cat-leaf__line {
  display: flex;
  align-items: baseline;
  gap: 4px;
  min-width: 0;
}

.cat-leaf__label {
  font-size: var(--pbi-fs-small);
}

.cat-leaf__unit {
  flex: none;
  font-size: var(--pbi-fs-label);
  color: var(--pbi-fg-2);
}

.cat-leaf__base {
  flex: none;
  font-size: 9px;
  line-height: 12px;
  color: #0b5fae;
  background: var(--pbi-accent-tint);
  border-radius: 3px;
  padding: 0 3px;
}

.cat-leaf__used {
  flex: none;
  font-size: 9px;
  line-height: 12px;
  color: var(--pbi-fg-2);
  border: 1px solid var(--pbi-border);
  border-radius: 3px;
  padding: 0 3px;
}

.cat-leaf__in-fields {
  flex: none;
  font-size: 9px;
  line-height: 12px;
  color: var(--pbi-accent-dark);
  border: 1px solid rgba(17, 141, 255, 0.35);
  border-radius: 3px;
  background: var(--pbi-accent-tint);
  padding: 0 3px;
}

.cat-leaf__key {
  min-width: 0;
  max-width: 100%;
  color: var(--pbi-fg-3);
}

.cat-leaf__kind {
  flex: none;
  font-size: 9px;
  line-height: 13px;
  padding: 0 3px;
  border: 1px solid var(--pbi-border);
  border-radius: 3px;
  color: var(--pbi-fg-2);
  background: var(--pbi-bg);
  white-space: nowrap;
}

.cat-leaf__kind--type {
  color: #6b007b;
  border-color: rgba(107, 0, 123, 0.3);
  background: rgba(107, 0, 123, 0.07);
}

.cat-leaf__kind--material {
  color: #197278;
  border-color: rgba(25, 114, 120, 0.3);
  background: rgba(25, 114, 120, 0.07);
}

.cat-leaf__kind--bounding {
  color: #e66c37;
  border-color: rgba(230, 108, 55, 0.35);
  background: rgba(230, 108, 55, 0.08);
}

.cat-leaf__actions {
  display: flex;
  align-items: center;
  gap: 0;
  flex: none;
  opacity: 0;
  transition: opacity 0.12s ease;
}

.cat-leaf:hover .cat-leaf__actions,
.cat-leaf:focus-within .cat-leaf__actions {
  opacity: 1;
}

.cat-leaf__action {
  width: 18px;
  height: 18px;
  padding: 0;
}

.cat-leaf__action:disabled {
  opacity: 0.3;
}

.mono {
  font-family: Consolas, 'Cascadia Mono', monospace;
}
</style>
