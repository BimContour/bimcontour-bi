# BimContour BI

BimContour BI is an open-source local BIM reporting service. It loads models from BimContour Storage into SQLite and provides quantity reports, detail sheets, and an interactive 3D viewer. BimContour Exporter sends Revit models to Storage.

## Quick start

Use Git and Node.js 24.

```sh
git clone --recurse-submodules https://github.com/BimContour/bimcontour-bi.git
cd bimcontour-bi
node platform/build.mjs
cd generated
npm ci
npm ci --prefix web
npm run build
npm test
npm start
```

Open <http://localhost:8790>. For live model data, start [BimContour Storage](https://github.com/BimContour/bimcontour-storage) on port 8788 and export a model with [BimContour Exporter](https://github.com/BimContour/bimcontour-exporter). Set `BIMCONTOUR_STORAGE_URL` if Storage runs at a different address.

## Sources and local data

The product UI and adapter are in `ui/` and `adapter/`. The product pins the [shared geometry engine](https://github.com/BimContour/bimcontour-viewer) in the viewer submodule. The shared application is in the [BI Platform](https://github.com/BimContour/bimcontour-bi-platform) submodule. After pulling an update, run `git submodule update --init` and regenerate the application with `node platform/build.mjs`.

Keep runtime data in a separate directory by setting `BIMCONTOUR_DATA_DIR` before starting the server. Preserve existing runtime data before replacing the generated application. The repository ships with synthetic demo data.

See the [API reference](docs/API.md), [contributing guide](CONTRIBUTING.md), and [security policy](SECURITY.md). The project uses the [MIT license](LICENSE).
