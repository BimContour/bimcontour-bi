# BimContour BI REST API

The local base URL is `http://localhost:8790/api`. Requests and responses use UTF-8 JSON.
Errors return a 4xx or 5xx status and `{ "error": { "code": "...", "message": "...", "details"?: ... } }`.

The browser talks to the local BI server without authentication. The server uses a token from the
Tangl Revit plugin to reach Tangl Cloud. BimContour Storage is a separate local HTTP service
at `http://127.0.0.1:8788` by default. Storage handles model uploads.

## Service

| Method | Path | Purpose |
|---|---|---|
| GET | `/health` | Availability and uptime |
| GET | `/status` | Token status, source status, database, and synchronized sets. `sources.bimcontour` includes `available`, `models`, `versions`, `elements`, `geometryElements`, `uploading`, and `updatedAt`. |
| POST | `/status/refresh-token` | Reload the token configuration |
| GET | `/sources/active` | Active source and availability of `tangl`, `bimcontour`, and `dwh` |
| PUT | `/sources/active` | Switch using `{"source":"tangl"}` or `{"source":"bimcontour"}`. Returns `409 bimcontour_unavailable` when Storage is offline and `409 dwh_not_available` for DWH in the public build. |

## Models and synchronization

| Method | Path | Purpose |
|---|---|---|
| GET | `/models` | Search, sort, and page through the active source catalog. BimContour results carry `source:"bimcontour"` and `geometryElements` per version. |
| GET | `/models/:modelId/versions` | List versions. BimContour IDs start with `bc-` for models and `bcv-` for versions. |
| GET | `/columns?modelVersionId=...` | Catalog of fields. BI retrieves BimContour fields from Storage. |
| POST | `/sync` | Start synchronization. Send `{"source":"bimcontour","items":[{"modelId":"bc-example","versionId":"bcv-example"}],"options":{"force":false}}` or use the analogous Tangl payload. Omit `source` to use the active source. |
| GET | `/sync/jobs/:jobId` | Sync job status |
| GET | `/sync/jobs/:jobId/events` | Sync events streamed through Server-Sent Events |
| GET | `/sync/sets` | Saved datasets |
| DELETE | `/sync/sets/:setId` | Delete a dataset if reports do not reference it |
| GET | `/viewer/session?versionId=...` | Tangl Viewer session. A BimContour version returns `409 viewer_unsupported`. |
| GET | `/viewer/bimcontour/geometry?versionId=bcv-example&offset=0&limit=2000` | Proxy mesh or bounding-box pages, including `guid`, `elNum`, `name`, `category`, and `triangles`. |
| GET | `/viewer/bimcontour/element?versionId=bcv-example&elNum=...` (or `&guid=...`) | Proxy properties for the viewer and catalog model preview. |

### How BI reads BimContour Storage

1. BI reads the model and version catalog from `GET /api/models?allVersions=1` and the available
   fields from `GET /api/versions/:id/columns` on Storage.
2. `POST /api/sync` uses the same `sync.mjs` pipeline for BimContour. It requests selected columns
   in batches through Storage's `POST /api/versions/:id/table`, joins the rows, and creates an
   immutable SQLite `sync_sets` record with `source:"bimcontour"`.
3. `GET /api/viewer/bimcontour/geometry` proxies pages of `/api/versions/:id/geometry` to the viewer.
4. Reports, versions, the matrix, and item elements use the same BI APIs for both sources.

See the [Storage API](https://github.com/BimContour/bimcontour-storage/blob/main/docs/API.md)
for Revit uploads, published versions, and geometry. If Storage is offline and BimContour is
active, `GET /api/models` and `POST /api/sync` return `503 bimcontour_unavailable`.

## Reports

| Method | Path | Purpose |
|---|---|---|
| GET / POST | `/reports` | List or create reports |
| GET / PUT | `/reports/:reportId` | Read or change report details and settings |
| POST | `/reports/:reportId/recalculate` | Recalculate matches using the current items and snapshot |
| POST | `/reports/:reportId/refresh` | Refresh the report model snapshot |
| PUT | `/reports/:reportId/models` | Choose models for the active source or the request's `source` |
| GET | `/reports/:reportId/export.xlsx` | Download report tables for the active source's models |
| POST / PUT / DELETE | `/reports/:reportId/sheets...` | Manage report sheets |
| GET / POST | `/reports/:reportId/versions` | List report versions or save a version manually |
| GET | `/reports/:reportId/versions/:versionIndex` | Get version details |
| POST | `/reports/:reportId/versions/:versionIndex/restore` | Restore a version |

## Report items and export

| Method | Path | Purpose |
|---|---|---|
| GET / PUT | `/reports/:reportId/positions` | Read or save report items |
| POST | `/reports/:reportId/positions/seed` | Reset items to the demo fixture |
| POST | `/reports/:reportId/positions/preview` | Preview classification |
| DELETE | `/reports/:reportId/positions/:positionId` | Remove one item |
| POST | `/reports/:reportId/positions/export` | Export the semantic model (JSON/XLSX) and parameter tables |

The semantic model format is `bimcontour-bi/report-model`, version 1.

## Matrix, elements, and detail sheets

| Method | Path | Purpose |
|---|---|---|
| GET | `/reports/:reportId/report/general` | Summary matrix rows, totals, KPIs, and slices |
| GET | `/reports/:reportId/report/elements` | Elements for a report item or slice |
| GET | `/reports/:reportId/report/elements/ids` | Element identifiers for viewer selection |
| GET | `/reports/:reportId/report/building-elements` | Elements for a selected building |
| GET | `/reports/:reportId/report/selection-index` | Selection index for the 3D viewer |
| GET | `/reports/:reportId/pages/:page` | Detail data for `monolith`, `facade`, `doors`, `premises`, or `comparison` |
| GET | `/reports/:reportId/pages/:page/elements` | Elements for a selected node on a detail sheet |
| GET | `/reports/:reportId/pages/:page/plan` | BimContour SVG floor plan data. Tangl constructs its plane cut in the browser. |
| GET | `/reports/:reportId/tangl-plan-elements` | Element attributes for browser-side Tangl geometry cuts |

## Report data sources and adjustments

| Method | Path | Purpose |
|---|---|---|
| GET | `/reports/:reportId/data-sources` | Read the uploaded product schedule |
| POST / DELETE | `/reports/:reportId/data-sources/product-explication` | Upload or remove the Excel schedule |
| GET | `/dovnos-external/calculations` | List calculations from the optional adjustment service |

## Environment variables

| Variable | Purpose |
|---|---|
| `PORT`, `HOST` | Local server address, default `127.0.0.1:8790` |
| `BIMCONTOUR_DATA_DIR` | SQLite, logs, and uploads, default `data/` |
| `BIMCONTOUR_STORAGE_URL` | Read-only Storage client URL, default `http://127.0.0.1:8788` |
| `TANGL_CFG_PATH` | Revit plugin configuration containing the token |
| `BIMCONTOUR_TANGL_COMPANY_ID` | Optional fallback company ID when the JWT or config omits it |
| `BIMCONTOUR_BI_DOVNOS_URL` | External adjustment service address, default local port 8770 |
| `BIMCONTOUR_BI_PRODUCT_EXPLICATION` | Fallback path to the Excel product schedule |
| `BIMCONTOUR_BI_URL` | CLI API URL for `tools/cli/server.mjs` and `sync.mjs` |

The route implementations and client schema are in `server/src/routes.mjs` and `web/src/api/index.js`.
