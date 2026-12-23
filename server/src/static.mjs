// Static serving of the built frontend (web/dist) — checked on every request so a fresh
// `npm run build` in web/ is picked up without restarting the server.
import fs from 'node:fs';
import path from 'node:path';
import { WEB_DIST } from './config.mjs';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.bin': 'application/octet-stream',
  '.txt': 'text/plain; charset=utf-8',
};

export function distIndexPath() {
  return path.join(WEB_DIST, 'index.html');
}

export function hasDist() {
  try {
    return fs.statSync(distIndexPath()).isFile();
  } catch {
    return false;
  }
}

/**
 * Serve a static file from web/dist (with SPA fallback to index.html).
 * Returns true when the request was handled.
 */
export function tryServeStatic(req, reply) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  const url = String(req.url || '/');
  if (url.startsWith('/api')) return false;
  const index = distIndexPath();
  let indexStat;
  try {
    indexStat = fs.statSync(index);
    if (!indexStat.isFile()) return false;
  } catch {
    return false;
  }

  const rawPath = decodeURIComponent(url.split('?')[0].split('#')[0] || '/');
  const normalized = path.normalize(path.join(WEB_DIST, rawPath));
  if (normalized !== WEB_DIST && !normalized.startsWith(WEB_DIST + path.sep)) return false;

  try {
    const stat = fs.statSync(normalized);
    if (stat.isFile()) {
      reply.type(MIME[path.extname(normalized).toLowerCase()] || 'application/octet-stream');
      reply.header('Cache-Control', 'no-cache');
      reply.send(fs.createReadStream(normalized));
      return true;
    }
    // Directory: serve its index.html if present
    if (stat.isDirectory()) {
      const dirIndex = path.join(normalized, 'index.html');
      if (fs.existsSync(dirIndex)) {
        reply.type(MIME['.html']).header('Cache-Control', 'no-cache').send(fs.readFileSync(dirIndex));
        return true;
      }
    }
  } catch {
    /* fall through to SPA fallback */
  }

  if (rawPath.startsWith('/assets/')) {
    reply.header('Cache-Control', 'no-cache');
    return false;
  }

  // SPA fallback: unknown route -> index.html (client-side routing via hash)
  reply.type(MIME['.html']).header('Cache-Control', 'no-cache').send(fs.readFileSync(index));
  return true;
}
