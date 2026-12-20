# Security Policy

## Supported versions

The project supports the current `main` branch and the latest tagged release, when present.

## Reporting a vulnerability

Do not use public issues for security reports. Use GitHub private vulnerability reporting:

<https://github.com/BimContour/bimcontour-bi/security/advisories/new>

Include:

- the affected component, endpoint, or file;
- reproduction steps;
- impact and a possible attack vector;
- sanitized logs or a minimal proof of concept, when available.

Remove project data, customer names, real model identifiers, private screenshots, credentials, tokens,
and other sensitive information before sending a report. The project reviews reports as capacity
allows and does not offer a bug bounty.

## Scope

In scope:

- the Fastify API, synchronization, report calculation, and export modules under `server/src/`;
- the Vue client and the bundled demo mode under `web/src/`;
- local data storage, token handling, and uploaded report sources;
- the CI/Pages workflows and dependency supply chain of this repository.

Out of scope:

- vulnerabilities in Tangl Cloud, Tangl Viewer, or other third-party services and packages (report
  those to their maintainers);
- issues that require an already compromised local machine or administrator account;
- content-policy or support requests, which belong in the issue tracker.

## Local security model

BimContour BI is a single-user local service. The default bind address is `127.0.0.1:8790`. Do not
expose it to untrusted networks without adding authentication, TLS, and request-size limits appropriate
to your deployment. Tangl credentials are read from the Revit plugin config at runtime and must never
be committed; uploaded CSV/XLSX files and the SQLite database stay in the ignored `data/` directory.
