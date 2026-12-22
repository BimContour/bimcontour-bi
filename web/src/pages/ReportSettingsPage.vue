<script setup>
/**
 * Страница «Настройки» отчёта (под «Конструктором позиций»).
 *
 * Сейчас здесь: экспорт семантической модели (xlsx, JSON и совместимая таблица
 * параметров) и выбор источника довносов — этот сервис или внешний сервис
 * «Квартальный расчет» (http://127.0.0.1:8770/).
 */
import { computed, ref, watch } from 'vue'

import { api } from '@/api'
import { requestFile } from '@/api/client'
import { apiState } from '@/api/state'
import {
  appState,
  flushReportSettingsSave,
  normalizeDovnosCalculationId,
  normalizeDovnosSource,
  refreshCurrentReportMeta,
  setDovnosCalculationId,
  setDovnosSource,
  showToast,
} from '@/stores/app'
import {
  exportPositionsTableXlsx,
  exportReportModel,
  exportReportModelXlsx,
  positionsState,
} from '@/stores/positions'
import { fmtDateTime, fmtInt } from '@/utils/format'
import { downloadBlob } from '@/utils/download'
import Icon from '@/components/common/Icon.vue'

const EXTERNAL_DOVNOS_URL = 'http://127.0.0.1:8770/'

const reportName = computed(() => appState.report?.name || '')
const demo = computed(() => apiState.mode === 'mock')
const hasReport = computed(() => Boolean(appState.reportId))
const exporting = computed(() => positionsState.exporting)
const exportResult = computed(() => positionsState.exportResult)
const dovnosSource = computed(() => normalizeDovnosSource(appState.report?.settings?.dovnosSource))
const usingExternalDovnos = computed(() => dovnosSource.value === 'external')
const calculationId = computed(() =>
  normalizeDovnosCalculationId(appState.report?.settings?.dovnosCalculationId),
)
const savingSource = ref(false)
const savingCalculation = ref(false)
const exportingData = ref(false)

async function exportReportData() {
  const reportId = appState.reportId
  if (!reportId || exportingData.value) return
  exportingData.value = true
  try {
    await flushReportSettingsSave()
    const { blob, filename } = await requestFile(`/reports/${encodeURIComponent(reportId)}/export.xlsx`, {
      method: 'GET', fileName: 'Данные отчёта.xlsx',
    })
    downloadBlob(blob, filename)
  } catch (error) {
    showToast(`Не удалось выгрузить данные отчёта: ${error.message}`, 'error')
  } finally {
    exportingData.value = false
  }
}

const exportResultTitle = computed(() => {
  const result = exportResult.value
  if (!result) return ''
  const tableFormat = result.format === 'xlsx'
  const unit = tableFormat ? 'строк' : 'позиций'
  const description = tableFormat
    ? 'xlsx для CodeSchedules'
    : result.format === 'xlsx-model'
      ? 'семантическая модель в xlsx'
      : 'семантическая модель: классификация и параметры'
  const parts = [
    `Выгружено ${fmtInt(result.rows)} ${unit} и ${fmtInt(result.parameters)} параметров`,
    description,
    fmtDateTime(result.at),
  ]
  if (result.withDraft) parts.push('включая несохранённые правки')
  return parts.join(' · ')
})

/* ---- внешние расчёты ---- */
const calculations = ref([])
const calculationsLoading = ref(false)
const calculationsError = ref('')
const calculationsLoaded = ref(false)
let calculationsSeq = 0

function calculationLabel(item) {
  const parts = [
    item.project || 'Без объекта',
    item.date || '—',
    `v${item.version ?? '?'}`,
  ]
  if (item.author) parts.push(item.author)
  const counts = []
  if (Number(item.tepCount)) counts.push(`ТЭП: ${fmtInt(item.tepCount)}`)
  if (Number(item.adjustmentCount)) counts.push(`допрасчётов: ${fmtInt(item.adjustmentCount)}`)
  if (counts.length) parts.push(counts.join(', '))
  return parts.join(' · ')
}

const autoCalculation = computed(() => {
  if (!calculations.value.length) return null
  const name = reportName.value.trim().toLowerCase()
  const matched = name
    ? calculations.value.find((item) => String(item.project || '').trim().toLowerCase() === name)
    : null
  return matched
    || calculations.value.find(
      (item) => (Number(item.tepCount) || 0) + (Number(item.adjustmentCount) || 0) > 0,
    )
    || calculations.value[0]
    || null
})

const calculationOptions = computed(() => {
  const list = [...calculations.value]
  if (calculationId.value && !list.some((item) => String(item.calculationId) === calculationId.value)) {
    list.unshift({
      calculationId: calculationId.value,
      project: `Расчёт ${calculationId.value}`,
      date: '',
      version: null,
    })
  }
  return list
})

const selectedCalculation = computed(
  () => calculations.value.find((item) => String(item.calculationId) === calculationId.value) || null,
)
const selectedCalculationMissing = computed(
  () => Boolean(calculationId.value && calculationsLoaded.value && !selectedCalculation.value),
)

async function loadCalculations({ refresh = false } = {}) {
  const seq = ++calculationsSeq
  calculationsLoading.value = true
  calculationsError.value = ''
  try {
    const result = await api.externalDovnosCalculations({ refresh })
    if (seq !== calculationsSeq) return
    calculations.value = Array.isArray(result?.calculations) ? result.calculations : []
    calculationsLoaded.value = true
  } catch (error) {
    if (seq !== calculationsSeq) return
    calculationsError.value =
      error?.message || 'Не удалось получить список расчётов внешнего сервиса'
  } finally {
    if (seq === calculationsSeq) calculationsLoading.value = false
  }
}

watch(
  usingExternalDovnos,
  (active) => {
    if (active && !calculationsLoaded.value && !calculationsLoading.value) loadCalculations()
  },
  { immediate: true },
)

async function toggleDovnosSource() {
  if (savingSource.value) return
  savingSource.value = true
  try {
    const ok = await setDovnosSource(usingExternalDovnos.value ? 'service' : 'external')
    if (ok && usingExternalDovnos.value && !calculationsLoaded.value && !calculationsLoading.value) {
      loadCalculations()
    }
  } finally {
    savingSource.value = false
  }
}

async function onCalculationChange(event) {
  const select = event.target
  const next = String(select?.value ?? '')
  if (savingCalculation.value) {
    if (select) select.value = calculationId.value
    return
  }
  savingCalculation.value = true
  try {
    const ok = await setDovnosCalculationId(next)
    if (!ok && select) select.value = calculationId.value
  } finally {
    savingCalculation.value = false
  }
}

function refreshCalculations() {
  return loadCalculations({ refresh: true })
}

/* ---- источники данных отчёта: Revit CSV и экспликация продукта ---- */
const sources = ref(null)
const sourcesLoading = ref(false)
const sourcesError = ref('')
const uploadingRevit = ref(false)
const uploadingProduct = ref(false)
const deletingSource = ref('')
const revitInput = ref(null)
const productInput = ref(null)
let sourcesSeq = 0

const uploadedRevit = computed(() =>
  Array.isArray(sources.value?.revit?.uploaded) ? sources.value.revit.uploaded : [])
const uploadedProduct = computed(() => sources.value?.productExplication?.uploaded || null)
const revitSource = computed(() => sources.value?.revit?.source || 'none')
const productSource = computed(() => sources.value?.productExplication?.source || 'none')
const revitDefaultDir = computed(() => String(sources.value?.revit?.defaultDir || ''))
const productDefaultPath = computed(() => String(sources.value?.productExplication?.defaultPath || ''))

function fmtBytes(bytes) {
  const n = Number(bytes)
  if (!Number.isFinite(n) || n <= 0) return '0 Б'
  if (n < 1024) return `${n} Б`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} КБ`
  return `${(n / (1024 * 1024)).toFixed(2)} МБ`
}

async function loadSources() {
  const reportId = appState.reportId
  if (!reportId) {
    sources.value = null
    return
  }
  const seq = ++sourcesSeq
  sourcesLoading.value = true
  sourcesError.value = ''
  try {
    const result = await api.reportDataSources(reportId)
    if (seq !== sourcesSeq) return
    sources.value = result
  } catch (error) {
    if (seq !== sourcesSeq) return
    sourcesError.value = error?.message || 'Не удалось получить источники данных отчёта'
  } finally {
    if (seq === sourcesSeq) sourcesLoading.value = false
  }
}

watch(
  () => appState.reportId,
  () => {
    loadSources()
  },
  { immediate: true },
)

function applySourceResult(result, message = '') {
  if (result?.dataSources) {
    sources.value = { ...(sources.value || {}), ...result.dataSources }
  }
  if (result?.report) refreshCurrentReportMeta(result)
  if (message) showToast(message, 'success', 4000)
  return result
}

function openRevitPicker() {
  if (demo.value || uploadingRevit.value || !hasReport.value) return
  revitInput.value?.click()
}

function openProductPicker() {
  if (demo.value || uploadingProduct.value || !hasReport.value) return
  productInput.value?.click()
}

async function onRevitFilesSelected(event) {
  const input = event.target
  const files = [...(input.files || [])]
  if (!files.length) return
  const reportId = appState.reportId
  if (!reportId) return
  uploadingRevit.value = true
  let uploaded = 0
  const errors = []
  try {
    await flushReportSettingsSave()
    for (const file of files) {
      try {
        const result = await api.reportUploadRevitCsv(reportId, file.name, file)
        applySourceResult(result)
        uploaded += 1
      } catch (error) {
        errors.push(`${file.name}: ${error.message}`)
      }
    }
    if (uploaded) {
      showToast(
        `Загружено CSV: ${uploaded}${errors.length ? `, ошибок: ${errors.length}` : ''}`,
        errors.length ? 'info' : 'success',
        5000,
      )
    }
    if (errors.length) showToast(errors[0], 'error', 8000)
    await loadSources()
  } finally {
    uploadingRevit.value = false
    input.value = ''
  }
}

async function onProductFileSelected(event) {
  const input = event.target
  const file = input.files?.[0]
  if (!file) return
  const reportId = appState.reportId
  if (!reportId) return
  uploadingProduct.value = true
  try {
    await flushReportSettingsSave()
    const result = await api.reportUploadProductExplication(reportId, file.name, file)
    applySourceResult(result, `Загружена экспликация: ${file.name}`)
    await loadSources()
  } catch (error) {
    showToast(`Не удалось загрузить экспликацию: ${error.message}`, 'error', 8000)
  } finally {
    uploadingProduct.value = false
    input.value = ''
  }
}

async function deleteRevitFile(file) {
  if (demo.value || deletingSource.value) return
  const reportId = appState.reportId
  if (!reportId) return
  deletingSource.value = `revit:${file.name}`
  try {
    await flushReportSettingsSave()
    const result = await api.reportDeleteRevitCsv(reportId, file.name)
    applySourceResult(result, `Удалён CSV: ${file.name}`)
    await loadSources()
  } catch (error) {
    showToast(`Не удалось удалить CSV: ${error.message}`, 'error', 8000)
  } finally {
    deletingSource.value = ''
  }
}

async function clearRevitFiles() {
  if (demo.value || deletingSource.value || !uploadedRevit.value.length) return
  const reportId = appState.reportId
  if (!reportId) return
  deletingSource.value = 'revit:*'
  try {
    await flushReportSettingsSave()
    const result = await api.reportDeleteRevitCsv(reportId, '')
    applySourceResult(result, 'Загруженные CSV удалены')
    await loadSources()
  } catch (error) {
    showToast(`Не удалось очистить CSV: ${error.message}`, 'error', 8000)
  } finally {
    deletingSource.value = ''
  }
}

async function deleteProductFile() {
  if (demo.value || deletingSource.value || !uploadedProduct.value) return
  const reportId = appState.reportId
  if (!reportId) return
  deletingSource.value = 'product'
  try {
    await flushReportSettingsSave()
    const result = await api.reportDeleteProductExplication(reportId)
    applySourceResult(result, 'Загруженная экспликация удалена')
    await loadSources()
  } catch (error) {
    showToast(`Не удалось удалить экспликацию: ${error.message}`, 'error', 8000)
  } finally {
    deletingSource.value = ''
  }
}
</script>

<template>
  <div class="settings-page">
    <div class="page-titlebar">
      <h1 class="page-titlebar__title">Настройки отчёта</h1>
      <div class="page-titlebar__meta">
        <span v-if="reportName" class="page-titlebar__report tiny">{{ reportName }}</span>
        <span v-if="demo" class="pbi-badge pbi-badge--warn">Backend недоступен</span>
      </div>
    </div>

    <div class="settings-page__body">
      <section class="pbi-card settings-card" aria-label="Экспорт данных отчёта">
        <header class="pbi-card__header">
          <Icon name="download" :size="13" class="settings-card__icon" />
          <h2 class="pbi-card__title">Экспорт данных отчёта</h2>
        </header>
        <div class="pbi-card__body settings-card__body">
          <div class="settings-row">
            <div class="settings-row__text">
              <span class="settings-row__hint tiny">
                Рассчитанные таблицы всех листов по моделям активного источника.
              </span>
            </div>
            <div class="settings-row__control">
              <button
                type="button"
                class="pbi-btn pbi-btn--sm pbi-btn--primary"
                :disabled="exportingData || !hasReport || demo || appState.reportRecalculating"
                @click="exportReportData"
              >
                <span v-if="exportingData" class="pbi-spinner pbi-spinner--sm pbi-spinner--light" />
                <Icon v-else name="download" :size="11" />
                {{ exportingData ? 'Готовлю файл…' : 'Скачать данные (.xlsx)' }}
              </button>
            </div>
          </div>
        </div>
      </section>

      <section class="pbi-card settings-card" aria-label="Экспорт семантической модели">
        <header class="pbi-card__header">
          <Icon name="download" :size="13" class="settings-card__icon" />
          <h2 class="pbi-card__title">Экспорт семантической модели</h2>
          <span class="pbi-card__spacer" />
          <span v-if="exportResult" class="settings-card__result tiny" :title="exportResultTitle">
            выгружено {{ fmtInt(exportResult.rows) }}
            {{ exportResult.format === 'xlsx' ? 'строк' : 'позиций' }} · {{ fmtInt(exportResult.parameters) }} параметров
            <span v-if="exportResult.withDraft" class="settings-card__draft">с правками</span>
          </span>
        </header>
        <div class="pbi-card__body settings-card__body">
          <div class="settings-row">
            <div class="settings-row__text">
              <span class="settings-row__label">Форматы выгрузки</span>
              <span class="settings-row__hint tiny">
                XLSX — книга с позициями, классификацией и параметрами расчёта; JSON — тот же состав;
                «Таблица параметров» — совместимый XLSX для CodeSchedules и ParameterValidator.
              </span>
            </div>
            <div class="settings-row__control">
              <button
                type="button"
                class="pbi-btn pbi-btn--sm pbi-btn--primary settings-page__export-xlsx"
                :disabled="exporting || !hasReport"
                title="Скачать семантическую модель отчёта в формате .xlsx: позиции, классификация и параметры расчёта"
                @click="exportReportModelXlsx"
              >
                <span v-if="exporting" class="pbi-spinner pbi-spinner--sm pbi-spinner--light" />
                <Icon v-else name="download" :size="11" />
                {{ exporting ? 'Готовлю файл…' : 'Семантическая модель (.xlsx)' }}
              </button>
              <button
                type="button"
                class="pbi-btn pbi-btn--sm settings-page__export-json"
                :disabled="exporting || !hasReport"
                title="Скачать семантическую модель отчёта в JSON: статья позиции, классификация и параметры расчёта"
                @click="exportReportModel"
              >
                JSON
              </button>
              <button
                type="button"
                class="pbi-btn pbi-btn--sm settings-page__export-table"
                :disabled="exporting || !hasReport"
                title="Совместимый формат «Таблица по заполнению BIM-модели» (.xlsx) для CodeSchedules и ParameterValidator"
                @click="exportPositionsTableXlsx"
              >
                Таблица параметров (.xlsx)
              </button>
            </div>
          </div>
        </div>
      </section>

      <section class="pbi-card settings-card" aria-label="Источники данных отчёта">
        <header class="pbi-card__header">
          <Icon name="upload" :size="13" class="settings-card__icon" />
          <h2 class="pbi-card__title">Источники данных листов</h2>
          <span class="pbi-card__spacer" />
          <span v-if="sourcesLoading" class="settings-card__source-loading tiny">
            <span class="pbi-spinner pbi-spinner--sm" /> Проверяю…
          </span>
        </header>
        <div class="pbi-card__body settings-card__body">
          <div v-if="sourcesError" class="settings-row__status settings-row__status--error tiny">
            {{ sourcesError }}
          </div>

          <div class="settings-row settings-row--source">
            <div class="settings-row__text">
              <span class="settings-row__label">Revit CSV: план, помещения, двери, сверка</span>
              <span class="settings-row__hint tiny">
                Загрузите CSV-файлы выгрузки Revit (можно несколько, например
                Revit_Rooms_And_Doors_Data_1.csv, _2.csv, _s.csv). Файлы сохраняются для отчёта;
                загруженные CSV можно заменить или удалить.
                <template v-if="revitSource === 'default' && revitDefaultDir">
                  Сейчас используется папка по умолчанию: <code>{{ revitDefaultDir }}</code>.
                </template>
                <template v-else-if="revitSource === 'none'">CSV ещё не загружены.</template>
              </span>
            </div>
            <div class="settings-row__control">
              <input
                ref="revitInput"
                class="settings-page__file-input"
                type="file"
                accept=".csv,text/csv"
                multiple
                aria-label="Выбрать CSV-файлы Revit"
                @change="onRevitFilesSelected"
              />
              <button
                type="button"
                class="pbi-btn pbi-btn--sm pbi-btn--primary settings-page__upload-revit"
                :disabled="demo || uploadingRevit || !hasReport"
                title="Загрузить CSV-файлы выгрузки Revit и сохранить их для отчёта"
                @click="openRevitPicker"
              >
                <span v-if="uploadingRevit" class="pbi-spinner pbi-spinner--sm pbi-spinner--light" />
                <Icon v-else name="upload" :size="11" />
                {{ uploadingRevit ? 'Загружаю…' : 'Загрузить CSV' }}
              </button>
              <button
                v-if="uploadedRevit.length"
                type="button"
                class="pbi-btn pbi-btn--sm settings-page__clear-revit"
                :disabled="demo || Boolean(deletingSource)"
                title="Удалить все загруженные CSV отчёта"
                @click="clearRevitFiles"
              >
                Очистить
              </button>
            </div>
            <div v-if="uploadedRevit.length" class="settings-data-files">
              <div
                v-for="file in uploadedRevit"
                :key="file.name"
                class="settings-data-file"
                :data-file="file.name"
              >
                <span class="settings-data-file__name" :title="file.name">{{ file.name }}</span>
                <span class="settings-data-file__meta tiny">
                  {{ fmtBytes(file.size) }} · {{ fmtDateTime(file.updatedAt) }}
                </span>
                <button
                  type="button"
                  class="pbi-btn pbi-btn--xs pbi-btn--ghost settings-data-file__delete"
                  :disabled="demo || Boolean(deletingSource)"
                  :aria-label="`Удалить ${file.name}`"
                  title="Удалить CSV"
                  @click="deleteRevitFile(file)"
                >
                  ×
                </button>
              </div>
            </div>
          </div>

          <div class="settings-row settings-row--source">
            <div class="settings-row__text">
              <span class="settings-row__label">Экспликация продукта: сравнение помещений</span>
              <span class="settings-row__hint tiny">
                Excel-файл экспликации продукта (лист «Экспликация») для листа «Сопоставление
                помещений». Файл сохраняется для отчёта; можно загрузить новый вместо текущего
                или удалить.
                <template v-if="productSource === 'default' && productDefaultPath">
                  Сейчас используется файл по умолчанию: <code>{{ productDefaultPath }}</code>.
                </template>
                <template v-else-if="productSource === 'none'">Файл ещё не загружен.</template>
              </span>
            </div>
            <div class="settings-row__control">
              <input
                ref="productInput"
                class="settings-page__file-input"
                type="file"
                accept=".xlsx,.xlsm,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                aria-label="Выбрать Excel-файл экспликации"
                @change="onProductFileSelected"
              />
              <button
                type="button"
                class="pbi-btn pbi-btn--sm settings-page__upload-product"
                :disabled="demo || uploadingProduct || !hasReport"
                title="Загрузить экспликацию продукта в Excel и сохранить её для отчёта"
                @click="openProductPicker"
              >
                <span v-if="uploadingProduct" class="pbi-spinner pbi-spinner--sm" />
                <Icon v-else name="upload" :size="11" />
                {{ uploadingProduct ? 'Загружаю…' : 'Загрузить Excel' }}
              </button>
            </div>
            <div v-if="uploadedProduct" class="settings-data-files">
              <div class="settings-data-file" :data-file="uploadedProduct.name">
                <span class="settings-data-file__name" :title="uploadedProduct.name">
                  {{ uploadedProduct.name }}
                </span>
                <span class="settings-data-file__meta tiny">
                  {{ fmtBytes(uploadedProduct.size) }} · {{ fmtDateTime(uploadedProduct.updatedAt) }}
                </span>
                <button
                  type="button"
                  class="pbi-btn pbi-btn--xs pbi-btn--ghost settings-data-file__delete"
                  :disabled="demo || Boolean(deletingSource)"
                  :aria-label="`Удалить ${uploadedProduct.name}`"
                  title="Удалить экспликацию"
                  @click="deleteProductFile"
                >
                  ×
                </button>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section class="pbi-card settings-card" aria-label="Источник довносов">
        <header class="pbi-card__header">
          <Icon name="database" :size="13" class="settings-card__icon" />
          <h2 class="pbi-card__title">Источник довносов</h2>
        </header>
        <div class="pbi-card__body settings-card__body">
          <div class="settings-row">
            <div class="settings-row__text">
              <span class="settings-row__label">Откуда брать довносы</span>
              <span class="settings-row__hint tiny">
                «Этот сервис» — довносы из настроек отчёта; «Внешний» — дополнительные расчёты и
                значения листа «ТЭП» из «Квартального расчёта».
              </span>
            </div>
            <div class="settings-row__control">
              <div class="dovnos-source">
                <span class="dovnos-source__label" :class="{ 'is-active': !usingExternalDovnos }">Этот сервис</span>
                <button
                  type="button"
                  class="dovnos-source__switch settings-page__dovnos-switch"
                  role="switch"
                  :aria-checked="usingExternalDovnos ? 'true' : 'false'"
                  aria-label="Источник довносов: внешний сервис http://127.0.0.1:8770/"
                  :disabled="savingSource"
                  :title="
                    usingExternalDovnos
                      ? 'Сейчас выбран внешний сервис — нажмите, чтобы брать довносы из этого сервиса'
                      : 'Сейчас выбран этот сервис — нажмите, чтобы брать довносы из внешнего сервиса'
                  "
                  @click="toggleDovnosSource"
                >
                  <span class="dovnos-source__thumb" />
                </button>
                <span class="dovnos-source__label" :class="{ 'is-active': usingExternalDovnos }">
                  Внешний
                  <a
                    class="dovnos-source__url"
                    :href="EXTERNAL_DOVNOS_URL"
                    target="_blank"
                    rel="noopener noreferrer"
                    title="Открыть внешний сервис «Квартальный расчет»"
                  >127.0.0.1:8770</a>
                </span>
              </div>
            </div>
          </div>

          <div v-if="usingExternalDovnos" class="settings-row settings-row--external">
            <div class="settings-row__text">
              <span class="settings-row__label">Расчёт внешнего сервиса</span>
              <span class="settings-row__hint tiny">
                Пусто — автоматически: совпадение имени отчёта с объектом, иначе последний расчёт.
                На листах отчёта значения из внешнего сервиса показываются только для чтения.
              </span>
            </div>
            <div class="settings-row__control">
              <select
                class="pbi-input settings-page__external-calc"
                :value="calculationId"
                :disabled="savingCalculation || calculationsLoading"
                aria-label="Расчёт внешнего сервиса"
                @change="onCalculationChange"
              >
                <option value="">
                  {{ autoCalculation
                    ? `Авто — ${autoCalculation.project}${autoCalculation.date ? ' · ' + autoCalculation.date : ''}`
                    : 'Авто — последний расчёт' }}
                </option>
                <option
                  v-for="item in calculationOptions"
                  :key="item.calculationId"
                  :value="item.calculationId"
                >
                  {{ calculationLabel(item) }}
                </option>
              </select>
              <button
                type="button"
                class="pbi-btn pbi-btn--sm settings-page__refresh-calcs"
                :disabled="calculationsLoading"
                title="Перечитать список расчётов из внешнего сервиса"
                @click="refreshCalculations"
              >
                <span v-if="calculationsLoading" class="pbi-spinner pbi-spinner--sm" />
                <Icon v-else name="refresh" :size="11" />
                Обновить
              </button>
            </div>
            <div v-if="calculationsError" class="settings-row__status settings-row__status--error tiny">
              {{ calculationsError }}
            </div>
            <div
              v-else-if="selectedCalculationMissing"
              class="settings-row__status settings-row__status--warn tiny"
            >
              Выбранный расчёт не найден в списке внешнего сервиса — уберите выбор или обновите список.
            </div>
            <div v-else-if="calculationsLoading && !calculationsLoaded" class="settings-row__status tiny">
              Загружаю список расчётов внешнего сервиса…
            </div>
          </div>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped>
.settings-page {
  display: flex;
  flex-direction: column;
  gap: var(--pbi-gap);
  flex: 1;
  min-height: 0;
  overflow: auto;
}

.page-titlebar {
  display: flex;
  align-items: center;
  gap: 12px;
  flex: none;
  height: var(--pbi-page-title-h);
  padding: 0 12px;
  border-radius: var(--pbi-radius);
  background: linear-gradient(90deg, #12239e 0%, #1a3bb5 60%, #118dff 140%);
  color: #ffffff;
  box-shadow: 0 1px 2px rgba(18, 35, 158, 0.25);
}

.page-titlebar__title {
  font-family: var(--pbi-font-display);
  font-size: var(--pbi-fs-page-title);
  font-weight: 700;
  letter-spacing: 0.1px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.page-titlebar__meta {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-left: auto;
  min-width: 0;
  font-size: var(--pbi-fs-small);
  color: rgba(255, 255, 255, 0.82);
}

.page-titlebar__report {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.settings-page__body {
  display: flex;
  flex-direction: column;
  gap: var(--pbi-gap);
  width: 100%;
  max-width: 1120px;
}

.settings-card__icon {
  color: var(--pbi-accent-dark);
}

.settings-card__body {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 10px 12px;
}

.settings-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 16px;
}

.settings-row--external {
  padding-top: 10px;
  border-top: 1px solid var(--pbi-border);
}

.settings-row__text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  flex: 1 1 260px;
  min-width: 220px;
}

.settings-row__label {
  color: var(--pbi-fg);
  font-family: var(--pbi-font-semibold);
  font-size: var(--pbi-fs-body);
}

.settings-row__hint {
  color: var(--pbi-fg-2);
  line-height: 1.35;
}

.settings-row__control {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 6px;
  flex: none;
}

.settings-row__status {
  flex: 1 1 100%;
  color: var(--pbi-fg-2);
}

.settings-row__status--error {
  color: var(--pbi-bad);
}

.settings-row__status--warn {
  color: #7a6500;
}

.settings-card__result {
  flex: none;
  padding: 1px 7px;
  border-radius: 9px;
  background: var(--pbi-accent-soft);
  color: var(--pbi-accent-dark);
  white-space: nowrap;
}

.settings-card__draft {
  margin-left: 4px;
  padding: 0 4px;
  border-radius: 3px;
  background: rgba(217, 179, 0, 0.16);
  color: #7a6500;
  font-size: 9px;
}

.settings-page__export-xlsx {
  gap: 5px;
}

.settings-page__export-json,
.settings-page__export-table {
  color: var(--pbi-fg-2);
}

.settings-page__external-calc {
  min-width: 320px;
  max-width: 520px;
  height: 26px;
  font-size: var(--pbi-fs-small);
}

.settings-page__refresh-calcs {
  gap: 4px;
}

/* --- рычаг источника довносов --- */
.dovnos-source {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: var(--pbi-fs-small);
}

.dovnos-source__label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--pbi-fg-2);
  white-space: nowrap;
}

.dovnos-source__label.is-active {
  color: var(--pbi-fg);
  font-family: var(--pbi-font-semibold);
}

.dovnos-source__url {
  color: var(--pbi-hyperlink);
  text-decoration: none;
  font-family: var(--pbi-font);
}

.dovnos-source__url:hover {
  text-decoration: underline;
}

.dovnos-source__switch {
  position: relative;
  flex: none;
  width: 34px;
  height: 18px;
  padding: 0;
  border: 1px solid var(--pbi-border-strong);
  border-radius: 9px;
  background: var(--pbi-bg);
  transition: background 0.15s ease, border-color 0.15s ease;
  cursor: pointer;
}

.dovnos-source__switch[aria-checked='true'] {
  border-color: var(--pbi-accent);
  background: var(--pbi-accent);
}

.dovnos-source__switch:disabled {
  opacity: 0.6;
  cursor: default;
}

.dovnos-source__switch:focus-visible {
  outline: none;
  box-shadow: var(--pbi-focus);
}

.dovnos-source__thumb {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: #ffffff;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.28);
  transition: transform 0.15s ease;
}

.dovnos-source__switch[aria-checked='true'] .dovnos-source__thumb {
  transform: translateX(16px);
}

.settings-card__source-loading {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--pbi-fg-2);
}

.settings-row--source {
  align-items: flex-start;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--pbi-border);
}

.settings-row--source:last-child {
  padding-bottom: 0;
  border-bottom: none;
}

.settings-row--source code {
  font-family: var(--pbi-font);
  overflow-wrap: anywhere;
}

.settings-page__file-input {
  display: none;
}

.settings-data-files {
  display: flex;
  flex-direction: column;
  gap: 4px;
  flex: 1 1 100%;
  min-width: 0;
}

.settings-data-file {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  padding: 3px 5px 3px 8px;
  border: 1px solid var(--pbi-border);
  border-radius: var(--pbi-radius-sm);
  background: var(--pbi-bg);
  font-size: var(--pbi-fs-small);
}

.settings-data-file__name {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.settings-data-file__meta {
  flex: none;
  color: var(--pbi-fg-2);
  white-space: nowrap;
}

.settings-data-file__delete {
  flex: none;
  width: 22px;
  height: 20px;
  padding: 0;
  font-size: 15px;
  line-height: 1;
}

@media (max-width: 760px) {
  .settings-row__control {
    justify-content: flex-start;
    width: 100%;
  }

  .settings-page__external-calc {
    min-width: 0;
    width: 100%;
  }
}
</style>
