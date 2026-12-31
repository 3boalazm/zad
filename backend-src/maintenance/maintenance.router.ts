/**
 * ZAD API — Maintenance Router (scheduled cleanup)
 *
 * GET | POST /api/v1/maintenance/cleanup
 *
 * Called by Vercel Cron (vercel.json -> crons), which sends
 * `Authorization: Bearer <CRON_SECRET>`. The same call works by hand with POST.
 *
 *   503 CRON_NOT_CONFIGURED  CRON_SECRET is not set (endpoint is closed)
 *   401 UNAUTHORIZED         header missing or wrong
 *   503 DB_UNAVAILABLE       no database configured / reachable
 *   200 { status: 'ok' | 'partial', deleted: {...}, errors?: {...}, ts }
 *
 * Each table is purged by its own statement, outside a transaction, so a
 * failure in one (e.g. a table missing because a migration has not run yet)
 * does not undo or prevent the others. Failed tables are reported with
 * `deleted.<table> = null` and a code in `errors`; details go to the log only.
 * If nothing at all could be purged the first error is raised instead, so the
 * cron run is recorded as failed (non-2xx) rather than "partial".
 */

import { createHash, timingSafeEqual } from 'crypto';
import { Request, Response, Router } from 'express';
import { config } from '../config/index.js';
import { getPool, isDbConnectionError } from '../db/index.js';
import { HttpError, dbUnavailable } from '../lib/httpError.js';
import { asyncHandler } from '../middleware/asyncHandler.js';

const router = Router();

type CleanupTable = 'idempotency_keys' | 'sessions' | 'login_events' | 'rate_limits' | 'reports';

const CLEANUP_STEPS: ReadonlyArray<{ table: CleanupTable; sql: string }> = [
  {
    table: 'idempotency_keys',
    sql: `DELETE FROM idempotency_keys WHERE expires_at < now()`,
  },
  {
    // Expired / revoked sessions are kept one more week for audit, then removed.
    table: 'sessions',
    sql: `DELETE FROM sessions
          WHERE expires_at < now() - interval '7 days'
             OR revoked_at < now() - interval '7 days'`,
  },
  {
    table: 'login_events',
    sql: `DELETE FROM login_events WHERE created_at < now() - interval '90 days'`,
  },
  {
    table: 'rate_limits',
    sql: `DELETE FROM rate_limits WHERE expires_at < now()`,
  },
  {
    table: 'reports',
    sql: `DELETE FROM reports
          WHERE status = 'spam' AND created_at < now() - interval '30 days'`,
  },
];

// ── Authorisation ─────────────────────────────────────────────────────────────

function sha256(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

/**
 * Constant-time check of `Authorization: Bearer <secret>`.
 * Both sides are hashed first, so timingSafeEqual always receives two
 * 32-byte buffers and the comparison leaks neither content nor length.
 */
function hasValidCronToken(req: Request, secret: string): boolean {
  const header = req.get('authorization');
  if (header === undefined) return false;
  const match = /^Bearer (.+)$/i.exec(header);
  if (match === null || match[1] === undefined) return false;
  return timingSafeEqual(sha256(match[1]), sha256(secret));
}

function errorCode(err: unknown): string {
  if (isDbConnectionError(err)) return 'DB_UNAVAILABLE';
  const pgCode = (err as { code?: unknown } | null)?.code;
  if (pgCode === '42P01' || pgCode === '42703') return 'DB_SCHEMA_OUTDATED';
  return 'QUERY_FAILED';
}

// ── GET | POST /maintenance/cleanup ───────────────────────────────────────────

const cleanupHandler = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const secret = config.cronSecret;
  if (secret === null) {
    throw new HttpError(503, 'CRON_NOT_CONFIGURED', 'Maintenance endpoint is not configured');
  }
  if (!hasValidCronToken(req, secret)) {
    throw new HttpError(401, 'UNAUTHORIZED', 'Invalid or missing credentials', {
      headers: { 'WWW-Authenticate': 'Bearer' },
    });
  }

  const pool = getPool();
  if (pool === null) throw dbUnavailable();

  const deleted: Record<CleanupTable, number | null> = {
    idempotency_keys: null,
    sessions: null,
    login_events: null,
    rate_limits: null,
    reports: null,
  };
  const errors: Partial<Record<CleanupTable, string>> = {};
  let firstError: unknown = null;
  let succeeded = 0;
  let databaseDown = false;

  for (const step of CLEANUP_STEPS) {
    if (databaseDown) {
      // Do not wait for one connect timeout per remaining table.
      errors[step.table] = 'DB_UNAVAILABLE';
      continue;
    }
    try {
      const result = await pool.query(step.sql);
      deleted[step.table] = result.rowCount ?? 0;
      succeeded += 1;
    } catch (err) {
      if (firstError === null) firstError = err;
      if (isDbConnectionError(err)) databaseDown = true;
      errors[step.table] = errorCode(err);
      process.stderr.write(
        JSON.stringify({
          ts: new Date().toISOString(),
          level: 'error',
          msg: 'maintenance cleanup step failed',
          reqId: req.requestId,
          table: step.table,
          error: err instanceof Error ? err.message : String(err),
          pgCode: (err as { code?: unknown } | null)?.code,
        }) + '\n'
      );
    }
  }

  if (succeeded === 0 && firstError !== null) throw firstError;

  const ts = new Date().toISOString();
  if (firstError !== null) {
    res.status(200).json({ status: 'partial', deleted, errors, ts });
    return;
  }
  res.status(200).json({ status: 'ok', deleted, ts });
});

router.get('/cleanup', cleanupHandler);
router.post('/cleanup', cleanupHandler);

export { router as maintenanceRouter };
