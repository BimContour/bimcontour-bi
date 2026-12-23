<script setup>/* PLATFORM_SETUP */</script>

<template>
  <div class="matrix">
    <div v-if="error" class="matrix__error">
      <Icon name="warning" :size="16" />
      <span class="grow">Не удалось загрузить матрицу: {{ error }}</span>
      <button type="button" class="pbi-btn pbi-btn--sm" @click="emit('retry')">Повторить</button>
    </div>

    <div v-else-if="isEmpty" class="matrix__empty">
      <EmptyState
        icon="table"
        :title="emptyTitle"
        :text="emptyText"
        :action-label="emptyAction"
        @action="emit('empty-action')"
      />
    </div>

    <div v-else ref="scrollEl" class="matrix__scroll">
      <table class="matrix__table">
        <colgroup>
          <col />
          <col class="matrix__col-unit" />
          <col class="matrix__col-bim" />
          <col class="matrix__col-dovnos" />
          <col class="matrix__col-elements" />
        </colgroup>
        <thead>
          <tr>
            <th class="matrix__th-label">
              <button
                type="button"
                class="matrix__sort"
                :class="{ 'is-active': sortKey === 'label' }"
                :title="sortTitle('label')"
                @click="toggleSort('label')"
              >
                Статья
                <span class="matrix__sort-ind">{{ sortIndicator('label') }}</span>
              </button>
              <span class="matrix__th-meta">{{ fmtInt(positionsCount) }} поз.</span>
            </th>
            <th>
              <button
                type="button"
                class="matrix__sort"
                :class="{ 'is-active': sortKey === 'unit' }"
                :title="sortTitle('unit')"
                @click="toggleSort('unit')"
              >
                Ед изм <span class="matrix__sort-ind">{{ sortIndicator('unit') }}</span>
              </button>
            </th>
            <th>
              <button
                type="button"
                class="matrix__sort"
                :class="{ 'is-active': sortKey === 'bim' }"
                :title="sortTitle('bim')"
                @click="toggleSort('bim')"
              >
                BIM <span class="matrix__sort-ind">{{ sortIndicator('bim') }}</span>
              </button>
            </th>
            <th class="matrix__th-dovnos" title="Ручная корректировка: итог BIM = BIM модели + довнос (может быть отрицательным)">
              <button
                type="button"
                class="matrix__sort"
                :class="{ 'is-active': sortKey === 'dovnos' }"
                :title="sortTitle('dovnos')"
                @click="toggleSort('dovnos')"
              >
                Довнос <span class="matrix__sort-ind">{{ sortIndicator('dovnos') }}</span>
              </button>
            </th>
            <th>
              <button
                type="button"
                class="matrix__sort"
                :class="{ 'is-active': sortKey === 'elements' }"
                :title="sortTitle('elements')"
                @click="toggleSort('elements')"
              >
                Кол-во <span class="matrix__sort-ind">{{ sortIndicator('elements') }}</span>
              </button>
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="loading && !visibleRows.length">
            <td colspan="5" class="matrix__loading">
              <span class="pbi-spinner pbi-spinner--sm" /> Загрузка данных отчёта…
            </td>
          </tr>
          <tr
            v-for="item in visibleRows"
            :key="item.node.id"
            :data-row-id="item.node.id"
            class="matrix-row"
            :class="rowClass(item.node, item.depth)"
            :aria-selected="item.node.id === selectedRowId"
            @click="onRowClick(item.node)"
          >
            <td class="matrix-row__label">
              <span class="matrix-row__indent" :style="{ width: 4 + item.depth * 15 + 'px' }" />
              <button
                v-if="item.hasChildren"
                type="button"
                class="matrix-row__toggle"
                :aria-expanded="isExpanded(item.node)"
                :title="isExpanded(item.node) ? 'Свернуть' : 'Развернуть'"
                @click="onToggle(item.node, $event)"
              >
                <Icon
                  name="chevronRight"
                  :size="11"
                  :class="{ 'is-expanded': isExpanded(item.node) }"
                />
              </button>
              <span v-else class="matrix-row__leaf-mark" aria-hidden="true" />
              <span
                class="matrix-row__text"
                :class="{ 'matrix-row__text--toggle': item.hasChildren && !searching }"
                :title="rowTitle(item.node)"
                @click="onTitleClick(item.node, $event)"
              >{{ item.node.label }}</span>
              <span
                v-if="isPartial(item.node)"
                class="matrix-row__partial-dot"
                :title="partialTitle(item.node)"
                aria-label="В статье есть частично заполненные элементы (объём не рассчитан)"
              />
              <button
                v-if="item.node.level >= 3"
                type="button"
                class="matrix-row__elements-btn"
                title="Открыть таблицу «Элементы статьи» для этой строки"
                @click.stop="emit('open-elements', item.node)"
              >
                <Icon name="table" :size="11" />
                <span>Элементы статьи</span>
              </button>
            </td>
            <td class="matrix-row__unit">{{ item.node.unit || '' }}</td>
            <td
              class="matrix-row__bim num"
              :title="item.node.level >= 3 ? dovnosCellTitle(item.node) : ''"
            >{{ displayBim(item.node) }}</td>
            <td
              class="matrix-row__dovnos num"
              :class="dovnosClass(item.node)"
              :data-path-id="item.node.pathId || undefined"
              @click.stop
              @mousedown.stop
            >
              <input
                v-if="item.node.level >= 3 && !item.node.synthetic && dovnosEditable"
                class="matrix-row__dovnos-input num"
                :class="dovnosClass(item.node)"
                type="text"
                inputmode="decimal"
                autocomplete="off"
                spellcheck="false"
                :value="dovnosInputValue(item.node)"
                :placeholder="'—'"
                :title="dovnosInputTitle(item.node)"
                :aria-label="'Довнос для статьи «' + item.node.label + '»'"
                @focus="$event.target.select()"
                @keydown="onDovnosKeydown(item.node, $event)"
                @blur="onDovnosCommit(item.node, $event)"
              />
              <span
                v-else
                class="matrix-row__dovnos-read num"
                :title="dovnosReadTitle(item.node)"
              >{{ displayDovnos(item.node) }}</span>
            </td>
            <td class="matrix-row__elements num">
              {{ displayElements(item.node) }}
            </td>
          </tr>
        </tbody>
        <tfoot>
          <tr class="matrix-total">
            <td class="matrix-total__label">
              <span>Итого</span>
              <span v-if="unitTotalsText" class="matrix-total__units" :title="unitTotalsTitle">
                по единицам: {{ unitTotalsText }}
              </span>
            </td>
            <td />
            <td class="num matrix-total__mix" :title="unitTotalsTitle">—</td>
            <td class="num matrix-total__dovnos" :title="dovnosUnitTotalsTitle">—</td>
            <td class="num">{{ totals.elements ? fmtInt(totals.elements) : '—' }}</td>
          </tr>
        </tfoot>
      </table>
    </div>

    <div v-if="loading && visibleRows.length" class="matrix__loading-overlay">
      <span class="pbi-spinner pbi-spinner--sm" /> Обновление…
    </div>
  </div>
</template>

<style scoped>
.matrix {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.matrix__scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
  scrollbar-gutter: stable;
}

.matrix__table {
  width: 100%;
  border-collapse: separate;
  border-spacing: 0;
  table-layout: fixed;
  font-size: var(--pbi-fs-body);
}

.matrix__col-unit {
  width: 74px;
}

.matrix__col-bim {
  width: 138px;
}

.matrix__col-dovnos {
  width: 104px;
}

.matrix__col-elements {
  width: 96px;
}

.matrix__table th {
  position: sticky;
  top: 0;
  z-index: 3;
  height: 28px;
  padding: 0 10px;
  background: var(--pbi-surface);
  border-bottom: 1px solid var(--pbi-border);
  font-family: var(--pbi-font-semibold);
  font-size: var(--pbi-fs-header);
  font-weight: 600;
  text-align: left;
  color: var(--pbi-fg);
  white-space: nowrap;
}

.matrix__th-label {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.matrix__sort {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  max-width: 100%;
  padding: 0;
  border: none;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  border-radius: 2px;
}

.matrix__sort:hover {
  color: var(--pbi-accent-dark);
  text-decoration: underline;
  text-underline-offset: 2px;
}

.matrix__sort.is-active {
  color: var(--pbi-accent-dark);
}

.matrix__sort-ind {
  width: 10px;
  font-size: 10px;
  color: var(--pbi-fg-3);
  text-align: center;
  flex: none;
}

.matrix__sort.is-active .matrix__sort-ind {
  color: var(--pbi-accent);
  font-weight: 700;
}

.matrix__th-meta {
  font-family: var(--pbi-font);
  font-size: var(--pbi-fs-label);
  font-weight: 400;
  color: var(--pbi-fg-2);
}

.matrix-row td {
  height: 24px;
  padding: 0 10px;
  border-bottom: 1px solid var(--pbi-grid);
  vertical-align: middle;
  cursor: pointer;
}

.matrix-row:hover td {
  background: var(--pbi-bg);
}

.matrix-row.is-selected td {
  background: var(--pbi-accent-soft);
}

.matrix-row.is-selected td:first-child {
  box-shadow: inset 3px 0 0 var(--pbi-accent);
}

.matrix-row__label {
  display: flex;
  align-items: center;
  min-width: 0;
  overflow: hidden;
}

.matrix-row__indent {
  flex: none;
  display: inline-block;
  height: 1px;
}

.matrix-row__toggle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  margin-right: 2px;
  padding: 0;
  border: none;
  border-radius: 2px;
  background: transparent;
  color: var(--pbi-fg-2);
  flex: none;
}

.matrix-row__toggle:hover {
  background: var(--pbi-border);
  color: var(--pbi-fg);
}

.matrix-row__toggle .pbi-icon {
  transition: transform 0.13s ease;
}

.matrix-row__toggle .pbi-icon.is-expanded {
  transform: rotate(90deg);
}

.matrix-row__leaf-mark {
  width: 6px;
  height: 6px;
  margin: 0 6px 0 4px;
  border-radius: 50%;
  background: var(--pbi-fg-3);
  opacity: 0.55;
  flex: none;
}

.matrix-row__text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}

/* Заголовок статьи с позициями — кликабельная зона сворачивания/разворачивания. */
.matrix-row__text--toggle {
  cursor: pointer;
}

.matrix-row__text--toggle:hover {
  color: var(--pbi-accent-dark);
  text-decoration: underline;
  text-decoration-style: dotted;
  text-underline-offset: 2px;
}

/* Кнопка «Элементы статьи» у листовой строки: открывает drawer по явному действию. */
.matrix-row__elements-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
  margin-left: auto;
  padding: 1px 6px;
  border: 1px solid transparent;
  border-radius: var(--pbi-radius-sm);
  background: transparent;
  color: var(--pbi-fg-2);
  font-size: 10px;
  line-height: 16px;
  white-space: nowrap;
  cursor: pointer;
  opacity: 0.6;
}

.matrix-row:hover .matrix-row__elements-btn,
.matrix-row.is-selected .matrix-row__elements-btn,
.matrix-row__elements-btn:focus-visible {
  opacity: 1;
}

.matrix-row__elements-btn:hover,
.matrix-row__elements-btn:focus-visible {
  border-color: var(--pbi-accent);
  background: var(--pbi-accent-soft);
  color: var(--pbi-accent-dark);
  outline: none;
}

.matrix-row__unit {
  font-size: var(--pbi-fs-small);
  color: var(--pbi-fg-2);
  white-space: nowrap;
}

.matrix-row__bim,
.matrix-row__elements {
  white-space: nowrap;
}

/* «Довнос»: поле прямо в строке статьи; значение — корректировка к BIM модели. */
.matrix-row__dovnos {
  padding: 0 6px !important;
  white-space: nowrap;
}

.matrix-row__dovnos-input {
  width: 100%;
  height: 20px;
  padding: 0 5px;
  border: 1px solid transparent;
  border-radius: 2px;
  background: transparent;
  color: var(--pbi-fg);
  font: inherit;
  font-variant-numeric: tabular-nums;
  text-align: left;
}

.matrix-row__dovnos-input::placeholder {
  color: var(--pbi-fg-3);
  opacity: 0.75;
}

.matrix-row__dovnos-input:hover {
  border-color: var(--pbi-border-strong);
  background: var(--pbi-surface);
}

.matrix-row__dovnos-input:focus {
  outline: none;
  border-color: var(--pbi-accent);
  background: var(--pbi-surface);
  box-shadow: inset 0 0 0 1px var(--pbi-accent-tint);
}

.matrix-row__dovnos-input.is-set {
  color: var(--pbi-accent-dark);
  font-family: var(--pbi-font-semibold);
  font-weight: 600;
}

.matrix-row__dovnos-input.is-negative {
  color: var(--pbi-bad);
}

.matrix-row__dovnos-read {
  color: var(--pbi-fg-2);
  font-size: var(--pbi-fs-small);
  white-space: nowrap;
}

/* уровни иерархии: цвета/насыщенность как в матрице Power BI */
.matrix-row--level-0 td {
  background: rgba(17, 141, 255, 0.09);
  font-family: var(--pbi-font-semibold);
  font-weight: 600;
  color: var(--pbi-accent-dark);
  height: 27px;
}

.matrix-row--level-0:hover td {
  background: rgba(17, 141, 255, 0.16);
}

.matrix-row--level-0.is-selected td {
  background: var(--pbi-accent-soft);
}

.matrix-row--level-0 .matrix-row__leaf-mark {
  background: var(--pbi-accent-dark);
  opacity: 0.9;
}

.matrix-row--level-1 td {
  background: rgba(17, 141, 255, 0.035);
  font-family: var(--pbi-font-semibold);
  font-weight: 600;
  color: var(--pbi-fg);
  height: 25px;
}

.matrix-row--level-2 td {
  font-weight: 600;
  color: var(--pbi-fg);
}

.matrix-row--level-3 td {
  color: var(--pbi-fg);
}

/* Статья, где есть хотя бы один «частично заполненный» элемент, — оранжевая строка.
   Выделение строки (синее) сохраняется поверх подсветки. */
.matrix-row.is-partial td {
  background: rgba(230, 108, 55, 0.16);
}

.matrix-row.is-partial:hover td {
  background: rgba(230, 108, 55, 0.24);
}

.matrix-row.is-partial.is-selected td {
  background: var(--pbi-accent-soft);
}

.matrix-row.is-partial .matrix-row__leaf-mark {
  background: var(--pbi-color-3);
  opacity: 1;
}

.matrix-row__partial-dot {
  width: 6px;
  height: 6px;
  margin-left: 6px;
  border-radius: 50%;
  background: var(--pbi-color-3);
  flex: none;
}

.matrix-row.is-empty .matrix-row__text,
.matrix-row.is-empty .matrix-row__bim {
  color: var(--pbi-fg-3);
}

/* «Элементы без статьи» — не позиция справочника: строка-остаток в конце матрицы. */
.matrix-row.is-synthetic .matrix-row__text {
  color: var(--pbi-fg-2);
  font-style: italic;
}

.matrix-row.is-synthetic .matrix-row__leaf-mark {
  opacity: 0.9;
  background: var(--pbi-fg-2);
}

.matrix-total td {
  position: sticky;
  bottom: 0;
  z-index: 3;
  height: 28px;
  padding: 0 10px;
  background: var(--pbi-bg);
  border-top: 1px solid var(--pbi-border-strong);
  border-bottom: none;
  font-family: var(--pbi-font-semibold);
  font-weight: 600;
  color: var(--pbi-fg);
}

.matrix-total__label {
  padding-left: 10px !important;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.matrix-total__units {
  margin-left: 10px;
  font-family: var(--pbi-font);
  font-size: var(--pbi-fs-label);
  font-weight: 400;
  color: var(--pbi-fg-2);
  font-variant-numeric: tabular-nums;
}

.matrix-total__mix {
  color: var(--pbi-fg-3);
  cursor: help;
}

.matrix-total__dovnos {
  color: var(--pbi-fg-3);
  cursor: help;
}

.matrix__error {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 12px;
  padding: 8px 10px;
  border: 1px solid rgba(214, 69, 84, 0.45);
  border-radius: var(--pbi-radius-sm);
  background: rgba(214, 69, 84, 0.08);
  color: #8a2c38;
  font-size: var(--pbi-fs-body);
}

.matrix__empty {
  flex: 1;
  min-height: 0;
  display: flex;
}

.matrix__loading {
  padding: 18px 10px;
  color: var(--pbi-fg-2);
  font-size: var(--pbi-fs-body);
}

.matrix__loading-overlay {
  position: absolute;
  top: 32px;
  right: 10px;
  z-index: 4;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px 8px;
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.92);
  border: 1px solid var(--pbi-border);
  font-size: var(--pbi-fs-label);
  color: var(--pbi-fg-2);
  pointer-events: none;
}
</style>

