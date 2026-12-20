<script setup>
/**
 * Редактор дерева условий позиции: группы И / ИЛИ / НЕ и листья
 * (поле Tangl + оператор + значение). Компонент рекурсивный.
 */
import { computed, ref, watch } from 'vue'

import {
  addCondition,
  addConditionWithField,
  addGroup,
  positionsState,
  removeNode,
  setConditionTarget,
  setGroupOp,
  setLeafField,
  setLeafOperator,
  setLeafValue,
} from '@/stores/positions'
import { GROUP_LABELS, OPERATORS, operatorKind } from '@/pages/positions/positionUtils'
import { FIELD_DRAG_TYPE } from '@/pages/positions/fieldUtils'
import Icon from '@/components/common/Icon.vue'

defineOptions({ name: 'ConditionBuilder' })

const props = defineProps({
  node: { type: Object, required: true },
  path: { type: Array, default: () => [] },
  depth: { type: Number, default: 0 },
})

const isGroup = computed(() => Array.isArray(props.node.children))
const isNot = computed(() => props.node?.op === 'not')
const leafCount = computed(() => {
  const count = (node) => {
    if (Array.isArray(node?.children)) return node.children.reduce((sum, child) => sum + count(child), 0)
    return node?.field ? 1 : 0
  }
  return count(props.node)
})

const kind = computed(() => operatorKind(props.node?.operator))
const operatorHint = computed(() => OPERATORS.find((item) => item.id === props.node?.operator))

const textValue = computed({
  get: () => (props.node?.value === null || props.node?.value === undefined ? '' : String(props.node.value)),
  set: (value) => setLeafValue(props.path, value),
})

const listValue = computed({
  get: () => (Array.isArray(props.node?.value) ? props.node.value.join(', ') : ''),
  set: (value) =>
    setLeafValue(
      props.path,
      String(value)
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean),
    ),
})

const numberValue = computed({
  get: () => (props.node?.value === null || props.node?.value === undefined ? '' : props.node.value),
  set: (value) => setLeafValue(props.path, value === '' ? null : Number(value)),
})

function rangePart(index) {
  return computed({
    get: () => {
      if (!Array.isArray(props.node?.value)) return ''
      const value = props.node.value[index]
      return value === null || value === undefined ? '' : value
    },
    set: (value) => {
      const current = Array.isArray(props.node.value) ? [...props.node.value] : [null, null]
      current[index] = value === '' ? null : Number(value)
      setLeafValue(props.path, current)
    },
  })
}

const rangeLo = rangePart(0)
const rangeHi = rangePart(1)

function onOperatorChange(event) {
  setLeafOperator(props.path, event.target.value)
}

function onFieldInput(event) {
  setLeafField(props.path, event.target.value)
}

function focusField() {
  setConditionTarget(props.path)
}

/* --- drag & drop из дерева «Поля Tangl» ----------------------------- */

const groupDropActive = ref(false)
const leafDropActive = ref(false)
let groupEnterDepth = 0
let leafEnterDepth = 0

function isFieldDrag(event) {
  const types = event?.dataTransfer?.types
  if (!types) return false
  for (const type of types) if (type === FIELD_DRAG_TYPE) return true
  return false
}

function fieldKeyOf(event) {
  try {
    return event?.dataTransfer?.getData(FIELD_DRAG_TYPE) || ''
  } catch {
    return ''
  }
}

function resetDropState() {
  groupEnterDepth = 0
  groupDropActive.value = false
  leafEnterDepth = 0
  leafDropActive.value = false
}

function onGroupDragEnter(event) {
  if (!isFieldDrag(event)) return
  event.preventDefault()
  groupEnterDepth += 1
  groupDropActive.value = true
}

function onGroupDragOver(event) {
  if (!isFieldDrag(event)) return
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
}

function onGroupDragLeave(event) {
  if (!isFieldDrag(event)) return
  groupEnterDepth = Math.max(0, groupEnterDepth - 1)
  if (!groupEnterDepth) groupDropActive.value = false
}

function onGroupDrop(event) {
  if (!isFieldDrag(event)) return
  event.preventDefault()
  const handledByLeaf = Boolean(event.__tangFieldHandled)
  groupEnterDepth = 0
  groupDropActive.value = false
  if (handledByLeaf) return
  const key = fieldKeyOf(event)
  if (!key) return
  event.__tangFieldHandled = true
  addConditionWithField(key, props.path)
}

function onLeafDragEnter(event) {
  if (!isFieldDrag(event)) return
  event.preventDefault()
  leafEnterDepth += 1
  leafDropActive.value = true
}

function onLeafDragOver(event) {
  if (!isFieldDrag(event)) return
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
}

function onLeafDragLeave(event) {
  if (!isFieldDrag(event)) return
  leafEnterDepth = Math.max(0, leafEnterDepth - 1)
  if (!leafEnterDepth) leafDropActive.value = false
}

function onLeafDrop(event) {
  if (!isFieldDrag(event)) return
  event.preventDefault()
  const key = fieldKeyOf(event)
  leafEnterDepth = 0
  leafDropActive.value = false
  if (!key) return
  /* событие всплывает в группу — помечаем, чтобы там не добавилось второе условие */
  event.__tangFieldHandled = true
  setLeafField(props.path, key)
  setConditionTarget(props.path)
}

/* Отмена перетаскивания / окончание drag в каталоге снимает подсветку. */
watch(
  () => positionsState.dragFieldKey,
  (key) => {
    if (!key) resetDropState()
  },
)
</script>

<template>
  <div
    v-if="isGroup"
    class="cb-group"
    :class="[
      `cb-group--${node.op}`,
      { 'cb-group--nested': depth > 0, 'is-drop': groupDropActive },
    ]"
    @dragenter="onGroupDragEnter"
    @dragover="onGroupDragOver"
    @dragleave="onGroupDragLeave"
    @drop="onGroupDrop"
  >
    <div class="cb-group__head">
      <select
        class="pbi-select cb-group__op"
        :value="node.op"
        :title="GROUP_LABELS[node.op]"
        @change="setGroupOp(path, $event.target.value)"
      >
        <option value="and">И — все</option>
        <option value="or">ИЛИ — любое</option>
        <option value="not">НЕ</option>
      </select>
      <span class="cb-group__count tiny" :title="`Листовых условий: ${leafCount}`">{{ leafCount }}</span>
      <span class="pbi-card__spacer" />
      <button
        v-if="!isNot"
        type="button"
        class="pbi-btn pbi-btn--xs cb-group__btn"
        title="Добавить условие в группу"
        @click="addCondition(path)"
      >
        <Icon name="plus" :size="10" /> условие
      </button>
      <button
        v-if="!isNot"
        type="button"
        class="pbi-btn pbi-btn--xs cb-group__btn"
        title="Добавить вложенную группу ИЛИ"
        @click="addGroup(path, 'or')"
      >
        <Icon name="plus" :size="10" /> группа
      </button>
      <button
        v-if="path.length"
        type="button"
        class="pbi-btn pbi-btn--xs pbi-btn--ghost cb-group__remove"
        title="Удалить группу"
        @click="removeNode(path)"
      >
        <Icon name="close" :size="10" />
      </button>
    </div>

    <div class="cb-group__body">
      <ConditionBuilder
        v-for="(child, index) in node.children"
        :key="index"
        :node="child"
        :path="[...path, index]"
        :depth="depth + 1"
      />
      <div v-if="!node.children.length" class="cb-empty tiny" :class="{ 'is-drop': groupDropActive }">
        Группа пуста — позиция не сработает. Перетащите поле из каталога или добавьте условие.
      </div>
    </div>
  </div>

  <div
    v-else
    class="cb-leaf"
    :class="{ 'is-drop': leafDropActive }"
    @dragenter="onLeafDragEnter"
    @dragover="onLeafDragOver"
    @dragleave="onLeafDragLeave"
    @drop="onLeafDrop"
  >
    <input
      class="pbi-input cb-leaf__field"
      :value="node.field"
      list="position-field-list"
      placeholder="Поле Tangl, например Pars.Тип.Pars['Код по классификатору']"
      title="Поле Tangl: выберите из каталога справа, перетащите или вставьте целиком"
      @input="onFieldInput"
      @focus="focusField"
    />
    <select class="pbi-select cb-leaf__op" :value="node.operator" :title="operatorHint?.label" @change="onOperatorChange">
      <option v-for="item in OPERATORS" :key="item.id" :value="item.id">{{ item.label }}</option>
    </select>

    <template v-if="kind === 'list'">
      <input
        v-model="listValue"
        class="pbi-input cb-leaf__value"
        placeholder="значения через запятую"
        title="Список значений через запятую; сравнение числовое, если обе стороны числа"
        @focus="focusField"
      />
    </template>
    <template v-else-if="kind === 'range'">
      <input
        v-model="rangeLo"
        type="number"
        class="pbi-input cb-leaf__num"
        placeholder="от"
        @focus="focusField"
      />
      <span class="cb-leaf__dash">…</span>
      <input
        v-model="rangeHi"
        type="number"
        class="pbi-input cb-leaf__num"
        placeholder="до"
        @focus="focusField"
      />
    </template>
    <template v-else-if="kind === 'number'">
      <input
        v-model="numberValue"
        type="number"
        class="pbi-input cb-leaf__value"
        placeholder="число"
        @focus="focusField"
      />
    </template>
    <template v-else>
      <input
        v-model="textValue"
        class="pbi-input cb-leaf__value"
        placeholder="значение"
        @focus="focusField"
      />
    </template>

    <button
      type="button"
      class="pbi-btn pbi-btn--xs pbi-btn--ghost cb-leaf__remove"
      title="Удалить условие"
      @click="removeNode(path)"
    >
      <Icon name="close" :size="10" />
    </button>
  </div>
</template>

<style scoped>
.cb-group {
  display: flex;
  flex-direction: column;
  gap: 3px;
  border: 1px solid var(--pbi-border);
  border-left: 3px solid var(--pbi-accent);
  border-radius: var(--pbi-radius-sm);
  padding: 3px 5px;
  background: var(--pbi-surface);
}

.cb-group--or {
  border-left-color: #c98a00;
}

.cb-group--not {
  border-left-color: var(--pbi-bad);
}

.cb-group--nested {
  background: var(--pbi-surface-alt);
}

/* Цель drag & drop из каталога: поле попадёт новым условием в эту группу. */
.cb-group.is-drop {
  border-color: var(--pbi-accent);
  border-left-color: var(--pbi-accent);
  background: var(--pbi-accent-tint);
  box-shadow: inset 0 0 0 1px rgba(17, 141, 255, 0.25);
}

.cb-group__head {
  display: flex;
  align-items: center;
  gap: 4px;
}

.cb-group__op {
  height: 22px;
  font-size: var(--pbi-fs-small);
  width: 104px;
  flex: none;
}

.cb-group__count {
  flex: none;
  color: var(--pbi-fg-2);
  border: 1px solid var(--pbi-border);
  border-radius: 9px;
  padding: 0 5px;
}

.cb-group__btn {
  gap: 3px;
  padding: 0 5px;
}

.cb-group__remove:hover {
  color: var(--pbi-bad);
}

.cb-group__body {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding-left: 8px;
}

.cb-empty {
  color: var(--pbi-fg-2);
  padding: 3px;
}

.cb-empty.is-drop {
  color: var(--pbi-accent-dark);
  font-weight: 600;
}

.cb-leaf {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 2px 3px;
  border: 1px solid var(--pbi-border);
  border-radius: var(--pbi-radius-sm);
  background: var(--pbi-surface);
}

.cb-leaf.is-drop {
  border-color: var(--pbi-accent);
  background: var(--pbi-accent-tint);
  box-shadow: inset 0 0 0 1px rgba(17, 141, 255, 0.25);
}

.cb-leaf.is-drop .cb-leaf__field {
  border-color: var(--pbi-accent);
}

.cb-leaf__field {
  flex: 1.4;
  min-width: 110px;
  height: 22px;
  font-size: var(--pbi-fs-label);
}

.cb-leaf__op {
  flex: none;
  width: 132px;
  height: 22px;
  font-size: var(--pbi-fs-label);
}

.cb-leaf__value {
  flex: 1;
  min-width: 70px;
  height: 22px;
  font-size: var(--pbi-fs-label);
}

.cb-leaf__num {
  width: 64px;
  flex: none;
  height: 22px;
  font-size: var(--pbi-fs-label);
}

.cb-leaf__dash {
  color: var(--pbi-fg-2);
  flex: none;
}

.cb-leaf__remove {
  flex: none;
}

.cb-leaf__remove:hover {
  color: var(--pbi-bad);
}
</style>
