<script setup>
/**
 * Одна строка дерева параметров (рекурсивный компонент).
 *
 * Группа — объект из ответа Tangl (`Pars`, `Тип`, `Boundings`…): рисуется со стрелкой,
 * по клику раскрывается/сворачивается. Значение — строка «ключ = значение».
 * Набор раскрытых путей приходит сверху одним Set'ом (`openPaths`), состояние живёт в панели.
 */
import { computed } from 'vue'
import ViewerIcon from './ViewerIcon.vue'

const props = defineProps({
  node: { type: Object, required: true },
  depth: { type: Number, default: 0 },
  openPaths: { type: Set, default: () => new Set() },
})

const emit = defineEmits(['toggle'])

const isOpen = computed(() => props.node.isGroup && props.openPaths.has(props.node.path))
const childCount = computed(() => (props.node.children ? props.node.children.length : 0))
const caretLabel = computed(() => (isOpen.value ? 'Свернуть параметры' : 'Раскрыть параметры'))

function toggle() {
  if (!props.node.isGroup) return
  emit('toggle', props.node)
}
</script>

<template>
  <div
    class="props-node"
    role="treeitem"
    :aria-expanded="node.isGroup ? isOpen : undefined"
    :aria-level="depth + 1"
    :tabindex="node.isGroup ? 0 : undefined"
    @keydown.enter.prevent="toggle"
    @keydown.space.prevent="toggle"
  >
    <div
      class="props-row"
      :class="{
        'props-row--group': node.isGroup,
        'props-row--leaf': !node.isGroup,
        'is-open': isOpen,
      }"
      :style="{ '--props-depth': depth }"
      @click.stop="toggle"
    >
      <span v-if="node.isGroup" class="props-row__caret" :title="caretLabel" aria-hidden="true">
        <ViewerIcon name="chevron-right" :size="9" class="props-row__caret-icon" />
      </span>
      <span v-else class="props-row__caret props-row__caret--spacer" aria-hidden="true" />

      <span class="props-row__line">
        <span class="props-row__name" :title="node.label">{{ node.label }}</span>
        <template v-if="node.isGroup">
          <span class="props-row__count" :title="`Параметров внутри: ${childCount}`">({{ childCount }})</span>
          <template v-if="node.value">
            <span class="props-row__eq" aria-hidden="true">=</span>
            <span class="props-row__value" :title="node.value">{{ node.value }}</span>
          </template>
        </template>
        <template v-else>
          <span class="props-row__eq" aria-hidden="true">=</span>
          <span class="props-row__value" :title="node.value">{{ node.value }}</span>
        </template>
      </span>
    </div>

    <div v-if="isOpen" class="props-node__children" role="group">
      <ViewerPropertyNode
        v-for="child in node.children"
        :key="child.path"
        :node="child"
        :depth="depth + 1"
        :open-paths="openPaths"
        @toggle="emit('toggle', $event)"
      />
    </div>
  </div>
</template>

<style scoped>
/* Строка: слева стрелка (у групп) и колонка «ключ = значение».
   Отступ даёт не padding, а вложенность контейнеров — так вертикальные линии дерева
   стоят ровно под стрелкой родителя. */
.props-row {
  position: relative;
  display: grid;
  grid-template-columns: 13px minmax(0, 1fr);
  gap: 0 2px;
  align-items: start;
  padding: 2px 6px 2px 3px;
  line-height: 1.4;
  color: var(--pbi-fg, #252423);
  /* v2.2: все параметры — чёрные и жирные; v2.3: значение параметра — серое */
  font-weight: 600;
  cursor: default;
}

/* Параметры, у которых есть дочерние, — в серой обводке. */
.props-row--group {
  margin: 1px 4px 1px 0;
  border: 1px solid #d2d0ce;
  border-radius: var(--pbi-radius-sm, 2px);
  background: var(--pbi-surface-alt, #faf9f8);
  cursor: pointer;
}

.props-row:hover {
  background: #f3f2f1;
}

.props-node__children {
  margin-left: 10px;
  padding-left: 2px;
  border-left: 1px solid #d2d0ce;
}

.props-node:focus-visible > .props-row {
  outline: 1px solid var(--pbi-accent, #118dff);
  outline-offset: -1px;
}

.props-row__caret {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 13px;
  height: 15px;
  color: var(--pbi-fg-2, #605e5c);
  flex: 0 0 auto;
}

.props-row__caret-icon {
  transition: transform 0.12s ease;
}

.props-row.is-open .props-row__caret-icon {
  transform: rotate(90deg);
}

.props-row__line {
  display: flex;
  flex-wrap: nowrap;
  align-items: baseline;
  gap: 0 4px;
  min-width: 0;
}

.props-row__name {
  flex: 0 1 auto;
  min-width: 0;
  max-width: 68%;
  color: var(--pbi-fg, #252423);
  font-weight: 600;
  overflow-wrap: anywhere;
}

.props-row__eq {
  flex: 0 0 auto;
  color: var(--pbi-fg-2, #605e5c);
  font-weight: 400;
}

.props-row__value {
  flex: 1 1 0;
  min-width: 0;
  /* v2.3: значение — серое (как разделитель «=»), имя параметра остаётся чёрным жирным */
  color: var(--pbi-fg-2, #605e5c);
  font-weight: 600;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}

.props-row__count {
  flex: 0 0 auto;
  color: var(--pbi-fg-2, #605e5c);
  font-size: 11px;
  font-weight: 400;
  font-variant-numeric: tabular-nums;
}
</style>
