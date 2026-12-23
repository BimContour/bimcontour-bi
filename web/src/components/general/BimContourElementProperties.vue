<script setup>
import { computed, ref, watch } from 'vue'

import { api } from '@/api'
import Icon from '@/components/common/Icon.vue'
import ViewerPropertyNode from '@/components/tangl-viewer/ViewerPropertyNode.vue'
import { collectGroupPaths, filterPropertyTree } from '@/components/tangl-viewer/viewer-properties.js'
import { buildBimContourPropertyTree } from './bimcontour-properties.js'

/*
 * Свойства выделенного элемента BimContour. Данные читаются по требованию из
 * BimContour Storage через BI (/api/viewer/bimcontour/element) по ElNum или GUID.
 * Плоские ключи Pars.* / Pars.Тип.Pars.* / Pars.Профиль.Pars.* собираются в
 * раскрывающееся дерево: параметры-объекты показывают свои дочерние параметры.
 */
const props = defineProps({
  /** Выделение: [{ modelVersionId?, elNum?, guid? }] или список ElNum. */
  selection: { type: Array, default: () => [] },
  /** Версия по умолчанию, если в выделении нет modelVersionId. */
  fallbackVersionId: { type: String, default: '' },
  /** Panel inside a separate block with a collapse button in its own header. */
  embedded: { type: Boolean, default: false },
})
const emit = defineEmits(['collapse'])

const element = ref(null)
const loading = ref(false)
const error = ref('')
const search = ref('')
const focusedIndex = ref(0)
const expanded = ref(new Set())
const collapsed = ref(new Set())
let requestSeq = 0

const items = computed(() => (Array.isArray(props.selection) ? props.selection : [])
  .map((entry) => {
    if (entry && typeof entry === 'object') {
      const elNum = entry.elNum === undefined || entry.elNum === null || entry.elNum === ''
        ? null
        : Number(entry.elNum)
      return {
        modelVersionId: entry.modelVersionId || props.fallbackVersionId || '',
        elNum: Number.isFinite(elNum) ? elNum : null,
        guid: entry.guid || '',
      }
    }
    const elNum = Number(entry)
    return { modelVersionId: props.fallbackVersionId || '', elNum: Number.isFinite(elNum) ? elNum : null, guid: '' }
  })
  .filter((entry) => entry.elNum !== null || entry.guid))

const focusedItem = computed(() => items.value[Math.min(focusedIndex.value, items.value.length - 1)] || null)
const loadKey = computed(() => JSON.stringify([items.value, props.fallbackVersionId]))
const tree = computed(() => buildBimContourPropertyTree(element.value?.properties || {}))
const filtered = computed(() => filterPropertyTree(tree.value, search.value))
const searching = computed(() => filtered.value.active)
const totalCount = computed(() => tree.value.leaves)
const matchedCount = computed(() => (searching.value ? filtered.value.matches : totalCount.value))
const hasGroups = computed(() => tree.value.groups.length > 0)

/** Раскрыто то, что пользователь открыл вручную, плюс ветки, найденные поиском. */
const openPaths = computed(() => {
  const paths = new Set(expanded.value)
  for (const path of filtered.value.openPaths) paths.add(path)
  for (const path of collapsed.value) paths.delete(path)
  return paths
})

watch(tree, (value) => {
  // Корневые разделы видны сразу; вложенные параметры-объекты раскрывает пользователь.
  // Поиск раскрывает нужные ветки автоматически.
  expanded.value = new Set(value.roots.filter((node) => node.isGroup).map((node) => node.path))
  collapsed.value = new Set()
})
watch(search, () => { collapsed.value = new Set() })

function toggleNode(node) {
  if (!node?.isGroup) return
  const isOpen = openPaths.value.has(node.path)
  const nextExpanded = new Set(expanded.value)
  const nextCollapsed = new Set(collapsed.value)
  if (isOpen) {
    nextExpanded.delete(node.path)
    nextCollapsed.add(node.path)
  } else {
    nextExpanded.add(node.path)
    nextCollapsed.delete(node.path)
  }
  expanded.value = nextExpanded
  collapsed.value = nextCollapsed
}

function expandAll() {
  expanded.value = new Set(tree.value.groups)
  collapsed.value = new Set()
}

function collapseAll() {
  expanded.value = new Set()
  collapsed.value = new Set(collectGroupPaths(filtered.value.roots))
}

async function loadElement() {
  const seq = ++requestSeq
  const target = focusedItem.value
  error.value = ''
  element.value = null
  search.value = ''
  if (!target || !target.modelVersionId) {
    loading.value = false
    return
  }
  loading.value = true
  try {
    const result = await api.bimcontourElement({
      versionId: target.modelVersionId,
      guid: target.elNum === null ? target.guid : undefined,
      elNum: target.elNum !== null ? target.elNum : undefined,
    })
    if (seq !== requestSeq) return
    element.value = result
  } catch (cause) {
    if (seq !== requestSeq) return
    error.value = cause?.message || 'Не удалось загрузить свойства элемента'
  } finally {
    if (seq === requestSeq) loading.value = false
  }
}

watch(loadKey, () => {
  if (focusedIndex.value >= items.value.length) focusedIndex.value = 0
  loadElement()
}, { immediate: true })

function focusItem(index) {
  focusedIndex.value = index
  loadElement()
}
</script>

<template>
  <aside class="bc-props" :class="{ 'is-embedded': embedded }">
    <header class="bc-props__header">
      <Icon name="list" :size="13" />
      <span class="bc-props__title">Свойства элемента</span>
      <div class="bc-props__header-actions">
        <span v-if="element" class="pbi-badge pbi-badge--muted">{{ totalCount }}</span>
        <button
          v-if="embedded"
          type="button"
          class="bc-props__collapse"
          title="Свернуть блок свойств к ближайшей границе экрана"
          aria-label="Свернуть свойства элемента"
          data-collapsible-trigger
          @click="emit('collapse')"
        >
          <Icon name="chevronRight" :size="14" />
        </button>
      </div>
    </header>

    <div v-if="!items.length" class="bc-props__hint">
      <Icon name="info" :size="22" />
      <div>
        <strong>Элемент не выбран</strong>
        <p>Кликните по элементу в 3D-модели — здесь появятся его параметры экземпляра и типа, материалы и границы. Ctrl/Shift+клик добавляет элементы к выделению.</p>
      </div>
    </div>

    <template v-else>
      <div v-if="items.length > 1" class="bc-props__tabs" role="tablist" aria-label="Выбранные элементы">
        <button
          v-for="(item, index) in items"
          :key="`${item.modelVersionId}:${item.elNum ?? item.guid}`"
          type="button"
          class="bc-props__tab"
          :class="{ 'is-active': index === focusedIndex }"
          role="tab"
          :aria-selected="index === focusedIndex"
          @click="focusItem(index)"
        >
          {{ item.elNum !== null ? `Эл. ${item.elNum}` : 'Элемент' }}
        </button>
      </div>

      <div v-if="loading" class="bc-props__hint bc-props__hint--compact">
        <span class="pbi-spinner pbi-spinner--sm" /> Загрузка свойств…
      </div>
      <div v-else-if="error" class="bc-props__hint bc-props__hint--compact bc-props__hint--error">
        <Icon name="warning" :size="15" />
        <span>{{ error }}</span>
        <button type="button" class="pbi-btn pbi-btn--xs" @click="loadElement">Повторить</button>
      </div>
      <template v-else-if="element">
        <div class="bc-props__summary">
          <div class="bc-props__name" :title="element.name || element.type">
            {{ element.name || element.type || 'Элемент без имени' }}
          </div>
          <div class="bc-props__meta">
            <span class="pbi-badge pbi-badge--accent" :title="element.category">{{ element.category || 'Без категории' }}</span>
            <span>ElNum {{ element.elNum }}</span>
            <span>Revit ID {{ element.revitId || '—' }}</span>
          </div>
          <div v-if="element.type && element.type !== element.name" class="bc-props__type" :title="element.type">
            Тип: {{ element.type }}
          </div>
        </div>

        <div class="bc-props__search">
          <Icon name="search" :size="12" />
          <input v-model="search" type="search" placeholder="Найти параметр или значение" aria-label="Поиск по свойствам" />
          <span v-if="search" class="muted tiny">{{ matchedCount }} из {{ totalCount }}</span>
        </div>

        <div class="bc-props__scroll">
          <div v-if="filtered.roots.length" class="bc-props__actions">
            <button type="button" class="bc-props__action" :disabled="!hasGroups" @click="expandAll">Развернуть всё</button>
            <button type="button" class="bc-props__action" :disabled="!hasGroups" @click="collapseAll">Свернуть всё</button>
          </div>
          <div v-if="filtered.roots.length" class="bc-props__tree" role="tree" aria-label="Параметры элемента">
            <ViewerPropertyNode
              v-for="node in filtered.roots"
              :key="node.path"
              :node="node"
              :depth="0"
              :open-paths="openPaths"
              @toggle="toggleNode"
            />
          </div>
          <div v-else class="bc-props__hint bc-props__hint--compact">
            <template v-if="totalCount">{{ search ? 'По запросу ничего не найдено' : 'У элемента нет выгруженных свойств' }}</template>
            <template v-else>У элемента нет выгруженных свойств</template>
          </div>
        </div>
      </template>
    </template>
  </aside>
</template>

<style scoped>
.bc-props {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  height: 100%;
  background: var(--pbi-surface);
  border-left: 1px solid var(--pbi-border);
}

.bc-props.is-embedded {
  flex: 1 1 auto;
  width: 100%;
  height: auto;
  border-left: 0;
}

.bc-props__header {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
  min-height: 32px;
  padding: 4px 10px;
  border-bottom: 1px solid var(--pbi-border);
  color: var(--pbi-fg-2);
}

.bc-props__title {
  font-family: var(--pbi-font-semibold);
  font-weight: 600;
  color: var(--pbi-fg);
}

.bc-props__header-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-left: auto;
  flex: none;
}

.bc-props__collapse {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: var(--pbi-radius-sm);
  background: transparent;
  color: var(--pbi-fg-2);
  cursor: pointer;
}

.bc-props__collapse:hover,
.bc-props__collapse:focus-visible {
  border-color: var(--pbi-border-strong);
  color: var(--pbi-fg);
  outline: none;
}

.bc-props__hint {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 20px 16px;
  color: var(--pbi-fg-2);
  font-size: var(--pbi-fs-small);
  line-height: 1.45;
}

.bc-props__hint strong { color: var(--pbi-fg); }
.bc-props__hint p { margin: 4px 0 0; }
.bc-props__hint--compact { align-items: center; padding: 12px 14px; }
.bc-props__hint--error { color: #8a2c38; flex-wrap: wrap; }

.bc-props__tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  padding: 6px 10px;
  border-bottom: 1px solid var(--pbi-border);
  flex: none;
  max-height: 86px;
  overflow: auto;
}

.bc-props__tab {
  border: 1px solid var(--pbi-border-strong);
  border-radius: 10px;
  background: var(--pbi-bg);
  padding: 1px 8px;
  font: inherit;
  font-size: 11px;
  color: var(--pbi-fg-2);
  cursor: pointer;
}
.bc-props__tab.is-active { border-color: var(--pbi-accent); color: var(--pbi-accent-dark); background: var(--pbi-accent-tint); }

.bc-props__summary {
  flex: none;
  padding: 10px 12px 8px;
  border-bottom: 1px solid var(--pbi-border);
}

.bc-props__name {
  font-family: var(--pbi-font-semibold);
  font-weight: 600;
  font-size: 14px;
  overflow-wrap: anywhere;
}

.bc-props__meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px 9px;
  margin-top: 6px;
  color: var(--pbi-fg-2);
  font-size: 11px;
}

.bc-props__meta .pbi-badge { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bc-props__type { margin-top: 5px; color: var(--pbi-fg-2); font-size: 11px; overflow-wrap: anywhere; }

.bc-props__search {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
  margin: 8px 10px 4px;
  padding: 0 7px;
  height: 28px;
  border: 1px solid var(--pbi-border-strong);
  border-radius: var(--pbi-radius-sm);
  background: var(--pbi-bg);
  color: var(--pbi-fg-2);
}
.bc-props__search:focus-within { border-color: var(--pbi-accent); }
.bc-props__search input {
  flex: 1;
  min-width: 0;
  border: none;
  outline: none;
  background: transparent;
  font: inherit;
  font-size: var(--pbi-fs-small);
  color: var(--pbi-fg);
}

.bc-props__scroll { flex: 1; min-height: 0; overflow: auto; padding: 2px 0 12px; }
.bc-props__actions {
  display: flex;
  gap: 6px;
  padding: 6px 10px 4px;
}
.bc-props__action {
  border: 1px solid var(--pbi-border-strong);
  border-radius: var(--pbi-radius-sm);
  background: var(--pbi-bg);
  padding: 2px 8px;
  font: inherit;
  font-size: 11px;
  color: var(--pbi-fg-2);
  cursor: pointer;
}
.bc-props__action:hover:not(:disabled) { border-color: var(--pbi-accent); color: var(--pbi-accent-dark); }
.bc-props__action:disabled { opacity: .5; cursor: default; }
.bc-props__tree { padding: 2px 4px 4px 3px; }
.bc-props__group { margin-top: 8px; }
.bc-props__group-title {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0;
  padding: 4px 12px;
  font-family: var(--pbi-font-semibold);
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.03em;
  color: var(--pbi-fg-2);
  background: var(--pbi-bg);
  border-top: 1px solid var(--pbi-border);
  border-bottom: 1px solid var(--pbi-border);
}
.bc-props__group-title .muted { font-weight: 400; }

.bc-props__list {
  display: grid;
  grid-template-columns: minmax(110px, 42%) minmax(0, 1fr);
  margin: 0;
  font-size: var(--pbi-fs-small);
}
.bc-props__list dt,
.bc-props__list dd {
  margin: 0;
  padding: 4px 10px;
  border-bottom: 1px solid var(--pbi-border);
  min-width: 0;
  overflow-wrap: anywhere;
  line-height: 1.35;
}
.bc-props__list dt { color: var(--pbi-fg-2); }
.bc-props__list dd { color: var(--pbi-fg); font-variant-numeric: tabular-nums; }
.bc-props__list dt:nth-of-type(even),
.bc-props__list dd:nth-of-type(even) { background: rgba(0, 0, 0, 0.02); }
</style>
