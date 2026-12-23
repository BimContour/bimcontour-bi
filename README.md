# BimContour BI

BimContour BI is an open-source local BIM reporting service. It loads model data from **Tangl Cloud**
and **BimContour Storage** into SQLite, calculates quantities by report item, and displays them in a
matrix with two-way selection in a 3D viewer. BimContour Exporter sends Revit models to a local
BimContour Storage service.

[Project site](https://bimcontour.github.io/bimcontour-bi/) · [Architecture](docs/ARCHITECTURE.md) ·
[API](docs/API.md) · [Data and demo fixtures](docs/DATA.md) · [Contributing](CONTRIBUTING.md) ·
[Security](SECURITY.md)

The public release ships with synthetic demo data. The original private history, real project data,
tokens, company and model identifiers, internal URLs, and project screenshots and specifications
are excluded.

## Features

- **Report catalog** with independent report items, models, settings, snapshots, and version history.
  Report types include Budget, Clashes, and Interior Design.
- **Quantity matrix** with a four-level hierarchy (Group → 1C item → Tabula item → BIM item),
  filters, sorting, manual adjustments, completion status, and a list of model elements per item.
- **Report item builder** with AND/OR/NOT conditions on model fields, quantity formulas, column
  selection, previews, and semantic model import and export in JSON and XLSX.
- **Detail sheets** for Summary, Cast-in-Place Concrete, Facades, Doors, Rooms, Room Matching, and
  Technical and Economic Indicators. Doors, Rooms, and Room Matching synchronize selection across
  floor plans, tables, and the 3D viewer. Upload a product schedule from Excel for room matching.
- **Tangl Viewer** with multiple models, area selection, isolation, clipping, display controls,
  and element properties. Selection works in both directions between the viewer and the tables.
- **BimContour source** with model and version catalogs, field selection, synchronization, and
  [BimContour Viewer](https://github.com/BimContour/bimcontour-viewer) for meshes and bounding boxes.
  Reports keep separate model lists for Tangl and BimContour. Tables and 3D use the active source.
  Download calculated tables for all sheets from the report settings in Excel format.
- **Catalog preview** opens a BimContour model without adding it to a report. On the Models page,
  use **Open** or **Open 3D** on a version to navigate to `#/models/:modelId/:versionId`. Search
  selected element properties by instance, type, materials, or bounds in either the catalog or report viewer.
- **Local persistence** for SQLite data, report snapshots and versions, and browser caching. The
  service runs at `http://localhost:8790` and sends no telemetry.

## Quick start

Use Node.js 22 or newer and GNU Make. The npm scripts also work without Make.
`better-sqlite3` provides prebuilt binaries for common platforms.

```powershell
make setup      # Install dependencies, build the frontend, run checks and tests
make start      # Start the server in the background on http://localhost:8790
make open       # Open the application in a browser
```

`make restart-stack` restarts BimContour Storage and then BI. It uses `../bimcontour-storage`
or the path in `BIMCONTOUR_STORAGE_DIR`.

When the API is unavailable, the interface opens the built-in synthetic demo. To use Tangl,
supply a token issued by the Tangl Revit plugin in `%APPDATA%\Tangl\Revit\TanglExportRevit.cfg`
or through the path in `TANGL_CFG_PATH`. Keep the token out of Git.

### BimContour data source

| Component | Repository | Role |
|---|---|---|
| Revit export | [bimcontour-exporter](https://github.com/BimContour/bimcontour-exporter) | Exports elements, parameters, materials, and geometry from Revit |
| Storage and API | [bimcontour-storage](https://github.com/BimContour/bimcontour-storage) | Accepts exports and serves versions, catalog entries, rows, and geometry on `http://127.0.0.1:8788` |
| 3D preview | [bimcontour-viewer](https://github.com/BimContour/bimcontour-viewer) | Displays meshes or bounding boxes and selects elements by `ElNum` |

1. In BimContour Storage, run `npm install` and `npm start`. The default port is 8788.
   Set `BIMCONTOUR_STORAGE_URL` in BI if the Storage URL differs.
2. Install BimContour Exporter in Revit. Open a model and export it from the BimContour ribbon.
3. Switch the BI source to **BimContour**, refresh the data, and open Models. Synchronize the model,
   then add it to a report. The 3D view opens in BimContour Viewer.

BI marks BimContour unavailable when Storage is stopped. Tangl Cloud and the demo can still be used.
The BimContour source works without a Tangl token.

```powershell
make status
make sync MODELS="Example_Model_A Example_Model_B"
```

## Commands

| Command | Purpose |
|---|---|
| `npm run dev` / `make dev` | Run the server in the foreground on port 8790 |
| `npm run build` / `make build` | Build the Vue client into `web/dist` |
| `npm test` / `make test` | Run unit and API tests with synthetic data |
| `npm run check` / `make check` | Check the environment, files, JSON, and syntax |
| `make start` / `make stop` / `make status` | Manage the background server |
| `make sync MODELS="..."` | Synchronize selected Tangl models |
| `make clean` / `make clean-data CONFIRM=1` | Remove build output or delete the local database and uploads, respectively |

## Configuration

`PORT`, `HOST`, `BIMCONTOUR_DATA_DIR`, `BIMCONTOUR_STORAGE_URL`, `TANGL_CFG_PATH`,
`BIMCONTOUR_TANGL_COMPANY_ID`, `BIMCONTOUR_BI_DOVNOS_URL`, and `BIMCONTOUR_BI_PRODUCT_EXPLICATION`
can override the local defaults. Git excludes the default `data/` directory. The public build
uses Tangl Cloud and BimContour Storage. Storage has its own database and process. BI keeps
materialized `sync_sets` for reports in its own data directory.

## Stack and license

Node.js 24 · Fastify 5 · better-sqlite3 · Vue 3 · Vite 7 · Tangl Viewer · BimContour Viewer · Three.js.

The code uses the [MIT license](LICENSE). See the [Code of Conduct](CODE_OF_CONDUCT.md) and
[Security Policy](SECURITY.md) for community participation and private disclosure.
