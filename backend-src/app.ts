/**
 * ZAD API — Express application factory
 *
 * Runs in two modes with the same code:
 *   - Vercel Function: api/index.ts re-exports the default export below.
 *     vercel.json rewrites /api/*, /health* to that single function.
 *   - Self-hosted: server.ts calls createApp() and listens on PORT.
 *
 * Middleware order:
 *   1. requestId      — UUID per request
 *   2. cookieParser   — parse HttpOnly session cookies
 *   3. json body      — parse request bodies (2 MB for /state, 256 KB elsewhere)
 *   4. requestLogger  — structured JSON logs
 *   5. routes
 *   6. notFound       — 404 handler
 *   7. errorHandler   — global error handler (4-arg, last)
 *
 * CORS: disabled — the API is same-origin with the PWA (ADR-008).
 */

import express, { Application, NextFunction, Request, Response } from 'express';
import cookieParser from 'cookie-parser';
import { config } from './config/index.js';
import { requestIdMiddleware } from './middleware/requestId.js';
import { requestLogger } from './middleware/requestLogger.js';
import { notFoundHandler } from './middleware/notFound.js';
import { errorHandler } from './middleware/errorHandler.js';
import { healthRouter } from './health/health.router.js';
import { authRouter } from './auth/auth.router.js';
import { worshipRouter } from './worship/worship.router.js';
import { syncRouter } from './sync/sync.router.js';
import { stateRouter } from './state/state.router.js';
import { libraryRouter } from './library/library.router.js';
import { reportsRouter } from './reports/reports.router.js';
import { aiRouter } from './ai/ai.router.js';
import { maintenanceRouter } from './maintenance/maintenance.router.js';

export const API_VERSION = '0.8.0';

export const API_ENDPOINTS: readonly string[] = [
  'GET    /health/live',
  'GET    /health/ready',
  'POST   /api/v1/auth/register',
  'POST   /api/v1/auth/login',
  'POST   /api/v1/auth/logout',
  'POST   /api/v1/auth/logout-all',
  'GET    /api/v1/auth/me',
  'POST   /api/v1/auth/change-password',
  'DELETE /api/v1/auth/account',
  'POST   /api/v1/worship/logs',
  'GET    /api/v1/worship/logs',
  'POST   /api/v1/sync/push',
  'POST   /api/v1/sync/pull',
  'GET    /api/v1/state',
  'PUT    /api/v1/state',
  'GET    /api/v1/library/categories',
  'GET    /api/v1/library/hadiths',
  'GET    /api/v1/library/hadiths/:id',
  'POST   /api/v1/reports',
  'GET    /api/v1/maintenance/cleanup   (cron, Bearer CRON_SECRET)',
  'POST   /api/gemini',
  'GET    /api/gemini',
];

function resolveTrustProxy(): boolean | number {
  // Vercel always fronts the function with its own proxy and sets a trusted
  // X-Forwarded-For. Self-hosted: set TRUST_PROXY to the number of proxies.
  if (config.isVercel) return true;
  const raw = process.env['TRUST_PROXY'];
  if (raw === undefined || raw === '') return false;
  if (raw === 'true') return true;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 ? n : false;
}

export function createApp(): Application {
  const app = express();

  // ── Security hardening ────────────────────────────────────────────────────
  app.disable('x-powered-by');
  app.disable('etag');
  app.set('trust proxy', resolveTrustProxy());

  // ── 1. Request ID ─────────────────────────────────────────────────────────
  app.use(requestIdMiddleware);

  // API responses are per-user and must never be stored by shared caches.
  // Routes that are safe to cache (library proxy) override this header.
  app.use((_req: Request, res: Response, next: NextFunction): void => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  // ── 2. Cookie parser (before routes that read session cookie) ────────────
  app.use(cookieParser());

  // ── 3. Body parsing ───────────────────────────────────────────────────────
  // The state backup carries whole localStorage blobs, so it gets a larger
  // limit. body-parser skips a request whose body is already parsed, so the
  // global 256 KB parser below does not apply twice.
  app.use(`${config.apiPrefix}/state`, express.json({ limit: '2mb' }));
  app.use(express.json({ limit: '256kb' }));

  // ── 4. Request logging ────────────────────────────────────────────────────
  app.use(requestLogger);

  // ── 5. Routes ─────────────────────────────────────────────────────────────
  app.use('/health', healthRouter);
  app.use(`${config.apiPrefix}/auth`,        authRouter);
  app.use(`${config.apiPrefix}/worship`,     worshipRouter);
  app.use(`${config.apiPrefix}/sync`,        syncRouter);
  app.use(`${config.apiPrefix}/state`,       stateRouter);
  app.use(`${config.apiPrefix}/library`,     libraryRouter);
  app.use(`${config.apiPrefix}/reports`,     reportsRouter);
  app.use(`${config.apiPrefix}/maintenance`, maintenanceRouter);

  // The AI assistant keeps its historical path: js/app.js posts to /api/gemini.
  app.use('/api/gemini', aiRouter);

  app.get(config.apiPrefix, (_req, res) => {
    res.json({
      service: config.serviceName,
      version: API_VERSION,
      sprint: 'Z17',
      message: 'ZAD API — auth, worship sync, state backup, library, reports, AI.',
      endpoints: API_ENDPOINTS,
    });
  });

  // ── 6. Not found handler ──────────────────────────────────────────────────
  app.use(notFoundHandler);

  // ── 7. Global error handler (must be last) ────────────────────────────────
  app.use(errorHandler);

  return app;
}

// Vercel entry: api/index.ts re-exports this default. It must be the app
// itself (a request listener), not the factory.
export default createApp();
