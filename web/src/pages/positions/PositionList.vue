<script setup>
/**
 * Левая панель конструктора позиций: листы отчёта → группы (Ур.1) → позиции.
 * Поиск по названию/коду; фильтр по листу; в строке — включение, ед.изм., число совпадений,
 * признаки «не настроена»/«изменена».
 */
import { computed, nextTick, onMounted, reactive, ref, watch } from 'vue'

import {
  addPosition,
  positionsDerived,
  positionsState,
  previewItemFor,
  selectPosition,
  setPositionsSearch,
  setPositionsSheetFilter,
  sheetOptions,
} from '@/stores/positions'
import { conditionLeafCount } from '@/pages/positions/positionUtils'
import { fmtInt } from '@/utils/format'
import Icon from '@/components/common/Icon.vue'
import SheetManager from '@/pages/positions/SheetManager.vue'

const collapsed = reactive({})
const scrollRef = ref(null)
const sheetManagerOpen = ref(false)

const dirtyByKey = positionsDerived.dirtyByKey
const sheetTree = positionsDerived.sheetTree

const search = computed({
  get: () => positionsState.search,
  set: (value) => setPositionsSearch(value),
})

const sheetFilter = computed({
  get: () => positionsState.sheetFilter,
  set: (value) => setPositionsSheetFilter(value),
})
const sheetRuleHint = computed(() => ({
  monolith: 'Включённые позиции листа определяют статьи монолита и условия отбора элементов.',
  doors: 'Включённые позиции листа определяют статьи дверей и условия отбора элементов.',
  facade: 'Условия включённых позиций определяют, какие элементы участвуют в расчёте фасада.',
  premises: 'Условия включённых позиций определяют, какие помещения входят в ведомость.',
})[sheetFilter.value])

function matchedCount(position) {
  const preview = previewItemFor(position)
  if (preview) return preview.matched || 0
  return position.stats?.elements || 0
}

function isConfigured(position) {
  return conditionLeafCount(position.conditions) > 0
}

function scrollToSelected(block = 'nearest') {
  const key = positionsState.selectedKey
  if (!key || !scrollRef.value) return
  const selector = `[data-position-key="${String(key).replace(/"/g, '\\"')}"]`
  const row = scrollRef.value.querySelector(selector)
  if (row) row.scrollIntoView({ block, behavior: 'auto' })
}

watch(
  () => positionsState.selectedKey,
  () => nextTick(() => scrollToSelected('nearest')),
)

watch(
  () => positionsState.sheetFilter,
  () => nextTick(() => scrollToSelected('center')),
)

onMounted(() => nextTick(() => scrollToSelected('center')))

function toggleGroup(groupId) {
  collapsed[groupId] = !collapsed[groupId]
}

function onCreate() {
  addPosition()
  nextTick(() => scrollToSelected('nearest'))
}
</script>

<template>
  <section class="pbi-card list">
    <header class="pbi-card__header list__header">
      <Icon name="list" :size="14" class="list__icon" />
      <span class="pbi-card__title">Позиции отчёта</span>
      <span class="pbi-badge pbi-badge--muted" :title="`Всего позиций: ${positionsState.positions.length}`">
        {{ fmtInt(positionsState.positions.length) }}
      </span>
      <span class="pbi-card__spacer" />
      <button
        type="button"
        class="pbi-btn pbi-btn--xs list__sheets"
        title="Листы отчёта: создать, переименовать, удалить"
        @click="sheetManagerOpen = true"
      >
        <Icon name="layers" :size="11" />
        Листы
      </button>
      <button
        type="button"
        class="pbi-btn pbi-btn--xs pbi-btn--primary list__add"
        title="Добавить позицию на выбранный лист (если не выбран — «Общее»)"
        @click="onCreate"
      >
        <Icon name="plus" :size="11" />
        позиция
      </button>
    </header>

    <div class="list__search">
      <input
        v-model="search"
        class="pbi-input pbi-input--search"
        type="search"
        placeholder="Поиск: название, код, ед.изм…"
        aria-label="Поиск позиции"
      />
      <select v-model="sheetFilter" class="pbi-input list__sheet-filter" aria-label="Фильтр по листу">
        <option value="">Все листы</option>
        <option v-for="sheet in sheetOptions" :key="sheet.id" :value="sheet.id">{{ sheet.name }}</option>
      </select>
    </div>

    <div ref="scrollRef" class="list__scroll">
      <p v-if="sheetRuleHint" class="list__empty">{{ sheetRuleHint }}</p>
      <p v-if="!sheetTree.length" class="list__empty">
        {{
          positionsState.positions.length
            ? positionsState.sheetFilter
              ? 'На выбранном листе нет позиций — нажмите «позиция»'
              : 'Ничего не найдено'
            : 'Справочник пуст — нажмите «позиция»'
        }}
      </p>

      <div v-for="sheet in sheetTree" :key="sheet.id" class="sheet-group">
        <button type="button" class="sheet-group__head" @click="toggleGroup(`sheet:${sheet.id}`)">
          <Icon :name="collapsed[`sheet:${sheet.id}`] ? 'chevronRight' : 'chevronDown'" :size="10" />
          <Icon :name="sheet.id === 'general' ? 'table' : 'layers'" :size="11" class="sheet-group__icon" />
          <span class="sheet-group__label ellipsis" :title="sheet.label">{{ sheet.label }}</span>
          <span class="sheet-group__count tiny">{{ sheet.count }}</span>
        </button>

        <template v-if="!collapsed[`sheet:${sheet.id}`]">
          <div v-for="group in sheet.groups" :key="group.id" class="group">
            <button type="button" class="group__head" @click="toggleGroup(group.id)">
              <Icon :name="collapsed[group.id] ? 'chevronRight' : 'chevronDown'" :size="10" />
              <span class="group__label ellipsis" :title="group.label">{{ group.label }}</span>
              <span class="group__count tiny">{{ group.items.length }}</span>
            </button>

            <template v-if="!collapsed[group.id]">
              <div
                v-for="position in group.items"
                :key="position._key"
                :data-position-key="position._key"
                class="row"
                :class="{ 'is-selected': position._key === positionsState.selectedKey, 'is-off': position.enabled === false }"
                role="button"
                tabindex="0"
                @click="selectPosition(position._key)"
                @keydown.enter="selectPosition(position._key)"
              >
                <input
                  type="checkbox"
                  class="row__check"
                  :checked="position.enabled !== false"
                  :title="position.enabled !== false ? 'Позиция включена' : 'Позиция выключена'"
                  @click.stop
                  @change="position.enabled = $event.target.checked"
                />
                <span class="row__main">
                  <span class="row__line">
                    <span class="row__name ellipsis" :title="position.name">{{ position.name }}</span>
                    <span v-if="dirtyByKey[position._key]" class="row__badge row__badge--dirty" title="Есть несохранённые изменения">изменена</span>
                    <span v-if="!isConfigured(position)" class="row__badge row__badge--warn" title="Условия не заданы — позиция не сработает">не настроена</span>
                  </span>
                  <span class="row__meta tiny">
                    <span class="num">{{ position.code || '—' }}</span>
                    <span v-if="position.unit" class="row__unit">{{ position.unit }}</span>
                    <span class="row__matches" :title="`Совпадений на версии: ${matchedCount(position)}`">
                      {{ fmtInt(matchedCount(position)) }} эл.
                    </span>
                  </span>
                </span>
              </div>
            </template>
          </div>
        </template>
      </div>
    </div>

    <SheetManager v-if="sheetManagerOpen" @close="sheetManagerOpen = false" />
  </section>
</template>

<style scoped>
.list {
  flex: 1 1 auto;
  min-height: 0;
  overflow: hidden;
}

.list__icon {
  color: var(--pbi-accent-dark);
}

.list__header {
  flex-wrap: wrap;
  row-gap: 4px;
  gap: 6px;
}

.list__add {
  flex: none;
  gap: 3px;
  padding: 0 6px;
}

.list__sheets {
  flex: none;
  gap: 3px;
  padding: 0 6px;
}

.list__search {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
  padding: 6px 8px;
  border-bottom: 1px solid var(--pbi-border);
  flex: none;
}

.list__search .pbi-input {
  height: 26px;
  font-size: var(--pbi-fs-small);
}

.list__search .pbi-input--search {
  flex: 1 1 110px;
  min-width: 0;
}

.list__sheet-filter {
  flex: 1 1 96px;
  min-width: 96px;
  max-width: 128px;
}

.list__scroll {
  flex: 1;
  min-height: 0;
  /* Панель «Позиции отчёта» скроллит только по вертикали: длинные названия
     обрезаются ellipsis, а не растягивают карточку вправо. */
  overflow-x: hidden;
  overflow-y: auto;
  padding: 4px;
}

.list__empty {
  padding: 18px 10px;
  text-align: center;
  color: var(--pbi-fg-2);
  font-size: var(--pbi-fs-small);
}

.sheet-group {
  margin-bottom: 5px;
}

.sheet-group__head {
  display: flex;
  align-items: center;
  gap: 5px;
  width: 100%;
  padding: 4px 6px;
  border: none;
  border-radius: var(--pbi-radius-sm);
  background: var(--pbi-accent-soft);
  color: var(--pbi-fg);
  font-family: var(--pbi-font-semibold);
  font-size: var(--pbi-fs-small);
  text-align: left;
}

.sheet-group__head:hover {
  background: var(--pbi-accent-tint);
}

.sheet-group__icon {
  flex: none;
  color: var(--pbi-accent-dark);
}

.sheet-group__label {
  flex: 1;
  min-width: 0;
}

.sheet-group__count {
  flex: none;
  color: var(--pbi-fg-2);
}

.group {
  margin-bottom: 2px;
}

.group__head {
  display: flex;
  align-items: center;
  gap: 5px;
  /* width:100% + margin-left уезжал за правый край и давал горизонтальный скролл */
  width: calc(100% - 8px);
  padding: 3px 6px;
  margin-left: 8px;
  border: none;
  background: var(--pbi-surface-alt);
  border-radius: var(--pbi-radius-sm);
  color: var(--pbi-fg-2);
  font-family: var(--pbi-font-semibold);
  font-size: var(--pbi-fs-label);
  text-align: left;
  text-transform: uppercase;
  letter-spacing: 0.2px;
}

.group__head:hover {
  background: var(--pbi-bg);
}

.group__label {
  flex: 1;
  min-width: 0;
}

.group__count {
  flex: none;
  color: var(--pbi-fg-3);
}

.row {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 3px 6px;
  margin-left: 16px;
  border: 1px solid transparent;
  border-radius: var(--pbi-radius-sm);
  cursor: pointer;
  user-select: none;
}

.row:hover {
  background: var(--pbi-bg);
}

.row.is-selected {
  background: var(--pbi-accent-tint);
  border-color: rgba(17, 141, 255, 0.3);
}

.row.is-off .row__name {
  color: var(--pbi-fg-3);
  text-decoration: line-through;
}

.row__check {
  width: 13px;
  height: 13px;
  margin: 0;
  accent-color: var(--pbi-accent);
  flex: none;
  cursor: pointer;
}

.row__main {
  display: flex;
  flex-direction: column;
  min-width: 0;
  flex: 1;
}

.row__line {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  row-gap: 1px;
  gap: 5px;
  min-width: 0;
}

.row__name {
  font-size: var(--pbi-fs-body);
}

.row__badge {
  flex: none;
  font-size: 9px;
  line-height: 13px;
  padding: 0 4px;
  border-radius: 3px;
  border: 1px solid transparent;
  white-space: nowrap;
}

.row__badge--dirty {
  color: #7a6500;
  background: rgba(217, 179, 0, 0.14);
  border-color: rgba(217, 179, 0, 0.45);
}

.row__badge--warn {
  color: #a32a37;
  background: rgba(214, 69, 84, 0.1);
  border-color: rgba(214, 69, 84, 0.35);
}

.row__meta {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--pbi-fg-3);
}

.row__unit {
  color: var(--pbi-fg-2);
}

.row__matches {
  margin-left: auto;
  color: var(--pbi-fg-2);
}
</style>
