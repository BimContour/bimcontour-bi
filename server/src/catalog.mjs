// In-memory cache of Tangl columnNames per model version + parsing for the constructor API.
import { fetchColumnNames } from './tangl.mjs';
import { fieldInfo } from './seeds.mjs';
import { createLogger } from './log.mjs';

const log = createLogger('catalog');

const cache = new Map(); // versionId -> { at, items, error }
const TTL_MS = 60 * 60 * 1000;

export async function getColumnNames(versionId, { force = false } = {}) {
  const hit = cache.get(versionId);
  if (hit && !force && Date.now() - hit.at < TTL_MS) {
    if (hit.error) throw hit.error;
    return hit.items;
  }
  try {
    const { items } = await fetchColumnNames(versionId);
    cache.set(versionId, { at: Date.now(), items });
    return items;
  } catch (e) {
    cache.set(versionId, { at: Date.now(), error: e });
    log.warn('columnNames недоступны', { versionId, error: e.message });
    throw e;
  }
}

export function clearColumnCache(versionId) {
  if (versionId) cache.delete(versionId);
  else cache.clear();
}

const BASE_OTHER = new Set(['Id', 'Guid', 'ElementGuid', 'Name', 'Type', 'Category', 'File']);

/** Build the constructor catalog payload: key/label/depth/kind/path. */
export function buildColumnsPayload(versionId, items) {
  const out = [];
  let i = 0;
  for (const key of items) {
    if (!key) continue;
    if (BASE_OTHER.has(key)) continue; // base columns are not construction parameters
    const info = fieldInfo(key);
    out.push(info);
    if (++i > 20000) break;
  }
  return { modelVersionId: versionId, count: out.length, items: out };
}
