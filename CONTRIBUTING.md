# Contributing to BimContour BI

BimContour BI is an open-source local BIM reporting service. Contributions are welcome through focused
issues and pull requests.

## Before contributing

- The [Code of Conduct](CODE_OF_CONDUCT.md) applies to every community space.
- Read [SECURITY.md](SECURITY.md) before reporting a vulnerability. Do not disclose security issues
  in public issues or pull requests.
- Search existing issues before opening a new one.
- Write repository documentation and commit messages in English. Preserve literal labels from the
  application when needed to identify a control or field.

## Development environment

The project requires Node.js 22 or newer. `better-sqlite3` ships prebuilt binaries for common
platforms, so a C++ compiler is normally not needed. On Windows, `make` is available through Git for
Windows; npm scripts work on any supported platform.

```powershell
make install
make build
make test
make check
```

Without `make`, run `node tools/cli/install_deps.mjs`, `npm run build --prefix web`,
`npm test`, and `npm run check`.

The test suite and the built-in demo use only synthetic data. No Tangl token or network access is
needed for the default checks. A real synchronization needs a Tangl Cloud token supplied locally by
the Revit plugin; never commit that token.

## Change workflow

- Start a feature branch from `main`; keep each pull request focused and reference related issues.
- Add or update tests when changing calculations, API behavior, synchronization, or report storage.
- Rebuild the frontend when touching files in `web/`; `web/dist` is generated and not committed.
- Describe checks that could not be run locally, especially checks that require Revit or live Tangl.
- Do not enable telemetry, external analytics, or network calls that send local project data.

The `Protect main` ruleset enforces these conditions:

- Direct pushes to `main` are rejected.
- The required check is `build-and-test` (GitHub Actions workflow `CI`).
- A pull request must be up to date with `main`.
- Merges preserve a linear history; merge commits are disabled, squash and rebase merges are available.
- The ruleset blocks force pushes and branch deletion.
- The project has one maintainer, so the ruleset does not require a formal approval from a second reviewer.

## Prohibited content

The repository is public. Commits, issues, pull requests, screenshots, fixtures, and documentation must
not include:

- production project data: customer names, object names, model or element identifiers, real volumes or
  prices, internal file shares, private exports, or screenshots of working reports;
- secrets and local configuration: tokens, passwords, API keys, `.env` files, databases, CSV/XLSX
  exports, or logs;
- personal data beyond the maintainer contacts intentionally published by BimContour.

Use fictional names and values, the synthetic demo seed under `server/seed/`, or minimal hand-written
fixtures. Do not add binary screenshots to the repository; the public demo intentionally ships without
project screenshots.

## License

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE).
