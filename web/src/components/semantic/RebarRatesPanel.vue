<script setup>
import { computed, reactive, ref } from 'vue'

import { fmtInt } from '@/utils/format'
import Icon from '@/components/common/Icon.vue'

const props = defineProps({
  rates: { type: Array, default: () => [] },
  saveRates: { type: Function, required: true },
})

const edits = reactive(new Map())
const saving = ref(false)
const error = ref('')

function elevationLabel(labels) {
  const directions = new Set()
  for (const label of labels) {
    const matches = label.matchAll(/(?:^|[\s(])(выше|ниже)\s+(?:отметки\s+|отм\.?\s*)?(?:нуля|0(?:[.,]0+)?)(?![\p{L}\d]|[.,]\d)/giu)
    for (const match of matches) directions.add(match[1].toLowerCase())
  }
  if (directions.size !== 1) return ''
  return directions.has('выше') ? 'Выше 0' : 'Ниже 0'
}

const rows = computed(() => props.rates.map((row) => {
  const segments = [...new Set(row.path || [])].filter((label) => label !== row.article)
  const elevation = elevationLabel([...segments, row.article])
  return {
    ...row,
    elevation,
    breadcrumb: segments.join(' › '),
    inputLabel: ['Расход, кг/м³', row.article, elevation, row.code].filter(Boolean).join(', '),
  }
}))

function displayRate(rate) {
  return rate == null ? '' : String(rate).replace('.', ',')
}

function edit(row, value) {
  if (value === displayRate(row.rate)) edits.delete(row.positionId)
  else edits.set(row.positionId, value)
  error.value = ''
}

function discard() {
  edits.clear()
  error.value = ''
}

async function save() {
  if (!edits.size || saving.value) return
  const entries = []
  for (const row of props.rates) {
    if (!edits.has(row.positionId)) continue
    const raw = edits.get(row.positionId).trim()
    const rate = raw ? Number(raw.replace(',', '.')) : null
    if (raw && (!/^(?:\d+(?:[.,]\d*)?|[.,]\d+)$/.test(raw) || !Number.isFinite(rate))) {
      error.value = `Укажите неотрицательный расход для позиции «${row.article}».`
      return
    }
    if (rate !== row.rate) entries.push([row.positionId, rate])
  }
  if (!entries.length) return discard()
  saving.value = true
  error.value = ''
  try {
    await props.saveRates(Object.fromEntries(entries))
    discard()
  } catch (err) {
    error.value = err?.message || 'Не удалось сохранить расход арматуры.'
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <section class="pbi-card rebar-rates">
    <header class="pbi-card__header rebar-rates__header">
      <Icon name="table" :size="13" class="rebar-rates__icon" />
      <span class="pbi-card__title">Расход арматуры</span>
      <span class="pbi-badge pbi-badge--muted" title="Позиции монолита">
        {{ fmtInt(rates.length) }} поз.
      </span>
      <span class="pbi-card__spacer" />
      <button
        type="button"
        v-if="edits.size"
        class="pbi-btn pbi-btn--xs"
        :disabled="saving"
        @click="discard"
      >
        Отменить
      </button>
      <button type="button" class="pbi-btn pbi-btn--xs pbi-btn--primary" :disabled="saving || !edits.size" @click="save">
        {{ saving ? 'Сохранение…' : 'Сохранить' }}
      </button>
    </header>

    <p v-if="error" class="rebar-rates__error" role="alert">{{ error }}</p>
    <div class="rebar-rates__scroll">
      <table class="rebar-rates__table">
        <colgroup>
          <col style="width: 34px" />
          <col />
          <col style="width: 115px" />
        </colgroup>
        <thead>
          <tr>
            <th aria-label="Цвет" />
            <th>Позиция монолита</th>
            <th>Расход, кг/м³</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in rows" :key="row.positionId" class="rebar-rates__row">
            <td>
              <span
                class="rebar-rates__swatch"
                :style="{ background: row.color || '#D9D9D9' }"
                :title="row.color || ''"
              />
            </td>
            <th scope="row" class="rebar-rates__article">
              <div class="rebar-rates__label">
                <span class="semibold">{{ row.article }}</span>
                <span
                  v-if="row.elevation"
                  class="pbi-badge"
                  :class="row.elevation === 'Выше 0' ? 'pbi-badge--accent' : 'pbi-badge--muted'"
                >{{ row.elevation }}</span>
                <span v-if="row.code" class="tiny muted num">{{ row.code }}</span>
                <span v-if="!row.enabled" class="pbi-badge pbi-badge--muted">Выключена</span>
              </div>
              <div v-if="row.breadcrumb" class="tiny muted rebar-rates__path">{{ row.breadcrumb }}</div>
            </th>
            <td>
              <input
                class="pbi-input rebar-rates__rate"
                type="text"
                inputmode="decimal"
                :aria-label="row.inputLabel"
                :value="edits.get(row.positionId) ?? displayRate(row.rate)"
                :disabled="saving"
                placeholder="—"
                @input="edit(row, $event.target.value)"
                @keydown.enter.prevent="save"
              />
            </td>
          </tr>
          <tr v-if="!rates.length">
            <td colspan="3" class="rebar-rates__empty">Назначьте позиции на лист «Монолит» в конструкторе отчёта.</td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>

<style scoped>
.rebar-rates {
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

.rebar-rates__header {
  flex: none;
  min-height: 30px;
}

.rebar-rates__icon {
  color: var(--pbi-accent-dark);
}

.rebar-rates__error {
  margin: 0;
  padding: 4px 8px;
  color: var(--pbi-bad);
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

.rebar-rates__table thead th {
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

.rebar-rates__table td,
.rebar-rates__article {
  height: 23px;
  padding: 4px 8px;
  border-bottom: 1px solid var(--pbi-grid);
  vertical-align: middle;
}

.rebar-rates__row:hover > * {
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
  text-align: left;
  font-weight: normal;
  overflow-wrap: anywhere;
}

.rebar-rates__label {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 2px 6px;
}

.rebar-rates__path {
  margin-top: 2px;
}

.rebar-rates__rate {
  width: 100%;
  height: 23px;
  text-align: right;
}

.rebar-rates__empty {
  color: var(--pbi-fg-2);
  text-align: center;
}
</style>
