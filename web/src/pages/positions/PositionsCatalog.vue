<script setup>
/**
 * Каталог параметров Tangl для конструктора позиций.
 *
 * Поля показаны деревом по сегментам пути (`Pars → Тип → Pars → …`), как в панели
 * свойств элемента: группы раскрываются стрелкой, счётчик — число полей в ветке.
 * Поле можно перетащить в «Условия отбора» (drag & drop), вставить в выбранное
 * условие кнопкой или добавить в колонки «Элементы статьи».
 */
import { computed, ref, watch } from 'vue'

import {
  positionsDerived,
  positionsState,
  reloadColumns,
  setCatalogKind,
  setCatalogSearch,
} from '@/stores/positions'
import {
  FIELD_KIND_LABELS,
  FIELD_KIND_ORDER,
  collectFieldGroupIds,
} from '@/pages/positions/fieldUtils'
import { fmtInt } from '@/utils/format'
import EmptyState from '@/components/common/EmptyState.vue'
import Icon from '@/components/common/Icon.vue'
import CatalogTreeNode from '@/pages/positions/CatalogTreeNode.vue'

const catalog = positionsDerived.catalog
const catalogKindCounts = positionsDerived.catalogKindCounts

const search = computed({
  get: () => positionsState.catalogSearch,
  set: (value) => setCatalogSearch(value),
})

const searching = computed(() => Boolean(positionsState.catalogSearch.trim()))

const kindChips = computed(() =>
  [{ id: 'all', label: 'Все' }, ...FIELD_KIND_ORDER.map((kind) => ({ id: kind, label: FIELD_KIND_LABELS[kind] }))]
    .filter((chip) => chip.id === 'all' || catalogKindCounts.value[chip.id])
    .map((chip) => ({ ...chip, count: catalogKindCounts.value[chip.id] || 0 })),
)

const targetLabel = computed(() =>
  Array.isArray(positionsState.conditionTarget) ? 'условие выбрано' : 'условие не выбрано',
)

const versionLabel = computed(() => {
  const set = positionsState.syncedSet
  if (!set) return 'версия не синхронизирована'
  return [set.modelName, set.versionIndex ? `v${set.versionIndex}` : ''].filter(Boolean).join(' · ')
})

/** Раскрытые группы; при поиске ветки с совпадениями раскрываются автоматически. */
const expanded = ref(new Set())

const catalogRoots = computed(() => catalog.value.roots)
const allGroupIds = computed(() => collectFieldGroupIds(catalogRoots.value))
const openPaths = computed(() => (searching.value ? new Set(allGroupIds.value) : expanded.value))

watch(
  catalogRoots,
  (roots) => {
    /* Новый фильтр/поиск — показываем корневые группы, дальше пользователь раскрывает сам. */
    expanded.value = new Set(roots.filter((node) => node.isGroup).map((node) => node.id))
  },
  { immediate: true },
)

function toggleNode(node) {
  const next = new Set(expanded.value)
  if (next.has(node.id)) next.delete(node.id)
  else next.add(node.id)
  expanded.value = next
}

function expandAll() {
  expanded.value = new Set(allGroupIds.value)
}

function collapseAll() {
  expanded.value = new Set()
}
</script>

<template>
  <section class="pbi-card catalog">
    <header class="pbi-card__header catalog__header">
      <Icon name="database" :size="14" class="catalog__icon" />
      <span class="pbi-card__title">Поля Tangl</span>
      <span class="pbi-badge pbi-badge--muted" :title="`Каталог параметров версии: ${versionLabel}`">
        {{ fmtInt(positionsState.columns.length) }}
      </span>
      <span class="pbi-card__spacer" />
      <span class="catalog__target tiny" :class="{ 'is-on': positionsState.conditionTarget }" :title="targetLabel">
        {{ targetLabel }}
      </span>
    </header>

    <div class="catalog__toolbar">
      <input
        v-model="search"
        class="pbi-input pbi-input--search catalog__search"
        type="search"
        placeholder="Поиск поля: название, путь, ключ…"
        aria-label="Поиск поля Tangl"
      />

      <div class="catalog__chips">
        <button
          v-for="chip in kindChips"
          :key="chip.id"
          type="button"
          class="pbi-chip catalog__chip"
          :class="{ 'is-active': positionsState.catalogKind === chip.id }"
          :title="chip.id === 'all' ? 'Все поля каталога' : `Только поля вида «${chip.label}»`"
          @click="setCatalogKind(chip.id)"
        >
          {{ chip.label }}
          <span class="catalog__chip-count">{{ fmtInt(chip.count) }}</span>
        </button>
      </div>

      <div class="catalog__summary">
        <span class="tiny muted">
          {{ fmtInt(catalog.total) }} {{ catalog.total === 1 ? 'поле' : 'полей' }}
        </span>
        <span class="catalog__summary-spacer" />
        <button
          type="button"
          class="pbi-btn pbi-btn--xs pbi-btn--ghost catalog__tool"
          :disabled="!allGroupIds.length"
          title="Раскрыть все группы дерева"
          @click="expandAll"
        >
          <Icon name="expandAll" :size="10" />
          Развернуть
        </button>
        <button
          type="button"
          class="pbi-btn pbi-btn--xs pbi-btn--ghost catalog__tool"
          :disabled="!expanded.size"
          title="Свернуть все группы дерева"
          @click="collapseAll"
        >
          <Icon name="collapseAll" :size="10" />
          Свернуть
        </button>
      </div>
    </div>

    <div class="catalog__scroll">
      <div v-if="positionsState.columnsLoading" class="catalog__state">
        <span class="pbi-spinner" />
        <span>Загрузка каталога параметров Tangl…</span>
      </div>

      <div v-else-if="positionsState.columnsError" class="catalog__state">
        <EmptyState
          icon="warning"
          title="Каталог полей недоступен"
          :text="positionsState.columnsError"
          action-label="Повторить"
          compact
          @action="reloadColumns"
        />
      </div>

      <p v-else-if="!catalog.roots.length" class="catalog__empty">
        Ничего не найдено по запросу «{{ positionsState.catalogSearch }}»
      </p>

      <div v-else class="cat-tree" role="tree" aria-label="Поля Tangl">
        <CatalogTreeNode
          v-for="node in catalog.roots"
          :key="node.id"
          :node="node"
          :depth="0"
          :open-paths="openPaths"
          @toggle="toggleNode"
        />
      </div>
    </div>

    <footer class="catalog__foot tiny muted">
      <Icon name="grip" :size="10" class="catalog__foot-icon" />
      Клик — в формулу · перетащите в «Условия отбора» или «Поля Tangl позиции» на нужное место.
    </footer>
  </section>
</template>

<style scoped>
.catalog {
  flex: 1 1 auto;
  min-height: 0;
  overflow: hidden;
}

.catalog__icon {
  color: var(--pbi-accent-dark);
}

.catalog__target {
  color: var(--pbi-fg-3);
  white-space: nowrap;
}

.catalog__target.is-on {
  color: #137a2d;
  font-family: var(--pbi-font-semibold);
}

.catalog__toolbar {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 6px 8px;
  border-bottom: 1px solid var(--pbi-border);
  flex: none;
}

.catalog__search {
  width: 100%;
  height: 26px;
  font-size: var(--pbi-fs-small);
}

.catalog__chips {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}

.catalog__chip {
  height: 20px;
  padding: 0 7px;
  font-size: var(--pbi-fs-label);
  border-radius: 10px;
}

.catalog__chip-count {
  color: var(--pbi-fg-3);
  font-size: 9px;
}

.catalog__summary {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.catalog__summary-spacer {
  flex: 1;
  min-width: 0;
}

.catalog__tool {
  gap: 3px;
  padding: 0 5px;
  font-size: var(--pbi-fs-label);
}

.catalog__scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 3px 5px 6px;
}

.catalog__state {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 24px 12px;
  color: var(--pbi-fg-2);
  font-size: var(--pbi-fs-small);
}

.catalog__empty {
  padding: 18px 10px;
  text-align: center;
  color: var(--pbi-fg-2);
  font-size: var(--pbi-fs-small);
}

.cat-tree {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.catalog__foot {
  display: flex;
  align-items: center;
  gap: 5px;
  flex: none;
  padding: 4px 8px;
  border-top: 1px solid var(--pbi-border);
  background: var(--pbi-surface-alt);
  line-height: 1.3;
}

.catalog__foot-icon {
  color: var(--pbi-accent-dark);
}
</style>
