import { Router, Request, Response } from 'express';
import { getDbStatus } from '../db/index.js';
import { config } from '../config/index.js';
import { asyncHandler } from '../middleware/asyncHandler.js';

const router = Router();

function liveBody(): Record<string, unknown> {
  return {
    status: 'ok',
    service: config.serviceName,
    check: 'live',
    ts: new Date().toISOString(),
  };
}

/**
 * GET /health  and  GET /health/live
 *
 * Liveness probe — confirms the process is running and the event loop
 * is responsive. Does NOT check dependencies (DB, external services).
 */
router.get('/', (_req: Request, res: Response): void => {
  res.status(200).json(liveBody());
});

router.get('/live', (_req: Request, res: Response): void => {
  res.status(200).json(liveBody());
});

/**
 * GET /health/ready
 *
 * Readiness probe — confirms the API can serve traffic.
 *
 * HTTP status:
 *   200 — db is 'ok'
 *   200 — db is 'not_configured' outside production (local run without a DB)
 *   503 — db is 'error', or 'not_configured' on a deployed (production) API,
 *         where a missing DATABASE_URL means every data route is broken.
 *
 * Response body always includes { status, db } for monitoring.
 */
router.get('/ready', asyncHandler(async (_req: Request, res: Response): Promise<void> => {
  const dbStatus = await getDbStatus();

  const degraded =
    dbStatus === 'error' || (dbStatus === 'not_configured' && config.isProduction);

  res.status(degraded ? 503 : 200).json({
    status: degraded ? 'degraded' : 'ok',
    service: config.serviceName,
    check: 'ready',
    db: dbStatus,
    ts: new Date().toISOString(),
  });
}));

export { router as healthRouter };
