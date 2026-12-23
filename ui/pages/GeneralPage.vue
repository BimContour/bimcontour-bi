<script setup>/* PLATFORM_SETUP */</script>

<template>
  <div class="general-page">
    <!-- заголовок страницы, как текстовое поле 16pt bold в отчёте Power BI -->
    <div class="page-titlebar">
      <h1 class="page-titlebar__title">{{ pageTitle }}</h1>
      <div class="page-titlebar__meta">
        <span
          v-if="externalDovnos"
          class="page-titlebar__external"
          title="Довносы и значения ТЭП берутся из внешнего сервиса «Квартальный расчет» (только чтение). Источник меняется на странице «Настройки»."
        >
          Довносы: внешний сервис
        </span>
        <span
          v-for="name in unsyncedNames"
          :key="name"
          class="page-titlebar__unsynced"
          :title="'Модель не загружена: ' + name + '. Нажмите «Обновить данные» рядом со списком моделей.'"
        >
          не загружено: {{ name }}
        </span>
        <span v-if="demo" class="pbi-badge pbi-badge--warn">Демо-данные</span>
      </div>
    </div>

    <!-- срез «Корпус» + выбор моделей отчёта (вне отчёта пикера нет) -->
    <div class="page-toolbar">
      <BuildingSlicer :buildings="buildings" :active="appState.building" @select="setBuilding" />
      <span class="pbi-card__spacer" />
      <ModelPicker class="page-toolbar__models" />
    </div>

    <!-- матрица + вьюер: между панелями одна вертикальная палочка, за которую тянут -->
    <SplitPane
      class="general-grid"
      :storage-key="SPLIT_STORAGE_KEY"
      :default-ratio="0.56"
      :min-first="360"
      :min-second="380"
      :min-container="820"
      stack-query="(max-width: 1100px), (max-height: 640px)"
      label="Ширина таблицы статей и 3D-вьюера"
    >
      <template #first>
        <section class="pbi-card general-grid__matrix">
          <header class="pbi-card__header">
            <span class="pbi-card__title">{{ matrixTitle }}</span>
            <span class="pbi-badge pbi-badge--muted">{{ positionsLabel }}</span>
            <span class="pbi-card__spacer" />
            <input
              class="pbi-input pbi-input--search matrix-toolbar__search"
              placeholder="Поиск по статьям"
              :value="appState.search"
              @input="onSearchInput"
            />
            <label class="pbi-check" title="Скрыть статьи без элементов и без BIM">
              <input
                type="checkbox"
                :checked="!appState.includeEmpty"
                @change="onIncludeEmptyChange"
              />
              Скрыть пустые
            </label>
            <button
              type="button"
              class="pbi-btn pbi-btn--sm"
              title="Развернуть все уровни"
              @click="matrixRef?.expandAll()"
            >
              <Icon name="expandAll" :size="12" />
              Развернуть
            </button>
            <button
              type="button"
              class="pbi-btn pbi-btn--sm"
              title="Свернуть все уровни"
              @click="matrixRef?.collapseAll()"
            >
              <Icon name="collapseAll" :size="12" />
              Свернуть
            </button>
          </header>
          <MatrixTable
            ref="matrixRef"
            :rows="rows"
            :loading="appState.generalLoading"
            :error="appState.generalError"
            :search="appState.search"
            :hide-empty="!appState.includeEmpty"
            :dovnos-editable="general?.dovnosEditable !== false"
            :dovnos-external="externalDovnos"
            :selected-row-id="appState.selection.rowId"
            :empty-title="emptyTitle"
            :empty-text="emptyText"
            :empty-action="emptyAction"
            @select="onSelect"
            @open-elements="onOpenElements"
            @dovnos-change="onDovnosChange"
            @retry="loadGeneral"
            @empty-action="onEmptyAction"
          />
        </section>
      </template>

      <template #second>
        <div class="general-grid__viewer">
          <ReportViewerSlot :building="appState.building" />
        </div>
      </template>
    </SplitPane>
  </div>
</template>

<style scoped>
.general-page {
  display: flex;
  flex-direction: column;
  gap: var(--pbi-gap);
  flex: 1;
  min-height: 0;
}

/* --- заголовок страницы (стиль текстового поля PBI: 16pt bold, тёмно-синяя плашка) --- */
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
  font-size: var(--pbi-fs-small);
  color: rgba(255, 255, 255, 0.82);
  min-width: 0;
}

.page-titlebar__unsynced {
  display: inline-flex;
  align-items: center;
  height: 18px;
  padding: 0 7px;
  border: 1px solid rgba(255, 196, 0, 0.65);
  border-radius: 9px;
  background: rgba(255, 196, 0, 0.2);
  color: #ffe9a6;
  font-size: var(--pbi-fs-label);
  white-space: nowrap;
}

.page-titlebar__external {
  display: inline-flex;
  align-items: center;
  height: 18px;
  padding: 0 7px;
  border: 1px solid rgba(255, 255, 255, 0.45);
  border-radius: 9px;
  background: rgba(255, 255, 255, 0.14);
  color: #ffffff;
  font-size: var(--pbi-fs-label);
  white-space: nowrap;
}

/* --- срез --- */
.page-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
  min-height: 28px;
  padding: 0 2px;
}

.page-toolbar__models {
  flex: none;
}

/* --- панели страницы: таблица статей | палочка-разделитель | 3D-вьюер --- */
.general-grid__matrix,
.general-grid__viewer {
  flex: 1 1 auto;
  min-height: 0;
  overflow: hidden;
}

.general-grid__viewer {
  display: flex;
  min-width: 0;
}

.matrix-toolbar__search {
  width: 190px;
  height: 24px;
  font-size: var(--pbi-fs-small);
}

@media (max-width: 1280px) {
  .matrix-toolbar__search {
    width: 140px;
  }
  .page-titlebar__title {
    font-size: 18px;
  }
}

@media (max-width: 1100px), (max-height: 640px) {
  .general-page {
    min-height: 900px;
  }
  .general-grid__viewer {
    min-height: 480px;
  }
}
</style>

