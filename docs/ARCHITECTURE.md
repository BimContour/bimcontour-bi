# BimContour BI architecture

BimContour BI is a local service for calculating BIM quantities and costs. It reads models from
Tangl Cloud or BimContour Storage, materializes snapshots in SQLite, and serves reports in the
browser. Client and server run on the same machine and BI sends no telemetry.

## Components

| Component | Location | Responsibility |
|---|---|---|
| HTTP API and synchronization | `server/src/` | Fastify routes, Tangl data requests, normalization, SQLite, reporting, and export |
| BimContour adapter | `server/src/sources/bimcontour.mjs` | Storage client for the catalog, fields, rows, and viewer geometry |
| Calculation domain | `server/src/domain/` | Condition trees, formulas, classification, and completion status |
| Detail sheets | `server/src/semantic/` and `server/src/semantic-pages.mjs` | Concrete, facades, doors, rooms, and schedule matching |
| Demo fixtures | `server/seed/` | Synthetic report items, fields, and reference tables |
| Web client | `web/` | Vue and Vite report catalog, item builder, matrix, and 3D viewer |
| CLI | `tools/cli/` | Installation, server control, checks, synchronization, and token status |
| Static site | `site/` | GitHub Pages project overview and quick start |
| Tests | `tests/` | Node.js domain, API, and synthetic report scenarios |

### Related BimContour services

| Component | Repository | Responsibility |
|---|---|---|
| Revit export | [bimcontour-exporter](https://github.com/BimContour/bimcontour-exporter) | Reads Revit elements, parameters, materials, and geometry and uploads them in batches |
| Storage and API | [bimcontour-storage](https://github.com/BimContour/bimcontour-storage) | Fastify and SQLite service on port 8788 for export sessions, immutable versions, rows, and geometry |
| 3D preview | [bimcontour-viewer](https://github.com/BimContour/bimcontour-viewer) | Vue and Three.js viewer for meshes and bounds with ElNum selection. BI includes a copy in `web/src/components/bimcontour-viewer/`. |

Storage owns the full BimContour model catalog, versions, and geometry. BI materializes only the
rows needed for a report into its own `sync_sets` and `elements` snapshot.

## Data flow

1. `tools/cli/sync.mjs` or the web client submits `POST /api/sync` for selected models. For Tangl,
   the server loads the Revit plugin token at runtime and requests version metadata.
2. `server/src/sync.mjs` requests fields in batches of 20, handles pending results marked `PENDING`,
   persists elements, and creates an immutable `sync_sets` record.
3. Each report stores items in `report_positions`, a type projection in `report_types`, dataset
   snapshots in `report_sets`, and classification results in `report_matches`. A later model or
   item edit leaves previous snapshots and saved report versions intact.
4. Recalculation evaluates report item conditions on element fields, computes quantities with
   formulas, and aggregates matches by the `path` and `levels` hierarchy.
5. The client fetches prepared data through REST, caches it in IndexedDB or localStorage, and
   links selected report rows to 3D elements.

### BimContour source

1. The Revit add-in opens `POST /api/exports` in Storage, uploads row chunks and optional geometry,
   and publishes the version with `POST /api/exports/:id/complete`. The catalog exposes it after
   completion. Later exports of the same Revit ProjectGuid add new versions.
2. `PUT /api/sources/active` selects `bimcontour`. BI then reads models, versions, and columns from
   Storage and checks `/api/summary` for availability.
3. `POST /api/sync` uses Storage's `POST /api/versions/:id/table` in place of Tangl's `getTable`.
   BI records `source:"bimcontour"` on the dataset. Report calculations and export then use
   the same pipeline as Tangl. BI keeps no raw BimContour response in `data/raw`.
4. With Tangl active, the Summary sheet uses Tangl Viewer. With BimContour active and a report
   containing BimContour models, BI embeds BimContour Viewer and proxies pages through
   `GET /api/viewer/bimcontour/geometry`. The browser only connects to BI on port 8790.
   The matrix, item element lists, and scene exchange selection using ElNum. Tables, plans,
   3D, and Excel export read the report's datasets for the active source.

## Report items and formulas

A matrix row has a report item with:

- `code`, `name`, `group`, `sheet`, `path`, `levels`, and `sort` for placement and ordering.
- `conditions` as an `and`, `or`, or `not` tree with `{ field, operator, value }` leaves.
- `formula` in Excel-like syntax. Use square brackets around fields, as in `[Pars.Объем]`.
- `fields` for additional columns in the item element list.
- `measure`, `unit`, and `enabled` for measurement, units, and whether the item participates.

An empty condition tree produces no automatic match. Manual technical and economic indicators
can be entered as adjustments without a model. Edit the fixtures under `server/seed/` to use
a different default catalog. See [Data and demo fixtures](DATA.md).

## Detail sheets

Server modules under `server/src/semantic/` implement the semantic model calculations.

- **Cast-in-Place Concrete** calculates volumes and reinforcement consumption by building and floor
  using configured rates.
- **Facades** uses a three-level classification and includes key metrics and insulation layout.
- **Doors** reports floor-level data, sizes, and the color legend.
- **Rooms, Doors, and Plans** use BIM attributes and geometry and synchronize plan, table, and 3D
  selection by model version and element number.
- **Room Matching** compares an Excel product schedule with Revit rooms by building, floor, and room
  number, then groups matches and discrepancies by purpose.

The sample rates, colors, building order, and mappings under `server/seed/semantic/` are synthetic.

## Storage and isolation

- `BIMCONTOUR_DATA_DIR` overrides the default `data/` directory.
- `data/bimcontour-bi.sqlite` holds BI snapshots, reports, and items. Raw Tangl responses go into
  `data/raw` and report uploads go into `data/reports/<id>/`. Git excludes the data directory.
- The separate Storage process keeps original BimContour exports, versions, and geometry in
  `BIMCONTOUR_STORAGE_DATA_DIR`, defaulting to its own `data/`.
- The Tangl token is read from `%APPDATA%\Tangl\Revit\TanglExportRevit.cfg` or `TANGL_CFG_PATH`
  at runtime. The status route reports token metadata without the token value.
- The public build uses no corporate identifiers, endpoints, or model data. The external DWH adapter
  is disabled.

## Web client

`web/src/api/index.js` uses the Fastify API when `GET /api/health` is available and otherwise
falls back to the synthetic implementation in `web/src/api/mock.js`. Both implementations share an
API contract. `npm run build` emits the Vite client to `web/dist` for Fastify to serve as static files.
