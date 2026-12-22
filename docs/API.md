# REST API BimContour BI

Базовый URL локального сервера: `http://localhost:8790/api`. Формат — JSON UTF-8. Ошибки имеют вид
`{ "error": { "code": "...", "message": "...", "details"?: ... } }` и HTTP-статус 4xx/5xx.

Аутентификация между браузером и локальным сервером не требуется. Доступ к Tangl Cloud выполняется
сервером с токеном из конфигурации Revit-плагина. Второй источник — **BimContour Storage** —
отдельный локальный сервис (по умолчанию `http://127.0.0.1:8788`); BI обращается к нему как
HTTP-клиент, своего хранилища выгрузок и приёма файлов у BI нет. Публичный репозиторий не содержит
реальных токенов и идентификаторов компаний.

## Служебные методы

| Метод | Путь | Назначение |
|---|---|---|
| GET | `/health` | Проверка доступности и uptime |
| GET | `/status` | Статус токена (без секрета), источников (`sources.bimcontour` содержит `available`, `models`, `versions`, `elements`, `geometryElements`, `uploading`, `updatedAt`), БД и синхронизированных наборов |
| POST | `/status/refresh-token` | Перечитать конфигурацию токена и обновить статус |
| GET | `/sources/active` | Активный источник данных и доступность `tangl` / `bimcontour` / `dwh` |
| PUT | `/sources/active` | Переключить источник: `{"source":"tangl"}` или `{"source":"bimcontour"}`. Если хранилище BimContour не запущено — `409 bimcontour_unavailable`. DWH в публичной сборке недоступен (`409 dwh_not_available`) |

## Модели и синхронизация

| Метод | Путь | Назначение |
|---|---|---|
| GET | `/models` | Каталог моделей активного источника: поиск, сортировка, страницы. Для `bimcontour` `source:"bimcontour"`, у каждой версии дополнительно `geometryElements` |
| GET | `/models/:modelId/versions` | Версии выбранной модели (id BimContour начинаются с `bc-`, версии — с `bcv-`) |
| GET | `/columns?modelVersionId=…` | Каталог полей версии; для версии BimContour читается из хранилища |
| POST | `/sync` | Запустить синхронизацию: `{"source":"tangl"|"bimcontour","items":[{"modelId":"…","versionId":"…"}],"options":{"force":false}}`. Без `source` берётся активный источник |
| GET | `/sync/jobs/:jobId` | Состояние задачи синхронизации |
| GET | `/sync/jobs/:jobId/events` | Поток событий задачи (Server-Sent Events) |
| GET | `/sync/sets` | Сохранённые наборы данных |
| DELETE | `/sync/sets/:setId` | Удалить набор, если он не используется отчётами |
| GET | `/viewer/session?versionId=…` | Параметры сессии Tangl Viewer (только версии Tangl; для `bcv-…` — `409 viewer_unsupported`) |
| GET | `/viewer/bimcontour/geometry?versionId=bcv-…&offset=0&limit=2000` | Прокси геометрии BimContour Viewer из хранилища: меши/боксы, метаданные элементов (`guid`, `elNum`, `name`, `category`, `triangles`) |
| GET | `/viewer/bimcontour/element?versionId=bcv-…&elNum=…` (или `&guid=…`) | Прокси свойств элемента BimContour для панели свойств вьюера и предпросмотра модели из каталога |

Имена моделей в запросе синхронизации передаёт пользователь; в репозитории нет списка реальных
моделей по умолчанию.

### Как BI читает BimContour

Источник `bimcontour` — это отдельный сервис [BimContour Storage](../README.md):

1. `GET /api/models?allVersions=1` — каталог и версии; `GET /api/versions/:id/columns` — поля;
2. `POST /api/sync` с `source:"bimcontour"` запускает обычный конвейер `sync.mjs`: для каждой
   порции запрошенных полей BI вызывает `POST /api/versions/:id/table` хранилища, склеивает строки
   и создаёт неизменяемый набор `sync_sets` с `source:"bimcontour"` в собственном SQLite;
3. `GET /api/viewer/bimcontour/geometry` проксирует страницы `/api/versions/:id/geometry`
   хранилища для встроенного BimContour Viewer;
4. отчёты, версии, матрица и «Элементы статьи» работают одинаково для обоих источников.

Приём выгрузок Revit-плагина (`/api/exports…`), хранение версий и геометрии — контракт
[BimContour Storage](https://github.com/BimContour/bimcontour-storage/blob/main/docs/API.md),
а не BI. Если хранилище недоступно, `/api/models` активного источника `bimcontour` и `POST /api/sync`
отвечают `503 bimcontour_unavailable`.

## Отчёты

| Метод | Путь | Назначение |
|---|---|---|
| GET / POST | `/reports` | Реестр отчётов / создание отчёта |
| GET / PUT | `/reports/:reportId` | Детали и настройки отчёта |
| POST | `/reports/:reportId/recalculate` | Пересчитать совпадения по текущим позициям и снимку |
| POST | `/reports/:reportId/refresh` | Обновить снимок данных моделей отчёта |
| PUT | `/reports/:reportId/models` | Выбрать модели активного источника или источника из поля `source` |
| GET | `/reports/:reportId/export.xlsx` | Скачать таблицы отчёта по моделям активного источника |
| POST / PUT / DELETE | `/reports/:reportId/sheets…` | Управление листами отчёта |
| GET / POST | `/reports/:reportId/versions` | История версий / сохранить версию вручную |
| GET | `/reports/:reportId/versions/:versionIndex` | Детали версии |
| POST | `/reports/:reportId/versions/:versionIndex/restore` | Восстановить версию |

## Позиции и экспорт

| Метод | Путь | Назначение |
|---|---|---|
| GET / PUT | `/reports/:reportId/positions` | Получить / сохранить справочник позиций |
| POST | `/reports/:reportId/positions/seed` | Сбросить позиции из демо-сида |
| POST | `/reports/:reportId/positions/preview` | Предпросмотр классификации по позициям |
| DELETE | `/reports/:reportId/positions/:positionId` | Удалить позицию |
| POST | `/reports/:reportId/positions/export` | Экспорт семантической модели (JSON/XLSX) и таблиц параметров |

Формат экспорта семантической модели: `bimcontour-bi/report-model` версии 1.

## Матрица, элементы и детальные листы

| Метод | Путь | Назначение |
|---|---|---|
| GET | `/reports/:reportId/report/general` | Матрица листа «Общее»: строки, итоги, KPI, срезы |
| GET | `/reports/:reportId/report/elements` | Элементы выбранной статьи или среза |
| GET | `/reports/:reportId/report/elements/ids` | Идентификаторы элементов для выделения во вьюере |
| GET | `/reports/:reportId/report/building-elements` | Элементы выбранного корпуса |
| GET | `/reports/:reportId/report/selection-index` | Индекс выбора для 3D-вьюера |
| GET | `/reports/:reportId/pages/:page` | Данные детального листа (`monolith`, `facade`, `doors`, `premises`, `comparison`) |
| GET | `/reports/:reportId/pages/:page/elements` | Элементы выбранного узла детального листа |
| GET | `/reports/:reportId/pages/:page/plan` | Данные SVG-плана помещений/дверей |
| GET | `/reports/:reportId/tangl-plan-elements` | Атрибуты элементов выбранных наборов Tangl для среза геометрии в браузере |

## Источники отчёта и довносы

| Метод | Путь | Назначение |
|---|---|---|
| GET | `/reports/:reportId/data-sources` | Какие файлы Revit CSV и экспликации загружены |
| POST / DELETE | `/reports/:reportId/data-sources/revit-csv` | Загрузка / удаление CSV Revit |
| POST / DELETE | `/reports/:reportId/data-sources/product-explication` | Загрузка / удаление экспликации Excel |
| GET | `/dovnos-external/calculations` | Список расчётов внешнего сервиса (если он настроен) |

## Переменные окружения

| Переменная | Назначение |
|---|---|
| `PORT`, `HOST` | Адрес локального сервера (по умолчанию `127.0.0.1:8790`) |
| `BIMCONTOUR_DATA_DIR` | Каталог SQLite, логов и загруженных файлов (по умолчанию `data/`) |
| `BIMCONTOUR_STORAGE_URL` | Адрес BimContour Storage (по умолчанию `http://127.0.0.1:8788`); только чтение, токен не требуется |
| `TANGL_CFG_PATH` | Путь к конфигу Revit-плагина Tangl с токеном |
| `BIMCONTOUR_TANGL_COMPANY_ID` | Необязательный запасной ID компании, если его нет в JWT/конфиге |
| `BIMCONTOUR_BI_DOVNOS_URL` | Адрес внешнего сервиса довносов (по умолчанию локальный `:8770`) |
| `BIMCONTOUR_BI_REVIT_ROOMS_DIR` | Запасной каталог CSV Revit, если файлы не загружены в отчёт |
| `BIMCONTOUR_BI_PRODUCT_EXPLICATION` | Запасной путь к экспликации Excel |
| `BIMCONTOUR_BI_URL` | Адрес API для CLI (`tools/cli/server.mjs`, `sync.mjs`) |

Полную схему запросов и ответов удобнее смотреть в обработчиках `server/src/routes.mjs` и в
клиентском API `web/src/api/index.js`.
