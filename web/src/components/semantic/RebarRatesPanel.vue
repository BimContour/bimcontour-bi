<script setup>
/**
 * Справочник «Расход арматуры» (лист «Монолит»): статья → ставка кг/м³ и цвет.
 * Сворачивается, чтобы не отнимать высоту у таблицы; по умолчанию раскрыт.
 */
import { computed, ref } from 'vue'

import { fmtInt, fmtNumber } from '@/utils/format'
import Icon from '@/components/common/Icon.vue'

const props = defineProps({
  rates: { type: Array, default: () => [] },
  title: { type: String, default: 'Расход арматуры' },
})

const open = ref(true)
const rows = computed(() => (Array.isArray(props.rates) ? props.rates : []))

function rateText(rate) {
  if (rate === null || rate === undefined || rate === '') return '—'
  const n = Number(rate)
  if (!Number.isFinite(n)) return '—'
  return fmtNumber(n, 3)
}

function toggle() {
  open.value = !open.value
}
</script>

<template>
  <section class="pbi-card rebar-rates" :class="{ 'is-collapsed': !open }">
    <header class="pbi-card__header rebar-rates__header">
      <Icon name="table" :size="13" class="rebar-rates__icon" />
      <span class="pbi-card__title">{{ title }}</span>
      <span class="pbi-badge pbi-badge--muted" :title="'Справочник «Расход арматуры_шаблон»'">
        {{ fmtInt(rows.length) }} ст.
      </span>
      <span class="pbi-card__spacer" />
      <button
        type="button"
        class="pbi-btn pbi-btn--sm rebar-rates__toggle"
        :aria-expanded="open"
        :title="open ? 'Свернуть справочник' : 'Развернуть справочник'"
        @click="toggle"
      >
        <Icon :name="open ? 'chevronUp' : 'chevronDown'" :size="12" />
        {{ open ? 'Свернуть' : 'Развернуть' }}
      </button>
    </header>

    <div v-if="open" class="rebar-rates__scroll">
      <table class="rebar-rates__table">
        <colgroup>
          <col style="width: 34px" />
          <col />
          <col style="width: 104px" />
        </colgroup>
        <thead>
          <tr>
            <th aria-label="Цвет" />
            <th>Статья BIM</th>
            <th>Расход, кг/м³</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(row, index) in rows" :key="row.article || index" class="rebar-rates__row">
            <td>
              <span
                class="rebar-rates__swatch"
                :style="{ background: row.color || '#D9D9D9' }"
                :title="row.color || ''"
              />
            </td>
            <td class="rebar-rates__article" :title="row.article">{{ row.article || '—' }}</td>
            <td class="num rebar-rates__rate">{{ rateText(row.rate) }}</td>
          </tr>
          <tr v-if="!rows.length">
            <td colspan="3" class="rebar-rates__empty">Справочник пуст</td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>

<style scoped>
.rebar-rates {
  flex: none;
  min-height: 0;
  overflow: hidden;
  max-height: 216px;
}

.rebar-rates.is-collapsed {
  max-height: none;
}

.rebar-rates__header {
  flex: none;
  min-height: 30px;
}

.rebar-rates__icon {
  color: var(--pbi-accent-dark);
}

.rebar-rates__toggle {
  flex: none;
}

.rebar-rates__scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
  scrollbar-gutter: stable;
}

.rebar-rates__table {
  width: 100%;
  border-collapse: separate;
  border-spacing: 0;
  table-layout: fixed;
  font-size: var(--pbi-fs-body);
}

.rebar-rates__table th {
  position: sticky;
  top: 0;
  z-index: 2;
  height: 26px;
  padding: 0 8px;
  background: var(--pbi-surface);
  border-bottom: 1px solid var(--pbi-border);
  font-family: var(--pbi-font-semibold);
  font-size: var(--pbi-fs-header);
  font-weight: 600;
  text-align: left;
  color: var(--pbi-fg);
  white-space: nowrap;
}

.rebar-rates__table td {
  height: 23px;
  padding: 0 8px;
  border-bottom: 1px solid var(--pbi-grid);
  vertical-align: middle;
}

.rebar-rates__row:hover td {
  background: var(--pbi-bg);
}

.rebar-rates__swatch {
  display: inline-block;
  width: 14px;
  height: 14px;
  border: 1px solid rgba(0, 0, 0, 0.2);
  border-radius: 2px;
  vertical-align: middle;
}

.rebar-rates__article {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rebar-rates__rate {
  white-space: nowrap;
}

.rebar-rates__empty {
  color: var(--pbi-fg-2);
  text-align: center;
}
</style>
