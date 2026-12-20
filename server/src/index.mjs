// BimContour BI server entry point: Fastify app, CORS, static web/dist, startup.
import Fastify from 'fastify';
import { APP, HOST, PORT, WEB_DIST, ensureDirs } from './config.mjs';
import { openDb, closeDb, dbStats, metaGet, metaSet } from './db.mjs';
import { ensureDefaultReport, migrateLegacyToReports } from './reports.mjs';
import {
  ensureReportPositionsSeeded,
  migratePositionFieldsFromTypes,
  syncTypesFromPositions,
} from './positions.mjs';
import { registerRoutes, refreshModels } from './routes.mjs';
import { ensureBaselineReportVersions } from './report-versions.mjs';
import { tryServeStatic, hasDist } from './static.mjs';
import { ApiError } from './errors.mjs';
import { TokenError } from './token.mjs';
import { TanglError } from './tangl.mjs';
import { closeLog, createLogger } from './log.mjs';

const log = createLogger('server');
const startedAt = Date.now();

const ALLOWED_ORIGINS = new Set([
  'http://localhost:5173', 'http://127.0.0.1:5173',
  'http://localhost:5174', 'http://127.0.0.1:5174',
  'http://localhost:8790', 'http://127.0.0.1:8790',
]);

const app = Fastify({
  logger: false,
  bodyLimit: 25 * 1024 * 1024,
});

// Загрузка CSV/Excel источников отчёта приходит сырым телом (fetch body: File).
app.addContentTypeParser(
  /^(?:application\/octet-stream|text\/csv|application\/csv|application\/vnd\.ms-excel|application\/vnd\.openxmlformats-officedocument\.spreadsheetml\.sheet)$/i,
  { parseAs: 'buffer' },
  (req, body, done) => done(null, body),
);

// CORS for the Vite dev servers + local origin.
app.addHook('onRequest', async (req, reply) => {
  const origin = req.headers.origin;
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    reply.header('Access-Control-Allow-Origin', origin);
    reply.header('Vary', 'Origin');
  } else if (!origin) {
    reply.header('Access-Control-Allow-Origin', '*');
  }
  reply.header('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  reply.header('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,OPTIONS');
  if (req.method === 'OPTIONS') {
    reply.code(204).send();
  }
});

// Request audit log (slow requests + errors only, keeps console clean).
app.addHook('onResponse', async (req, reply) => {
  const ms = reply.elapsedTime;
  const isStream = String(reply.getHeader('content-type') || '').includes('text/event-stream');
  if (!isStream && (reply.statusCode >= 500 || ms > 5000)) {
    log.warn(`${req.method} ${req.url} → ${reply.statusCode}`, { ms: Math.round(ms) });
  }
});

app.setErrorHandler((err, req, reply) => {
  if (err instanceof ApiError) {
    const body = { error: { code: err.code, message: err.message } };
    if (err.details) body.error.details = err.details;
    return reply.code(err.status).send(body);
  }
  if (err instanceof TokenError) {
    return reply.code(503).send({ error: { code: err.code, message: err.message, details: err.extra || undefined } });
  }
  if (err instanceof TanglError) {
    return reply.code(502).send({ error: { code: err.code || 'tangl_error', message: err.message, details: err.extra || undefined } });
  }
  if (err?.validation) {
    return reply.code(400).send({ error: { code: 'bad_request', message: err.message } });
  }
  // Fastify built-in errors (bad JSON body, unsupported media type, …) carry statusCode.
  if (Number(err?.statusCode) >= 400 && Number(err?.statusCode) < 500) {
    return reply.code(err.statusCode).send({ error: { code: err.code || 'bad_request', message: err.message } });
  }
  log.error(`необработанная ошибка ${req.method} ${req.url}`, { message: err?.message, stack: err?.stack });
  return reply.code(500).send({ error: { code: 'internal_error', message: err?.message || 'Внутренняя ошибка сервера' } });
});

async function build() {
  ensureDirs();
  openDb();
  const migration = migrateLegacyToReports();
  if (migration.migrated) log.info('отчёты: миграция выполнена', migration);
  const first = ensureDefaultReport();
  const reportId = first.reportId;

  // Сид позиций первого отчёта выполняется один раз: пустой отчёт, очищенный
  // пользователем, не должен сам наполняться при следующем запуске сервера.
  if (metaGet('reports_positions_seeded_v1', '0') !== '1') {
    try {
      const seeded = ensureReportPositionsSeeded(reportId);
      if (seeded.seeded) log.info('позиции первого отчёта загружены из сида', { reportId, ...seeded });
    } catch (error) {
      log.warn('не удалось заполнить позиции первого отчёта', { reportId, error: error.message });
    }
    metaSet('reports_positions_seeded_v1', '1');
  }

  // v5: поля Tangl принадлежат позиции, у старых записей их ещё нет — копируем из связанного типа
  try {
    const fieldMigration = migratePositionFieldsFromTypes(reportId);
    if (fieldMigration.migrated) log.info('поля типов перенесены в позиции', { reportId, ...fieldMigration });
    syncTypesFromPositions(reportId);
  } catch (error) {
    log.warn('не удалось синхронизировать типы первого отчёта', { reportId, error: error.message });
  }

  // История версий: у отчётов, созданных до её появления, появляется базовая версия.
  try {
    ensureBaselineReportVersions();
  } catch (error) {
    log.warn('не удалось сохранить базовые версии отчётов', { error: error.message });
  }
  await registerRoutes(app);

  // Built frontend (web/dist) is served dynamically: a fresh `npm run build` is picked up without restart.
  app.get('/', async (req, reply) => {
    if (tryServeStatic(req, reply)) return;
    return {
      app: APP.name,
      version: APP.version,
      message: 'API-only режим: web/dist ещё не собран. API доступен по /api.',
      health: '/api/health',
      status: '/api/status',
    };
  });

  app.setNotFoundHandler((req, reply) => {
    if (tryServeStatic(req, reply)) return;
    return reply.code(404).send({ error: { code: 'not_found', message: `Не найдено: ${req.method} ${req.url}` } });
  });

  log.info('статика', { webDist: WEB_DIST, available: hasDist() });

  return app;
}

async function main() {
  await build();
  await app.listen({ port: PORT, host: HOST });
  const url = `http://localhost:${PORT}`;
  log.info(`BimContour BI запущен: ${url} (${APP.name} v${APP.version}, uptime старт)`);
  console.log(`\nBimContour BI API: ${url}/api  |  health: ${url}/api/health  |  status: ${url}/api/status\n`);
  const stats = dbStats();
  console.log(`DB: models=${stats.models}, versions=${stats.versions}, sets=${stats.syncedSets}, elements=${stats.elements}, reports=${stats.reports}, reportMatches=${stats.reportMatches}`);
  if (!stats.models || !stats.reports) {
    log.warn('данные не заполнены полностью', stats);
  }
  // Warm model list if DB empty (background, does not block startup).
  if (stats.models === 0) {
    setTimeout(() => {
      refreshModels().catch((e) => log.warn('фоновое обновление моделей не удалось', { error: e.message }));
    }, 300);
  }

  const shutdown = async (signal) => {
    log.info(`получен ${signal}, остановка сервера`);
    try { await app.close(); } catch { /* ignore */ }
    try { closeDb(); } catch { /* ignore */ }
    try { await closeLog(); } catch { /* ignore */ }
    process.exit(0);
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('unhandledRejection', (e) => log.error('unhandledRejection', { message: e?.message, stack: e?.stack }));
  process.on('uncaughtException', (e) => log.error('uncaughtException', { message: e?.message, stack: e?.stack }));
  log.info('сервер готов', { uptimeMs: Date.now() - startedAt });
}

main().catch((e) => {
  log.error('не удалось запустить сервер', { message: e?.message, stack: e?.stack });
  console.error('FAILED TO START:', e?.message || e);
  process.exit(1);
});
