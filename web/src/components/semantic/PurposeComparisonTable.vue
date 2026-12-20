<script setup>
/**
 * Сводная таблица листа «Сопоставление помещений» (аналог «Сравнение назначений»
 * из Power BI): площади по каноническим назначениям Revit в экспликации продукта
 * и в помещениях BIM. Строки идут в порядке справочника, в конце — итог.
 */
import { computed } from 'vue'

import { fmtNumber } from '@/utils/format'

const props = defineProps({
  rows: { type: Array, default: () => [] },
  loading: { type: Boolean, default: false },
})

const COLUMNS = [
  { key: 'purpose', label: 'Назначение', width: '34%' },
  { key: 'areaProduct', label: 'Площадь (экспликация продукт)', width: '33%' },
  { key: 'areaBim', label: 'Площадь (Revit помещения)', width: '33%' },
]

const list = computed(() => (Array.isArray(props.rows) ? props.rows : []))

function sumNullable(key) {
  let total = 0
  let has = false
  for (const row of list.value) {
    const value = row?.[key]
    if (typeof value === 'number' && Number.isFinite(value)) {
      total += value
      has = true
    }
  }
  return has ? total : null
}

const totalProduct = computed(() => sumNullable('areaProduct'))
const totalBim = computed(() => sumNullable('areaBim'))
</script>

<template>
  <section class="pbi-card purpose-compare">
    <header class="pbi-card__header purpose-compare__header">
      <span class="pbi-card__title">Сравнение назначений</span>
      <span class="pbi-badge pbi-badge--muted">Площади, м²</span>
      <span class="pbi-card__spacer" />
      <span v-if="loading" class="purpose-compare__loading">
        <span class="pbi-spinner pbi-spinner--sm" /> Загрузка…
      </span>
    </header>
    <div class="purpose-compare__scroll">
      <table class="purpose-compare__table">
        <colgroup>
          <col v-for="column in COLUMNS" :key="column.key" :style="{ width: column.width }" />
        </colgroup>
        <thead>
          <tr>
            <th v-for="column in COLUMNS" :key="column.key" scope="col">{{ column.label }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="!list.length && !loading">
            <td colspan="3" class="purpose-compare__empty">Нет данных по назначениям</td>
          </tr>
          <tr v-for="row in list" :key="row.id || row.purpose" class="purpose-compare__row">
            <td class="purpose-compare__purpose" :title="row.purpose">{{ row.purpose || '—' }}</td>
            <td class="purpose-compare__area num">{{ fmtNumber(row.areaProduct, 2) }}</td>
            <td class="purpose-compare__area num">{{ fmtNumber(row.areaBim, 2) }}</td>
          </tr>
        </tbody>
        <tfoot v-if="list.length">
          <tr class="purpose-compare__total">
            <td>Итого</td>
            <td class="num">{{ fmtNumber(totalProduct, 2) }}</td>
            <td class="num">{{ fmtNumber(totalBim, 2) }}</td>
          </tr>
        </tfoot>
      </table>
    </div>
  </section>
</template>

<style scoped>
.purpose-compare {
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

.purpose-compare__header {
  min-height: 30px;
}

.purpose-compare__loading {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--pbi-fg-2);
  font-size: var(--pbi-fs-small);
}

.purpose-compare__scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
  scrollbar-gutter: stable;
}

.purpose-compare__table {
  width: 100%;
  border-collapse: separate;
  border-spacing: 0;
  table-layout: fixed;
  font-size: var(--pbi-fs-body);
}

.purpose-compare__table th {
  position: sticky;
  top: 0;
  z-index: 2;
  height: 26px;
  padding: 0 8px;
  background: var(--pbi-surface);
  border-bottom: 1px solid var(--pbi-border);
  color: var(--pbi-fg);
  font-family: var(--pbi-font-semibold);
  font-size: var(--pbi-fs-header);
  font-weight: 600;
  text-align: left;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.purpose-compare__row td {
  height: 23px;
  padding: 0 8px;
  border-bottom: 1px solid var(--pbi-grid);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  text-align: left;
}

.purpose-compare__row:hover td {
  background: var(--pbi-bg);
}

.purpose-compare__purpose {
  font-weight: 500;
}

.purpose-compare__area {
  font-variant-numeric: tabular-nums;
}

.purpose-compare__total td {
  position: sticky;
  bottom: 0;
  z-index: 2;
  height: 26px;
  padding: 0 8px;
  background: var(--pbi-bg);
  border-top: 1px solid var(--pbi-border-strong);
  font-family: var(--pbi-font-semibold);
  font-weight: 600;
  text-align: left;
  white-space: nowrap;
}

.purpose-compare__empty {
  height: 44px;
  padding: 0 8px;
  color: var(--pbi-fg-2);
  text-align: center;
  font-size: var(--pbi-fs-small);
}
</style>
