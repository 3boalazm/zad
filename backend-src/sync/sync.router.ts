/**
 * ZAD API — Sync Router
 * Sprint Z6: delta sync pull + batch push.
 *
 * POST /api/v1/sync/pull — pull server changes after cursor
 * POST /api/v1/sync/push — push batch of client changes (max 50)
 *
 * Auth: requireAuth middleware (req.sessionUserId).
 * All SQL is parameterized. All access scoped to sessionUserId.
 *
 * Hardening (Z17):
 *   - every handler runs inside asyncHandler -> errors reach errorHandler
 *   - the push batch runs in ONE withTransaction (always rolled back/released)
 *     with a SAVEPOINT per item, so one bad item never aborts the batch
 *   - items are validated with the same rules as POST /worship/logs
 *     (real calendar date in range, plain-object payload ≤ 64 KB)
 *   - pushes are rate limited per user (bucket shared with POST /worship/logs)
 */

import { Router, Request, Response } from 'express';
import { PoolClient } from 'pg';
import { getPool, isDbConnectionError, withTransaction } from '../db/index.js';
import { HttpError, dbUnavailable } from '../lib/httpError.js';
import { asyncHandler } from '../middleware/asyncHandler.js';
import {
  authenticated,
  checkIdempotencyKey,
  checkPayload,
  isPlainObject,
  isValidLogDate,
  parseSeq,
  syncWriteLimit,
} from '../worship/worship.router.js';

const router = Router();

const PULL_DEFAULT_LIMIT = 100;
const PULL_MAX_LIMIT = 500;
const PUSH_MAX_CHANGES = 50;

// ── POST /sync/pull ───────────────────────────────────────────────────────────
/**
 * Body:
 *   after_seq — integer ≥0 (default 0 = full sync)
 *   limit     — 1-500 (default 100)
 *
 * Returns worship_log rows for user where server_seq > after_seq.
 * Ordered by server_seq ASC for deterministic cursor pagination.
 */
router.post(
  '/pull',
  authenticated,
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const userId = req.sessionUserId as string;
    const body: Record<string, unknown> = isPlainObject(req.body) ? req.body : {};

    const rawAfterSeq = body['after_seq'];
    const afterSeq = rawAfterSeq === undefined || rawAfterSeq === null ? 0 : parseSeq(rawAfterSeq);
    if (afterSeq === null) {
      throw new HttpError(400, 'INVALID_AFTER_SEQ', 'after_seq must be a non-negative integer');
    }

    // Anything that is not a usable number falls back to the default; the
    // value is floored and clamped so LIMIT always receives an integer.
    const requestedLimit = Math.floor(Number(body['limit']));
    const limitNum = Number.isFinite(requestedLimit) && requestedLimit !== 0
      ? Math.min(Math.max(1, requestedLimit), PULL_MAX_LIMIT)
      : PULL_DEFAULT_LIMIT;

    const pool = getPool();
    if (pool === null) throw dbUnavailable();

    const result = await pool.query<{
      id: string;
      log_date: string;
      payload: unknown;
      server_seq: string;
      created_at: Date;
      updated_at: Date;
    }>(
      `SELECT id, to_char(log_date, 'YYYY-MM-DD') AS log_date,
              payload, server_seq, created_at, updated_at
       FROM worship_log
       WHERE user_id = $1 AND server_seq > $2
       ORDER BY server_seq ASC
       LIMIT $3`,
      [userId, afterSeq, limitNum + 1]
    );

    const rows    = result.rows;
    const hasMore = rows.length > limitNum;
    const data    = hasMore ? rows.slice(0, limitNum) : rows;
    const nextSeq = data.length > 0
      ? Number(data[data.length - 1]?.server_seq ?? afterSeq)
      : afterSeq;

    res.json({ data, meta: { count: data.length, has_more: hasMore, next_after_seq: nextSeq } });
  })
);

// ── POST /sync/push ───────────────────────────────────────────────────────────
/**
 * Body:
 *   changes — array of { log_date, payload?, idempotency_key? } (max 50)
 *
 * Per-item statuses:
 *   accepted         — new record inserted
 *   updated          — existing record updated
 *   skipped_duplicate — idempotency_key already processed
 *   failed           — validation error or DB error for this item
 *
 * One item failure does NOT abort remaining items.
 * Cross-user writes are prevented: all SQL uses sessionUserId.
 */

type PushStatus = 'accepted' | 'updated' | 'skipped_duplicate' | 'failed';

interface PushResult {
  log_date:    string;
  status:      PushStatus;
  server_seq?: string;
  error?:      string;
}

/** A change that passed validation and is ready for the database. */
interface ValidChange {
  logDate: string;
  payloadJson: string;
  idempotencyKey: string | null;
}

/**
 * Validates one raw change without touching the database.
 * Returns either the normalised change or the `failed` result to report.
 */
function validateChange(raw: unknown): { change: ValidChange } | { failure: PushResult } {
  if (!isPlainObject(raw)) {
    return { failure: { log_date: '', status: 'failed', error: 'change must be an object' } };
  }

  const logDate = raw['log_date'];
  if (!isValidLogDate(logDate)) {
    return {
      failure: {
        // Echo the client's value only when it is a short string: it is the
        // key the client uses to match results to its queue.
        log_date: typeof logDate === 'string' ? logDate.slice(0, 32) : '',
        status: 'failed',
        error: 'invalid log_date',
      },
    };
  }

  const payloadCheck = checkPayload(raw['payload']);
  if (!payloadCheck.ok) {
    const error =
      payloadCheck.reason === 'too_large'
        ? 'payload too large'
        : payloadCheck.reason === 'invalid_text'
          ? 'payload contains NUL characters'
          : 'payload must be object';
    return { failure: { log_date: logDate, status: 'failed', error } };
  }

  const keyCheck = checkIdempotencyKey(raw['idempotency_key']);
  if (!keyCheck.ok) {
    return { failure: { log_date: logDate, status: 'failed', error: 'invalid idempotency_key' } };
  }

  return {
    change: { logDate, payloadJson: payloadCheck.json, idempotencyKey: keyCheck.key },
  };
}

/** Reads server_seq out of a stored idempotency body (push or worship shape). */
function cachedServerSeq(body: unknown): string | undefined {
  if (!isPlainObject(body)) return undefined;
  const direct = body['server_seq'];
  const nested = isPlainObject(body['data']) ? body['data']['server_seq'] : undefined;
  const seq = direct || nested;
  return typeof seq === 'string' || typeof seq === 'number' ? String(seq) : undefined;
}

/**
 * Applies one validated change. Runs inside the batch transaction, between
 * SAVEPOINT item_sp and its RELEASE / ROLLBACK TO (handled by the caller).
 */
async function applyChange(
  client: PoolClient,
  userId: string,
  change: ValidChange
): Promise<PushResult> {
  const { logDate, payloadJson, idempotencyKey } = change;

  // Idempotency check (handles both sync and worship log cached shapes)
  if (idempotencyKey !== null) {
    const cached = await client.query<{ body: unknown }>(
      `SELECT body
       FROM idempotency_keys
       WHERE key = $1 AND user_id = $2 AND expires_at > now()`,
      [idempotencyKey, userId]
    );
    const hit = cached.rows[0];
    if (hit !== undefined) {
      const seq = cachedServerSeq(hit.body);
      return {
        log_date: logDate,
        status: 'skipped_duplicate',
        ...(seq !== undefined ? { server_seq: seq } : {}),
      };
    }
  }

  // Detect insert vs update
  const existing = await client.query<{ id: string }>(
    `SELECT id FROM worship_log WHERE user_id = $1 AND log_date = $2::date`,
    [userId, logDate]
  );
  const isNew = existing.rows.length === 0;

  // Upsert — server_seq = MAX+1 is safe under the per-user advisory lock
  const upsert = await client.query<{ server_seq: string }>(
    `INSERT INTO worship_log (user_id, log_date, payload, server_seq)
     VALUES (
       $1, $2::date, $3::jsonb,
       COALESCE((SELECT MAX(server_seq) FROM worship_log WHERE user_id = $1), 0) + 1
     )
     ON CONFLICT (user_id, log_date)
     DO UPDATE SET
       payload    = EXCLUDED.payload,
       server_seq = COALESCE((SELECT MAX(server_seq) FROM worship_log WHERE user_id = $1), 0) + 1,
       updated_at = now()
     RETURNING server_seq`,
    [userId, logDate, payloadJson]
  );

  const row = upsert.rows[0];
  if (row === undefined) throw new Error('worship_log upsert returned no row');
  const serverSeq = String(row.server_seq);
  const itemStatus: PushStatus = isNew ? 'accepted' : 'updated';

  // Cache idempotency. A live key was replayed above; only an expired
  // leftover row can conflict here and it is refreshed.
  if (idempotencyKey !== null) {
    await client.query(
      `INSERT INTO idempotency_keys (key, user_id, status, body)
       VALUES ($1, $2, $3, $4::jsonb)
       ON CONFLICT (user_id, key) DO UPDATE SET
         status     = EXCLUDED.status,
         body       = EXCLUDED.body,
         created_at = now(),
         expires_at = now() + INTERVAL '24 hours'
       WHERE idempotency_keys.expires_at <= now()`,
      [idempotencyKey, userId, 200, JSON.stringify({ status: itemStatus, server_seq: serverSeq })]
    );
  }

  // Advance sync cursor
  await client.query(
    `INSERT INTO sync_cursors (user_id, last_seq)
     VALUES ($1, $2)
     ON CONFLICT (user_id)
     DO UPDATE SET
       last_seq   = GREATEST(sync_cursors.last_seq, EXCLUDED.last_seq),
       updated_at = now()`,
    [userId, serverSeq]
  );

  return { log_date: logDate, status: itemStatus, server_seq: serverSeq };
}

/**
 * Errors that are not about one item: the connection is gone or the schema is
 * missing. Reporting 50 x "internal error" with HTTP 200 would hide an outage
 * from the client, so these abort the batch and go to the error pipeline
 * (503 DB_UNAVAILABLE / DB_SCHEMA_OUTDATED). Nothing is committed.
 */
function isBatchFatal(err: unknown): boolean {
  if (isDbConnectionError(err)) return true;
  const code = (err as { code?: unknown } | null)?.code;
  return code === '42P01' || code === '42703';
}

router.post(
  '/push',
  authenticated,
  syncWriteLimit,
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const userId = req.sessionUserId as string;

    const changes: unknown = isPlainObject(req.body) ? req.body['changes'] : undefined;

    if (!Array.isArray(changes)) {
      throw new HttpError(400, 'INVALID_BODY', 'changes must be an array');
    }
    if (changes.length === 0) {
      res.json({ results: [], meta: { accepted: 0, updated: 0, skipped_duplicate: 0, failed: 0 } });
      return;
    }
    if (changes.length > PUSH_MAX_CHANGES) {
      throw new HttpError(400, 'BATCH_TOO_LARGE', `Maximum ${PUSH_MAX_CHANGES} changes per push`);
    }

    const pool = getPool();
    if (pool === null) throw dbUnavailable();

    const results: PushResult[] = [];
    const counts: Record<PushStatus, number> = { accepted: 0, updated: 0, skipped_duplicate: 0, failed: 0 };
    const record = (result: PushResult): void => {
      results.push(result);
      counts[result.status]++;
    };

    // Single client + single transaction for the whole batch.
    await withTransaction(pool, async (client) => {
      // Serialize concurrent writes per user to eliminate server_seq race conditions
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1::text))', [userId]);

      for (const rawChange of changes as unknown[]) {
        // ── Per-item validation (no DB access for these) ──────────────────────
        const validated = validateChange(rawChange);
        if ('failure' in validated) {
          record(validated.failure);
          continue;
        }
        const { change } = validated;

        // ── DB operations per item (isolated with savepoint) ─────────────────
        await client.query('SAVEPOINT item_sp');
        try {
          const itemResult = await applyChange(client, userId, change);
          await client.query('RELEASE SAVEPOINT item_sp');
          record(itemResult);
        } catch (itemErr) {
          if (isBatchFatal(itemErr)) throw itemErr;

          // If the rollback itself fails the connection is unusable: the
          // error propagates, withTransaction rolls back and destroys it.
          await client.query('ROLLBACK TO SAVEPOINT item_sp');
          await client.query('RELEASE SAVEPOINT item_sp');
          record({ log_date: change.logDate, status: 'failed', error: 'internal error' });
          process.stderr.write(
            JSON.stringify({
              ts: new Date().toISOString(),
              level: 'error',
              msg: 'sync/push item error',
              reqId: req.requestId,
              log_date: change.logDate,
              error: itemErr instanceof Error ? itemErr.message : String(itemErr),
              pgCode: (itemErr as { code?: unknown } | null)?.code,
            }) + '\n'
          );
        }
      }
    });

    res.json({ results, meta: counts });
  })
);

export { router as syncRouter };
