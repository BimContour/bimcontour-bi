<script setup>/* PLATFORM_SETUP */</script>

<template>
  <section class="pbi-card detail-table">
    <header class="pbi-card__header detail-table__header">
      <span class="pbi-card__title">{{ title }}</span>
      <span v-if="badgeText" class="pbi-badge pbi-badge--muted">{{ badgeText }}</span>
      <span class="pbi-card__spacer" />
      <input
        class="pbi-input pbi-input--search detail-table__search"
        :placeholder="searchPlaceholder"
        :value="search"
        aria-label="Поиск по строкам"
        @input="onSearchInput"
      />
      <button
        type="button"
        class="pbi-btn pbi-btn--sm"
        title="Развернуть все уровни"
        @click="expandAll"
      >
        <Icon name="expandAll" :size="12" />
        Развернуть
      </button>
      <button
        type="button"
        class="pbi-btn pbi-btn--sm"
        title="Свернуть все уровни"
        @click="collapseAll"
      >
        <Icon name="collapseAll" :size="12" />
        Свернуть
      </button>
    </header>

    <div v-if="error" class="detail-table__error" role="alert">
      <Icon name="warning" :size="16" />
      <span class="grow">Не удалось загрузить данные: {{ error }}</span>
      <button type="button" class="pbi-btn pbi-btn--sm" @click="emit('retry')">Повторить</button>
    </div>

    <div v-else-if="showEmpty" class="detail-table__empty">
      <EmptyState
        icon="table"
        :title="emptyTitle"
        :text="emptyText"
        :action-label="emptyAction"
        @action="onEmptyAction"
      />
    </div>

    <div v-else ref="scrollEl" class="detail-table__scroll" @click.self="emit('clear')">
      <table class="detail-table__table">
        <colgroup>
          <col />
          <col
            v-for="col in columns"
            :key="col.key"
            :style="{ width: isNumericColumn(col) ? '124px' : '140px' }"
          />
        </colgroup>
        <thead>
          <tr>
            <th class="detail-table__th-label">Наименование</th>
            <th
              v-for="col in columns"
              :key="col.key"
              :title="col.label"
            >{{ col.label }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="loading && !visibleRows.length">
            <td :colspan="colSpan" class="detail-table__loading">
              <span class="pbi-spinner pbi-spinner--sm" /> Загрузка данных листа…
            </td>
          </tr>
          <tr
            v-for="item in visibleRows"
            :key="item.node.id"
            :data-row-id="item.node.id"
            class="detail-row"
            :class="rowClass(item)"
            :aria-selected="isSelected(item.node)"
            @click="onRowClick(item, $event)"
          >
            <td class="detail-row__label">
              <span class="detail-row__indent" :style="{ width: 4 + item.depth * 15 + 'px' }" />
              <button
                v-if="item.hasChildren"
                type="button"
                class="detail-row__toggle"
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
              <span v-else class="detail-row__leaf-mark" aria-hidden="true" />
              <span class="detail-row__text" :title="item.node.label">{{ item.node.label }}</span>
            </td>
            <td
              v-for="col in columns"
              :key="col.key"
              class="detail-row__value num"
              :title="cellTitle(item.node, col)"
            >{{ cellText(item.node, col) }}</td>
          </tr>
        </tbody>
        <tfoot v-if="hasTotals">
          <tr class="detail-total">
            <td class="detail-total__label">Итого</td>
            <td
              v-for="col in columns"
              :key="col.key"
              class="num"
            >{{ totalCell(col) }}</td>
          </tr>
        </tfoot>
      </table>
    </div>

    <div v-if="loading && visibleRows.length" class="detail-table__overlay">
      <span class="pbi-spinner pbi-spinner--sm" /> Обновление…
    </div>
  </section>
</template>

<style scoped>
.detail-table {
  position: relative;
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

.detail-table__header {
  flex-wrap: wrap;
  row-gap: 4px;
  min-height: 32px;
  height: auto;
}

.detail-table__search {
  width: 170px;
  height: 24px;
  font-size: var(--pbi-fs-small);
}

.detail-table__scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
  scrollbar-gutter: stable;
}

.detail-table__table {
  width: 100%;
  border-collapse: separate;
  border-spacing: 0;
  table-layout: fixed;
  font-size: var(--pbi-fs-body);
}

.detail-table__table th {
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
  overflow: hidden;
  text-overflow: ellipsis;
}

.detail-row td {
  height: 24px;
  padding: 0 10px;
  border-bottom: 1px solid var(--pbi-grid);
  vertical-align: middle;
  cursor: pointer;
}

.detail-row:hover td {
  background: var(--pbi-bg);
}

.detail-row.is-selected td {
  background: var(--pbi-accent-soft);
}

.detail-row.is-selected td:first-child {
  box-shadow: inset 3px 0 0 var(--pbi-accent);
}

.detail-row__label {
  display: flex;
  align-items: center;
  min-width: 0;
  overflow: hidden;
}

.detail-row__indent {
  flex: none;
  display: inline-block;
  height: 1px;
}

.detail-row__toggle {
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

.detail-row__toggle:hover {
  background: var(--pbi-border);
  color: var(--pbi-fg);
}

.detail-row__toggle .pbi-icon {
  transition: transform 0.13s ease;
}

.detail-row__toggle .pbi-icon.is-expanded {
  transform: rotate(90deg);
}

.detail-row__leaf-mark {
  width: 6px;
  height: 6px;
  margin: 0 6px 0 4px;
  border-radius: 50%;
  background: var(--pbi-fg-3);
  opacity: 0.55;
  flex: none;
}

.detail-row__text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}

.detail-row__value {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* Уровни иерархии: плотность и цвет как в матрице Power BI. */
.detail-row--depth-0 td {
  background: rgba(17, 141, 255, 0.09);
  font-family: var(--pbi-font-semibold);
  font-weight: 600;
  color: var(--pbi-accent-dark);
  height: 27px;
}

.detail-row--depth-0:hover td {
  background: rgba(17, 141, 255, 0.16);
}

.detail-row--depth-0.is-selected td {
  background: var(--pbi-accent-soft);
}

.detail-row--depth-0 .detail-row__leaf-mark {
  background: var(--pbi-accent-dark);
  opacity: 0.9;
}

.detail-row--depth-1 td {
  background: rgba(17, 141, 255, 0.035);
  font-family: var(--pbi-font-semibold);
  font-weight: 600;
  color: var(--pbi-fg);
  height: 25px;
}

.detail-row--depth-1.is-selected td {
  background: var(--pbi-accent-soft);
}

.detail-row--depth-2 td {
  font-weight: 600;
  color: var(--pbi-fg);
}

.detail-row--depth-2.is-selected td,
.detail-row--depth-3.is-selected td,
.detail-row--depth-4.is-selected td {
  background: var(--pbi-accent-soft);
}

.detail-total td {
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
  white-space: nowrap;
}

.detail-total__label {
  padding-left: 10px !important;
}

.detail-table__loading {
  padding: 18px 10px !important;
  color: var(--pbi-fg-2);
  cursor: default;
}

.detail-table__error {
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

.detail-table__empty {
  flex: 1;
  min-height: 0;
  display: flex;
}

.detail-table__overlay {
  position: absolute;
  top: 38px;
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

