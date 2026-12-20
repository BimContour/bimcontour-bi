// Optional DWH adapter placeholder.
//
// The public distribution connects to Tangl Cloud only. Internal DWH connectors
// and environment-specific queries are intentionally not part of this repository.
// The exports keep the API surface expected by the routes and synchronization
// modules so that the "DWH" source is reported as unavailable.
const REASON = 'DWH-источник не включён в публичную сборку; используется Tangl Cloud';

function unavailable() {
  return { available: false, reason: REASON, checkedAt: new Date().toISOString() };
}

export function isConfigured() {
  return false;
}

export async function checkAvailability() {
  return unavailable();
}

export function clearProbeCache() {}

export async function listModels() {
  throw new Error(REASON);
}

export async function columns() {
  throw new Error(REASON);
}

export async function fetchTable() {
  throw new Error(REASON);
}
