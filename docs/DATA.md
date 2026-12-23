# Data, demo fixtures, and privacy

## Public release

The public release contains no production databases, real model exports, reports, snapshots, room
schedules, project screenshots, internal paths, company UUIDs, tokens, or real model lists.

Use the included synthetic data for local development and the demo.

- `server/seed/positions.seed.json` contains six example Summary report items.
- `server/seed/positions-tep.seed.json` contains four example technical and economic indicators.
- `server/seed/seed.meta.json` describes Tangl fields without any project-specific rules or values.
- `server/seed/semantic/*.json` contains minimal building, color, rate, and matching examples.
- `web/src/api/mock-articles.json` and `web/src/api/mock.js` power the browser demo when the API on
  port 8790 is unavailable. Their identifiers are fictional.

## Connect your own data

1. Start BI and create a report. It starts with the synthetic demo fixtures.
2. Replace items in the report item builder or customize `positions.seed.json` and
   `positions-tep.seed.json` under `server/seed/`. Items use `id`, `code`, `name`, `group`, `sheet`,
   `path` (four levels), `levels`, `sort`, `unit`, and `measure`, plus the filter and formula
   fields used in the existing fixtures.
3. Customize the detail sheet reference files in `server/seed/semantic/` for building order,
   room and door colors, reinforcement rates, facades, and the legend.
4. Adapt modules under `server/src/semantic/` to match any project-specific classifications.
5. For the `bimcontour` source, install [BimContour Exporter](https://github.com/BimContour/bimcontour-exporter),
   start [BimContour Storage](https://github.com/BimContour/bimcontour-storage) with `npm start` on
   port 8788, and export a Revit model. The exporter uses the same notation as the existing report
   formulas, including `Pars.*`, `Pars.Тип.Pars.*`, `Materials.N.Volume`, and `Boundings.*`.
   Lengths use millimeters, areas use square meters, volumes use cubic meters, and view geometry
   uses meters. Numeric values use invariant strings. Configure the Storage URL with
   `BIMCONTOUR_STORAGE_URL`. BI stores materialized report snapshots.
6. For Tangl, obtain a token through the Tangl Revit plugin. BI reads
   `%APPDATA%\Tangl\Revit\TanglExportRevit.cfg` or the path in `TANGL_CFG_PATH`. Keep that
   configuration, `.env` files, database dumps, exports, screenshots, and logs out of Git.

## Local files

BI uses `data/` or `BIMCONTOUR_DATA_DIR` for generated files.

- `data/bimcontour-bi.sqlite` holds the Tangl catalog cache, snapshots, reports, items, matches, and history.
- `data/raw/` holds raw Tangl responses for diagnostics.
- `data/reports/<id>/` holds uploaded XLSX schedules.
- `data/dwh/`, `data/ui/`, and `data/ref/` hold optional supporting files.

BimContour Storage keeps exports, versions, rows, geometry, and staging data in
`BIMCONTOUR_STORAGE_DATA_DIR`, which defaults to `data/` in its own checkout. Git ignores both data
directories. Check `git status`, `git diff --cached`, and the outgoing commit history before publishing a fork.

## Contributions

Use synthetic names and values. Keep project and personal data, internal addresses, real object
identifiers, and secrets out of contributions. See [Contributing](../CONTRIBUTING.md).
