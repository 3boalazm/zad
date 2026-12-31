/**
 * ZAD API — State Router (generic per-user key/value backup)
 *
 * GET /api/v1/state?after_seq=&limit=&keys=   delta pull, ordered by server_seq
 * PUT /api/v1/state  { items: [...] }         batch upsert / tombstone
 *
 * Table: user_state (migration 007). One row per (user, localStorage key).
 *
 * Sequencing
 *   server_seq is a per-user monotonic counter. The whole PUT runs in ONE
 *   transaction that first takes pg_advisory_xact_lock(hashtext('state:'||user))
 *   so two devices of the same user can never read the same MAX(server_seq).
 *   The lock is transaction-scoped, which is safe behind a transaction-mode
 *   connection pooler.
 *
 * Round trips
 *   A PUT costs a fixed number of statements whatever the batch size:
 *   lock, usage aggregate, load existing rows, one batched upsert.
 *   Values travel as JSON text and are cast with ::jsonb on the server
 *   (node-postgres would serialise a JS array as a Postgres array literal).
 *
 * "unchanged" detection
 *   Decided by PostgreSQL: `stored.value = submitted::jsonb`. jsonb equality is
 *   structural — object key order and insignificant whitespace do not matter,
 *   numbers compare by numeric value, nesting is compared recursively — so the
 *   answer is exactly "would this write change what is stored".
 *
 * Quota
 *   Usage is read once (COUNT of live keys, SUM(pg_column_size(value))) and
 *   then tracked in memory across the batch: a replaced row gives back its
 *   stored size, a written value costs the byte length of its JSON text.
 *
 * Auth: requireAuth. Every statement is scoped to req.sessionUserId.
 */

import { Router, Request, Response } from 'express';
import { getPool, withTransaction } from '../db/index.js';
import { HttpError, dbUnavailable } from '../lib/httpError.js';
import { rateLimit } from '../lib/rateLimit.js';
import { asyncHandler } from '../middleware/asyncHandler.js';
import { requireAuth } from '../middleware/requireAuth.js';

/** Max bytes of JSON values returned by one GET page (see byte budget below). */
const PAGE_BYTE_BUDGET = 3 * 1024 * 1024;

const router = Router();

// ── Limits ────────────────────────────────────────────────────────────────────

export const STATE_LIMITS = {
  /** Items accepted in one PUT */
  maxItemsPerRequest: 100,
  /** Largest JSON-serialised value, in UTF-8 bytes */
  maxValueBytes: 512 * 1024,
  /** Live (not deleted) keys per user */
  maxLiveKeys: 300,
  /** Stored bytes per user across live values */
  maxTotalBytes: 8 * 1024 * 1024,
  /** Tombstones kept per user; older ones are pruned so rows cannot grow forever */
  maxTombstones: 500,
  /** Deepest array/object nesting accepted in a value */
  maxJsonDepth: 64,
  defaultPageSize: 100,
  maxPageSize: 200,
} as const;

export const STATE_KEY_RE = /^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/;

// ── Types ─────────────────────────────────────────────────────────────────────

export type StateItemStatus = 'saved' | 'unchanged' | 'deleted' | 'rejected';
export type StateItemError = 'INVALID_ITEM' | 'INVALID_KEY' | 'VALUE_TOO_LARGE' | 'QUOTA_EXCEEDED';

export interface StateItemResult {
  key: string;
  status: StateItemStatus;
  server_seq?: number;
  error?: StateItemError;
}

export type PreparedItem =
  | { ok: false; key: string; error: StateItemError }
  | {
      ok: true;
      key: string;
      deleted: boolean;
      /** Canonical JSON text of the value; null for a tombstone */
      jsonText: string | null;
      /** UTF-8 byte length of jsonText (0 for a tombstone) */
      size: number;
      /** Normalised ISO-8601 instant or null */
      clientUpdatedAt: string | null;
    };

export interface ExistingStateRow {
  deleted: boolean;
  serverSeq: number;
  /** pg_column_size(value); 0 for a tombstone */
  storedSize: number;
  /** stored value = submitted value (jsonb equality), false for tombstones */
  sameValue: boolean;
}

export interface StateUsage {
  liveKeys: number;
  totalBytes: number;
  tombstones: number;
}

export interface PlannedWrite {
  key: string;
  deleted: boolean;
  jsonText: string | null;
  clientUpdatedAt: string | null;
  serverSeq: number;
}

export interface StatePlan {
  results: StateItemResult[];
  writes: PlannedWrite[];
  usage: StateUsage;
  lastSeq: number;
}

// ── Pure helpers (unit-tested without a database) ─────────────────────────────

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * Makes JSON text storable as jsonb.
 *
 * PostgreSQL rejects two things JSON itself allows: the NUL character
 * (`\u0000`) and unpaired UTF-16 surrogates. JSON.stringify emits both as
 * `\uXXXX` escapes (a correctly paired surrogate is emitted raw, never
 * escaped), so every such escape is replaced by U+FFFD. Without this a single
 * broken character — e.g. an emoji cut in half by substring() — would make the
 * whole batch fail with a database error. The same normalisation is applied on
 * every write, so "unchanged" detection stays stable.
 */
export function toStorableJsonText(text: string): string {
  if (text.indexOf('\\u') === -1) return text;
  // Tokenise escape sequences left to right so `\\u0000` (an escaped backslash
  // followed by the letters u0000) is never mistaken for a NUL escape.
  return text.replace(/\\(?:u([0-9a-fA-F]{4})|[^u])/g, (match: string, hex: string | undefined) => {
    if (hex === undefined) return match;
    const code = parseInt(hex, 16);
    return code === 0 || (code >= 0xd800 && code <= 0xdfff) ? '\\ufffd' : match;
  });
}

/** True when the JSON text nests arrays/objects deeper than `maxDepth`. */
export function jsonDepthExceeds(text: string, maxDepth: number): boolean {
  let depth = 0;
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (inString) {
      if (c === 0x5c) i++;                 // backslash: skip the escaped char
      else if (c === 0x22) inString = false;
    } else if (c === 0x22) {
      inString = true;
    } else if (c === 0x7b || c === 0x5b) { // { [
      depth++;
      if (depth > maxDepth) return true;
    } else if (c === 0x7d || c === 0x5d) { // } ]
      depth--;
    }
  }
  return false;
}

const ISO_INSTANT_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})$/;

/**
 * Accepts only a full ISO-8601 instant with an explicit offset and returns it
 * normalised to UTC. Anything else (missing, wrong type, impossible date)
 * yields null — the column is a hint, never a reason to reject the item.
 */
export function parseClientUpdatedAt(v: unknown): string | null {
  if (typeof v !== 'string' || v.length > 40 || !ISO_INSTANT_RE.test(v)) return null;
  const ms = Date.parse(v);
  if (!Number.isFinite(ms)) return null;
  const year = new Date(ms).getUTCFullYear();
  if (year < 1970 || year > 9999) return null;
  return new Date(ms).toISOString();
}

/**
 * Validates the PUT envelope. Throws 400 INVALID_ITEMS when `items` is
 * missing, not an array, empty, too long or contains the same key twice.
 */
export function extractItems(body: unknown): unknown[] {
  const items = isPlainObject(body) ? body['items'] : undefined;
  if (!Array.isArray(items)) {
    throw new HttpError(400, 'INVALID_ITEMS', 'items must be an array');
  }
  if (items.length === 0) {
    throw new HttpError(400, 'INVALID_ITEMS', 'items must not be empty');
  }
  if (items.length > STATE_LIMITS.maxItemsPerRequest) {
    throw new HttpError(
      400,
      'INVALID_ITEMS',
      `Maximum ${STATE_LIMITS.maxItemsPerRequest} items per request`
    );
  }
  const seen = new Set<string>();
  for (const item of items) {
    const key = isPlainObject(item) ? item['key'] : undefined;
    if (typeof key !== 'string') continue;
    if (seen.has(key)) {
      throw new HttpError(400, 'INVALID_ITEMS', 'items must not contain duplicate keys');
    }
    seen.add(key);
  }
  return items;
}

/** Validates and serialises one submitted item. Never throws. */
export function prepareItem(raw: unknown): PreparedItem {
  if (!isPlainObject(raw)) return { ok: false, key: '', error: 'INVALID_ITEM' };

  const rawKey = raw['key'];
  if (typeof rawKey !== 'string') return { ok: false, key: '', error: 'INVALID_KEY' };
  if (!STATE_KEY_RE.test(rawKey)) {
    return { ok: false, key: rawKey.substring(0, 64), error: 'INVALID_KEY' };
  }
  const key = rawKey;

  const rawDeleted = raw['deleted'];
  if (rawDeleted !== undefined && typeof rawDeleted !== 'boolean') {
    return { ok: false, key, error: 'INVALID_ITEM' };
  }
  const clientUpdatedAt = parseClientUpdatedAt(raw['client_updated_at']);

  if (rawDeleted === true) {
    return { ok: true, key, deleted: true, jsonText: null, size: 0, clientUpdatedAt };
  }

  const value = raw['value'];
  if (value === undefined) return { ok: false, key, error: 'INVALID_ITEM' };

  let serialised: string | undefined;
  try {
    serialised = JSON.stringify(value);
  } catch {
    serialised = undefined; // e.g. nesting too deep to serialise
  }
  if (serialised === undefined) return { ok: false, key, error: 'INVALID_ITEM' };

  const jsonText = toStorableJsonText(serialised);
  const size = Buffer.byteLength(jsonText, 'utf8');
  if (size > STATE_LIMITS.maxValueBytes) return { ok: false, key, error: 'VALUE_TOO_LARGE' };
  if (jsonDepthExceeds(jsonText, STATE_LIMITS.maxJsonDepth)) {
    return { ok: false, key, error: 'INVALID_ITEM' };
  }

  return { ok: true, key, deleted: false, jsonText, size, clientUpdatedAt };
}

/**
 * Decides what happens to every item, in submission order, and assigns
 * server_seq = maxSeq + 1, + 2, ... to the items that are actually written.
 *
 *   tombstone, row already deleted   -> 'deleted', no write (idempotent)
 *   tombstone, otherwise             -> 'deleted', write
 *   value identical to a live row    -> 'unchanged', no write
 *   value over quota                 -> 'rejected' QUOTA_EXCEEDED
 *   value otherwise                  -> 'saved', write
 *
 * A write that does not grow the user's usage is never rejected, so a user
 * who is already at the limit can still shrink or delete data.
 */
export function planStateWrites(
  items: readonly PreparedItem[],
  existing: ReadonlyMap<string, ExistingStateRow>,
  usage: Readonly<StateUsage>,
  maxSeq: number
): StatePlan {
  const results: StateItemResult[] = [];
  const writes: PlannedWrite[] = [];
  let liveKeys = usage.liveKeys;
  let totalBytes = usage.totalBytes;
  let tombstones = usage.tombstones;
  let seq = maxSeq;

  for (const item of items) {
    if (!item.ok) {
      results.push({ key: item.key, status: 'rejected', error: item.error });
      continue;
    }
    const row = existing.get(item.key);
    const rowIsLive = row !== undefined && !row.deleted;

    if (item.deleted) {
      if (row !== undefined && row.deleted) {
        results.push({ key: item.key, status: 'deleted', server_seq: row.serverSeq });
        continue;
      }
      if (rowIsLive) {
        liveKeys -= 1;
        totalBytes = Math.max(0, totalBytes - row.storedSize);
      }
      tombstones += 1;
      seq += 1;
      writes.push({
        key: item.key,
        deleted: true,
        jsonText: null,
        clientUpdatedAt: item.clientUpdatedAt,
        serverSeq: seq,
      });
      results.push({ key: item.key, status: 'deleted', server_seq: seq });
      continue;
    }

    if (rowIsLive && row.sameValue) {
      results.push({ key: item.key, status: 'unchanged', server_seq: row.serverSeq });
      continue;
    }

    const previousSize = rowIsLive ? row.storedSize : 0;
    const bytesAfter = Math.max(0, totalBytes - previousSize) + item.size;
    const liveAfter = rowIsLive ? liveKeys : liveKeys + 1;
    const tooManyKeys = !rowIsLive && liveAfter > STATE_LIMITS.maxLiveKeys;
    const tooManyBytes = bytesAfter > STATE_LIMITS.maxTotalBytes && item.size > previousSize;
    if (tooManyKeys || tooManyBytes) {
      results.push({ key: item.key, status: 'rejected', error: 'QUOTA_EXCEEDED' });
      continue;
    }

    liveKeys = liveAfter;
    totalBytes = bytesAfter;
    if (row !== undefined && row.deleted) tombstones = Math.max(0, tombstones - 1);
    seq += 1;
    writes.push({
      key: item.key,
      deleted: false,
      jsonText: item.jsonText,
      clientUpdatedAt: item.clientUpdatedAt,
      serverSeq: seq,
    });
    results.push({ key: item.key, status: 'saved', server_seq: seq });
  }

  return { results, writes, usage: { liveKeys, totalBytes, tombstones }, lastSeq: seq };
}

/**
 * Builds the JSON array handed to PostgreSQL. Values are spliced in as the
 * already-serialised text, so nothing is stringified twice.
 */
function buildLookupJson(items: readonly PreparedItem[]): string {
  const parts: string[] = [];
  for (const item of items) {
    if (!item.ok) continue;
    parts.push(
      item.jsonText === null
        ? `{"k":${JSON.stringify(item.key)}}`
        : `{"k":${JSON.stringify(item.key)},"v":${item.jsonText}}`
    );
  }
  return `[${parts.join(',')}]`;
}

function buildWriteJson(writes: readonly PlannedWrite[]): string {
  const parts = writes.map((w) => {
    const head =
      `{"k":${JSON.stringify(w.key)},"d":${w.deleted ? 'true' : 'false'},` +
      `"s":${w.serverSeq},"c":${JSON.stringify(w.clientUpdatedAt)}`;
    return w.jsonText === null ? `${head}}` : `${head},"v":${w.jsonText}}`;
  });
  return `[${parts.join(',')}]`;
}

// ── Query-string parsing (GET) ────────────────────────────────────────────────

function parseAfterSeq(raw: unknown): number {
  if (raw === undefined || raw === '') return 0;
  if (typeof raw !== 'string' || !/^\d{1,16}$/.test(raw)) {
    throw new HttpError(400, 'INVALID_AFTER_SEQ', 'after_seq must be a non-negative integer');
  }
  const n = Number(raw);
  if (!Number.isSafeInteger(n)) {
    throw new HttpError(400, 'INVALID_AFTER_SEQ', 'after_seq must be a non-negative integer');
  }
  return n;
}

function parseLimit(raw: unknown): number {
  const n = typeof raw === 'string' && /^\d{1,9}$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isFinite(n)) return STATE_LIMITS.defaultPageSize;
  return Math.min(Math.max(1, n), STATE_LIMITS.maxPageSize);
}

/** Returns null when no key filter was requested. */
function parseKeysFilter(raw: unknown): string[] | null {
  if (raw === undefined) return null;
  const chunks = Array.isArray(raw) ? raw : [raw];
  const keys = new Set<string>();
  for (const chunk of chunks) {
    if (typeof chunk !== 'string') {
      throw new HttpError(400, 'INVALID_KEYS', 'keys must be a comma separated list');
    }
    for (const part of chunk.split(',')) {
      const key = part.trim();
      if (key === '') continue;
      if (!STATE_KEY_RE.test(key)) {
        throw new HttpError(400, 'INVALID_KEYS', 'keys contains an invalid key name');
      }
      keys.add(key);
    }
  }
  if (keys.size === 0) return null;
  if (keys.size > STATE_LIMITS.maxLiveKeys) {
    throw new HttpError(400, 'INVALID_KEYS', 'keys lists too many key names');
  }
  return [...keys];
}

// ── GET /state ────────────────────────────────────────────────────────────────

interface StateRow {
  key: string;
  value: unknown;
  deleted: boolean;
  client_updated_at: Date | null;
  server_seq: string;
  updated_at: Date;
}

router.get(
  '/',
  requireAuth,
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const userId = req.sessionUserId as string;

    const afterSeq = parseAfterSeq(req.query['after_seq']);
    const limit = parseLimit(req.query['limit']);
    const keys = parseKeysFilter(req.query['keys']);

    const pool = getPool();
    if (pool === null) throw dbUnavailable();

    // One extra row tells us whether another page exists.
    const result =
      keys === null
        ? await pool.query<StateRow>(
            `SELECT key, value, deleted, client_updated_at, server_seq::text AS server_seq, updated_at
             FROM user_state
             WHERE user_id = $1 AND server_seq > $2
             ORDER BY user_state.server_seq ASC
             LIMIT $3`,
            [userId, afterSeq, limit + 1]
          )
        : await pool.query<StateRow>(
            `SELECT key, value, deleted, client_updated_at, server_seq::text AS server_seq, updated_at
             FROM user_state
             WHERE user_id = $1 AND server_seq > $2 AND key = ANY($4::text[])
             ORDER BY user_state.server_seq ASC
             LIMIT $3`,
            [userId, afterSeq, limit + 1, keys]
          );

    // NOTE: the SELECT aliases server_seq::text AS server_seq, so ORDER BY must
    // name the table column explicitly — a bare 'server_seq' would sort the
    // TEXT alias ('10' < '9') and break paging.
    let hasMore = result.rows.length > limit;
    let page = hasMore ? result.rows.slice(0, limit) : result.rows;

    // Byte budget: a page of large values must stay well under the platform's
    // response-size limit (Vercel Functions: 4.5 MB). Always return at least
    // one row so the client makes progress; the rest comes on the next page.
    let bytes = 0;
    for (let i = 0; i < page.length; i++) {
      const row = page[i]!;
      bytes += row.deleted || row.value == null ? 0 : Buffer.byteLength(JSON.stringify(row.value), 'utf8');
      if (bytes > PAGE_BYTE_BUDGET && i > 0) {
        page = page.slice(0, i);
        hasMore = true;
        break;
      }
    }

    const data = page.map((row) => ({
      key: row.key,
      value: row.deleted ? null : row.value ?? null,
      deleted: row.deleted,
      client_updated_at: row.client_updated_at,
      server_seq: Number(row.server_seq),
      updated_at: row.updated_at,
    }));
    const last = data[data.length - 1];

    res.json({
      data,
      meta: {
        count: data.length,
        has_more: hasMore,
        next_after_seq: last !== undefined ? last.server_seq : afterSeq,
      },
    });
  })
);

// ── PUT /state ────────────────────────────────────────────────────────────────

interface UsageRow {
  max_seq: string;
  live_keys: number;
  tombstones: number;
  total_bytes: string;
}

interface ExistingRowDb {
  key: string;
  deleted: boolean;
  server_seq: string;
  stored_size: number;
  same_value: boolean;
}

router.put(
  '/',
  requireAuth,
  rateLimit({
    name: 'state:write',
    limit: 120,
    windowSec: 3600,
    key: (req: Request) => req.sessionUserId,
    ignoreIp: true,
  }),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const userId = req.sessionUserId as string;

    const prepared = extractItems(req.body).map(prepareItem);

    const pool = getPool();
    if (pool === null) throw dbUnavailable();

    const plan = await withTransaction(pool, async (client): Promise<StatePlan> => {
      // Serialises writers of the same user until COMMIT / ROLLBACK. It must be
      // its own statement: the next one needs a snapshot taken AFTER the lock.
      await client.query(`SELECT pg_advisory_xact_lock(hashtext('state:' || $1::text))`, [userId]);

      const usageResult = await client.query<UsageRow>(
        `SELECT COALESCE(MAX(server_seq), 0)::text                                         AS max_seq,
                (COUNT(*) FILTER (WHERE NOT deleted))::int                                 AS live_keys,
                (COUNT(*) FILTER (WHERE deleted))::int                                     AS tombstones,
                COALESCE(SUM(pg_column_size(value)) FILTER (WHERE NOT deleted), 0)::text   AS total_bytes
         FROM user_state
         WHERE user_id = $1`,
        [userId]
      );
      const usageRow = usageResult.rows[0];
      const maxSeq = Number(usageRow?.max_seq ?? 0);
      const usage: StateUsage = {
        liveKeys: Number(usageRow?.live_keys ?? 0),
        tombstones: Number(usageRow?.tombstones ?? 0),
        totalBytes: Number(usageRow?.total_bytes ?? 0),
      };

      const existing = new Map<string, ExistingStateRow>();
      if (prepared.some((item) => item.ok)) {
        const existingResult = await client.query<ExistingRowDb>(
          `SELECT s.key,
                  s.deleted,
                  s.server_seq::text                              AS server_seq,
                  COALESCE(pg_column_size(s.value), 0)::int       AS stored_size,
                  COALESCE(s.value = (e.item -> 'v'), false)      AS same_value
           FROM jsonb_array_elements($2::jsonb) AS e(item)
           JOIN user_state s
             ON s.user_id = $1 AND s.key = (e.item ->> 'k')`,
          [userId, buildLookupJson(prepared)]
        );
        for (const row of existingResult.rows) {
          existing.set(row.key, {
            deleted: row.deleted,
            serverSeq: Number(row.server_seq),
            storedSize: Number(row.stored_size),
            sameValue: row.same_value === true,
          });
        }
      }

      const planned = planStateWrites(prepared, existing, usage, maxSeq);

      if (planned.writes.length > 0) {
        // Keys are unique within a request, so ON CONFLICT never touches the
        // same row twice. updated_at is maintained by trg_user_state_updated_at.
        await client.query(
          `INSERT INTO user_state (user_id, key, value, deleted, client_updated_at, server_seq)
           SELECT $1::uuid,
                  e.item ->> 'k',
                  e.item -> 'v',
                  (e.item ->> 'd')::boolean,
                  (e.item ->> 'c')::timestamptz,
                  (e.item ->> 's')::bigint
           FROM jsonb_array_elements($2::jsonb) AS e(item)
           ON CONFLICT (user_id, key) DO UPDATE
             SET value             = EXCLUDED.value,
                 deleted           = EXCLUDED.deleted,
                 client_updated_at = EXCLUDED.client_updated_at,
                 server_seq        = EXCLUDED.server_seq`,
          [userId, buildWriteJson(planned.writes)]
        );
      }

      if (planned.usage.tombstones > STATE_LIMITS.maxTombstones) {
        // Keep only the newest tombstones. The rows written above carry the
        // highest sequences, so they are never the ones removed and
        // MAX(server_seq) cannot move backwards.
        await client.query(
          `DELETE FROM user_state
           WHERE user_id = $1
             AND deleted
             AND server_seq <= (
               SELECT server_seq
               FROM user_state
               WHERE user_id = $1 AND deleted
               ORDER BY server_seq DESC
               OFFSET $2
               LIMIT 1
             )`,
          [userId, STATE_LIMITS.maxTombstones]
        );
      }

      return planned;
    });

    const meta = { saved: 0, unchanged: 0, deleted: 0, rejected: 0, last_seq: plan.lastSeq };
    for (const result of plan.results) meta[result.status] += 1;

    res.json({ results: plan.results, meta });
  })
);

export { router as stateRouter };
