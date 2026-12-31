/**
 * ZAD API — Worship Router
 * Sprint Z6: worship log upsert + list.
 *
 * POST /api/v1/worship/logs  — upsert one worship log entry (idempotent)
 * GET  /api/v1/worship/logs  — list logs for authenticated user
 *
 * Auth: requireAuth middleware (req.sessionUserId, req.sessionId).
 * All SQL is parameterized. All access scoped to sessionUserId.
 *
 * Hardening (Z17):
 *   - every handler runs inside asyncHandler -> errors reach errorHandler
 *   - writes run in withTransaction (client always rolled back + released)
 *   - log_date / since must be a real calendar date in 2000-01-01..2100-12-31
 *   - payload must be a plain JSON object of at most 64 KB
 *   - writes are rate limited per user (bucket shared with /sync/push)
 *
 * The validation helpers are exported: sync.router.ts applies the very same
 * rules to every item of a push batch.
 */

import { Router, Request, Response } from 'express';
import { getPool, withTransaction } from '../db/index.js';
import { HttpError, dbUnavailable } from '../lib/httpError.js';
import { rateLimit } from '../lib/rateLimit.js';
import { asyncHandler } from '../middleware/asyncHandler.js';
import { requireAuth } from '../middleware/requireAuth.js';

const router = Router();

// ── Limits ────────────────────────────────────────────────────────────────────

export const MIN_LOG_DATE = '2000-01-01';
export const MAX_LOG_DATE = '2100-12-31';
/** Largest accepted payload, measured as UTF-8 bytes of its JSON text. */
export const MAX_PAYLOAD_BYTES = 64 * 1024;
export const MAX_IDEMPOTENCY_KEY_LENGTH = 128;

const LIST_DEFAULT_LIMIT = 50;
const LIST_MAX_LIMIT = 100;

// ── Shared middleware ─────────────────────────────────────────────────────────

/** requireAuth is async: wrap it so an unexpected rejection reaches errorHandler. */
export const authenticated = asyncHandler(requireAuth);

/**
 * Generous per-user ceiling for worship writes (POST /worship/logs and
 * POST /sync/push share the bucket). It only exists to stop a runaway client
 * loop; it must run AFTER requireAuth because it keys on the session user.
 */
export const syncWriteLimit = rateLimit({
  name: 'sync:write',
  limit: 240,
  windowSec: 3600,
  key: (req: Request) => req.sessionUserId,
  ignoreIp: true,
});

// ── Validation helpers ────────────────────────────────────────────────────────

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * True for a REAL calendar date written as YYYY-MM-DD inside the accepted
 * range. '2026-02-30' or '2026-13-01' match the pattern but are rejected by
 * the round trip, so PostgreSQL never sees a value it would refuse.
 */
export function isValidLogDate(v: unknown): v is string {
  if (typeof v !== 'string') return false;
  const m = ISO_DATE_RE.exec(v);
  if (m === null) return false;
  if (v < MIN_LOG_DATE || v > MAX_LOG_DATE) return false;

  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const d = new Date(Date.UTC(year, month - 1, day));
  return (
    d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === day
  );
}

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export type PayloadCheck =
  | { ok: true; json: string }
  | { ok: false; reason: 'not_object' | 'too_large' | 'invalid_text' };

// A NUL character inside a JSON string is serialised as the escape \u0000
// preceded by an EVEN number of backslashes. JSONB cannot store it
// (PostgreSQL error 22P05), so it is refused here instead of surfacing as 500.
const JSON_NUL_ESCAPE_RE = /(?<!\\)(?:\\\\)*\\u0000/;

/**
 * Validates a worship payload and returns the JSON text to store.
 * undefined / null are accepted and stored as {} (historical behaviour).
 */
export function checkPayload(payload: unknown): PayloadCheck {
  if (payload === undefined || payload === null) return { ok: true, json: '{}' };
  if (!isPlainObject(payload)) return { ok: false, reason: 'not_object' };

  const json = JSON.stringify(payload);
  if (Buffer.byteLength(json, 'utf8') > MAX_PAYLOAD_BYTES) {
    return { ok: false, reason: 'too_large' };
  }
  if (JSON_NUL_ESCAPE_RE.test(json)) return { ok: false, reason: 'invalid_text' };
  return { ok: true, json };
}

export type IdempotencyKeyCheck =
  | { ok: true; key: string | null }
  | { ok: false };

// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

/**
 * undefined / null -> no key. Otherwise a 1..128 character string without
 * control characters (a NUL byte cannot be stored in a TEXT column).
 */
export function checkIdempotencyKey(v: unknown): IdempotencyKeyCheck {
  if (v === undefined || v === null) return { ok: true, key: null };
  if (
    typeof v !== 'string' ||
    v.length === 0 ||
    v.length > MAX_IDEMPOTENCY_KEY_LENGTH ||
    CONTROL_CHAR_RE.test(v)
  ) {
    return { ok: false };
  }
  return { ok: true, key: v };
}

/**
 * Parses a sequence cursor: a non-negative safe integer given as a JSON number
 * or a string of digits. Returns null when the value is not acceptable.
 */
export function parseSeq(v: unknown): number | null {
  if (typeof v === 'number') {
    return Number.isSafeInteger(v) && v >= 0 ? v : null;
  }
  if (typeof v === 'string' && /^\d{1,16}$/.test(v)) {
    const n = Number(v);
    return Number.isSafeInteger(n) ? n : null;
  }
  return null;
}

function clampLimit(v: unknown, defaultVal: number, max: number): number {
  if (typeof v !== 'string' && typeof v !== 'number') return defaultVal;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 1) return defaultVal;
  return Math.min(Math.floor(n), max);
}

// ── Row shapes ────────────────────────────────────────────────────────────────

interface WorshipLogRow {
  id: string;
  /** 'YYYY-MM-DD' — formatted in SQL, independent of the pg type parser */
  log_date: string;
  payload: unknown;
  /** BIGINT -> string */
  server_seq: string;
  created_at: Date;
  updated_at: Date;
}

interface WorshipLogRecord extends WorshipLogRow {
  user_id: string;
}

interface PostOutcome {
  replay: boolean;
  status: number;
  body: unknown;
}

// ── POST /worship/logs ────────────────────────────────────────────────────────
/**
 * Body:
 *   log_date         — real calendar date YYYY-MM-DD (2000-01-01..2100-12-31), required
 *   payload          — JSON object ≤ 64 KB, optional (defaults to {})
 *   idempotency_key  — string 1..128 chars, optional
 *
 * If idempotency_key was already processed for this user (within 24h) the
 * stored response is replayed unchanged with the header
 * `Idempotent-Replay: true` and nothing is written.
 *
 * Otherwise: upserts worship_log ON CONFLICT (user_id, log_date) with
 * server_seq = MAX+1 under the per-user advisory lock, advances sync_cursors
 * and (if a key was given) stores the response — all in ONE transaction.
 */
router.post(
  '/logs',
  authenticated,
  syncWriteLimit,
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const userId = req.sessionUserId as string;
    const body: Record<string, unknown> = isPlainObject(req.body) ? req.body : {};

    // ── Input validation ──────────────────────────────────────────────────────
    const logDate = body['log_date'];
    if (!isValidLogDate(logDate)) {
      throw new HttpError(
        400,
        'INVALID_LOG_DATE',
        `log_date must be a valid calendar date YYYY-MM-DD between ${MIN_LOG_DATE} and ${MAX_LOG_DATE}`
      );
    }

    const payloadCheck = checkPayload(body['payload']);
    if (!payloadCheck.ok) {
      const message =
        payloadCheck.reason === 'too_large'
          ? `payload must not exceed ${MAX_PAYLOAD_BYTES / 1024} KB`
          : payloadCheck.reason === 'invalid_text'
            ? 'payload must not contain NUL characters'
            : 'payload must be a JSON object';
      throw new HttpError(400, 'INVALID_PAYLOAD', message);
    }
    const payloadJson = payloadCheck.json;

    const keyCheck = checkIdempotencyKey(body['idempotency_key']);
    if (!keyCheck.ok) {
      throw new HttpError(
        400,
        'INVALID_IDEMPOTENCY_KEY',
        `idempotency_key must be string ≤${MAX_IDEMPOTENCY_KEY_LENGTH} chars`
      );
    }
    const idempotencyKey = keyCheck.key;

    const pool = getPool();
    if (pool === null) throw dbUnavailable();

    const outcome = await withTransaction<PostOutcome>(pool, async (client) => {
      // Serialise this user's worship writes: server_seq = MAX+1 is only safe
      // under the lock. Transaction-scoped, so it is pooler friendly.
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1::text))', [userId]);

      // ── Idempotency check (under the lock: a concurrent retry waits) ───────
      if (idempotencyKey !== null) {
        const cached = await client.query<{ status: number | null; body: unknown }>(
          `SELECT status, body
           FROM idempotency_keys
           WHERE key = $1 AND user_id = $2 AND expires_at > now()`,
          [idempotencyKey, userId]
        );
        const hit = cached.rows[0];
        if (hit !== undefined) {
          const status =
            typeof hit.status === 'number' && hit.status >= 200 && hit.status <= 599
              ? hit.status
              : 200;
          return { replay: true, status, body: hit.body };
        }
      }

      // ── Upsert worship_log ─────────────────────────────────────────────────
      const upsertResult = await client.query<WorshipLogRecord>(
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
         RETURNING id, user_id, to_char(log_date, 'YYYY-MM-DD') AS log_date,
                   payload, server_seq, created_at, updated_at`,
        [userId, logDate, payloadJson]
      );

      const record = upsertResult.rows[0];
      if (record === undefined) {
        throw new Error('worship_log upsert returned no row');
      }
      const httpStatus = 200;
      const responseBody = { data: record };

      // ── Cache idempotency result ───────────────────────────────────────────
      // A live key never reaches this point (it was replayed above); only an
      // expired leftover row can conflict, and that one is refreshed.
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
          [idempotencyKey, userId, httpStatus, JSON.stringify(responseBody)]
        );
      }

      // ── Advance sync cursor ────────────────────────────────────────────────
      await client.query(
        `INSERT INTO sync_cursors (user_id, last_seq)
         VALUES ($1, $2)
         ON CONFLICT (user_id)
         DO UPDATE SET
           last_seq   = GREATEST(sync_cursors.last_seq, EXCLUDED.last_seq),
           updated_at = now()`,
        [userId, record.server_seq]
      );

      return { replay: false, status: httpStatus, body: responseBody };
    });

    if (outcome.replay) res.setHeader('Idempotent-Replay', 'true');
    res.status(outcome.status).json(outcome.body);
  })
);

// ── GET /worship/logs ─────────────────────────────────────────────────────────
/**
 * Query params:
 *   since     — YYYY-MM-DD: only return logs on/after this date
 *   after_seq — integer ≥0: only return logs with server_seq > this value
 *   limit     — 1-100 (default 50)
 *   order     — 'asc' (default) | 'desc', by server_seq
 *
 * order=asc is the cursor walk: when has_more is true, pass
 * meta.next_after_seq as the next after_seq.
 * order=desc returns the NEWEST rows first ("what did I write last?"). It is
 * not a cursor walk — after_seq is a lower bound — so next_after_seq is null.
 */
router.get(
  '/logs',
  authenticated,
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const userId = req.sessionUserId as string;

    const { since, after_seq: afterSeqRaw, limit: limitRaw, order: orderRaw } = req.query;

    if (since !== undefined && !isValidLogDate(since)) {
      throw new HttpError(
        400,
        'INVALID_SINCE',
        `since must be a valid calendar date YYYY-MM-DD between ${MIN_LOG_DATE} and ${MAX_LOG_DATE}`
      );
    }

    let afterSeq: number | null = null;
    if (afterSeqRaw !== undefined) {
      afterSeq = parseSeq(afterSeqRaw);
      if (afterSeq === null) {
        throw new HttpError(400, 'INVALID_AFTER_SEQ', 'after_seq must be a non-negative integer');
      }
    }

    let descending = false;
    if (orderRaw !== undefined) {
      const order = typeof orderRaw === 'string' ? orderRaw.toLowerCase() : '';
      if (order !== 'asc' && order !== 'desc') {
        throw new HttpError(400, 'INVALID_ORDER', "order must be 'asc' or 'desc'");
      }
      descending = order === 'desc';
    }

    const limitNum = clampLimit(limitRaw, LIST_DEFAULT_LIMIT, LIST_MAX_LIMIT);

    const pool = getPool();
    if (pool === null) throw dbUnavailable();

    const params: unknown[] = [userId, limitNum + 1];
    const conditions: string[] = ['user_id = $1'];

    if (since !== undefined) {
      params.push(since);
      conditions.push(`log_date >= $${params.length}::date`);
    }
    if (afterSeq !== null) {
      params.push(afterSeq);
      conditions.push(`server_seq > $${params.length}`);
    }

    // `descending` is a validated boolean — the direction is never user text.
    const result = await pool.query<WorshipLogRow>(
      `SELECT id, to_char(log_date, 'YYYY-MM-DD') AS log_date,
              payload, server_seq, created_at, updated_at
       FROM worship_log
       WHERE ${conditions.join(' AND ')}
       ORDER BY server_seq ${descending ? 'DESC' : 'ASC'}
       LIMIT $2`,
      params
    );

    const rows    = result.rows;
    const hasMore = rows.length > limitNum;
    const data    = hasMore ? rows.slice(0, limitNum) : rows;

    res.json({
      data,
      meta: {
        count:          data.length,
        has_more:       hasMore,
        next_after_seq: hasMore && !descending ? data[data.length - 1]?.server_seq ?? null : null,
      },
    });
  })
);

export { router as worshipRouter };
