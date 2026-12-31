/**
 * ZAD API — database-backed rate limiting
 *
 * In-memory counters do not work on serverless (every instance has its own
 * memory), so limits are counted in PostgreSQL (table rate_limits, migration
 * 006) with one atomic upsert per request.
 *
 * Fixed-window algorithm: the window start is now() floored to windowSec.
 * Buckets hold a SHA-256 prefix of the key, never the raw IP / email.
 *
 * Fail-open: if the database is unavailable the request is allowed (the
 * routes behind the limiter will answer 503 themselves when they need the DB).
 * Such a result carries `degraded: true`, so a route that keeps working
 * without the database (the AI proxy) can apply its own fallback limit; the
 * rateLimit() middleware below ignores the flag.
 */
import { NextFunction, Request, RequestHandler, Response } from 'express';
import { Pool } from 'pg';
import { getPool } from '../db/index.js';
import { getClientIp, hashKey } from './clientIp.js';
import { HttpError } from './httpError.js';

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  /** Seconds until the current window ends */
  retryAfterSec: number;
  /**
   * True when the hit could NOT be counted (the query failed) and the request
   * was allowed only because the limiter fails open. Absent on a real count.
   */
  degraded?: boolean;
}

/**
 * Counts one hit against `bucket` and reports whether it is within `limit`.
 * Never throws: on DB failure it returns allowed=true with degraded=true.
 */
export async function consumeRateLimit(
  pool: Pool,
  bucket: string,
  limit: number,
  windowSec: number
): Promise<RateLimitResult> {
  try {
    const result = await pool.query<{ hits: number; retry_after: number }>(
      `WITH w AS (
         SELECT to_timestamp(floor(extract(epoch FROM now()) / $2::int) * $2::int) AS ws
       )
       INSERT INTO rate_limits (bucket, window_start, hits, expires_at)
       SELECT $1, w.ws, 1, w.ws + make_interval(secs => $2::int * 2)
       FROM w
       ON CONFLICT (bucket, window_start)
       DO UPDATE SET hits = rate_limits.hits + 1
       RETURNING hits,
                 GREATEST(1, CEIL(extract(epoch FROM (window_start + make_interval(secs => $2::int) - now()))))::int AS retry_after`,
      [bucket, windowSec]
    );
    const row = result.rows[0];
    const hits = row ? Number(row.hits) : 1;
    const retryAfterSec = row ? Number(row.retry_after) : windowSec;
    return {
      allowed: hits <= limit,
      limit,
      remaining: Math.max(0, limit - hits),
      retryAfterSec: Number.isFinite(retryAfterSec) ? retryAfterSec : windowSec,
    };
  } catch (err) {
    process.stderr.write(
      JSON.stringify({
        ts: new Date().toISOString(),
        level: 'warn',
        msg: 'rate limit check failed — allowing request',
        error: err instanceof Error ? err.message : String(err),
      }) + '\n'
    );
    return { allowed: true, limit, remaining: limit, retryAfterSec: 0, degraded: true };
  }
}

export interface RateLimitOptions {
  /** Bucket namespace, e.g. 'auth:login' */
  name: string;
  /** Max hits per window */
  limit: number;
  windowSec: number;
  /**
   * Extra key material besides the client IP (e.g. the e-mail being attempted).
   * Return null/undefined to key on IP only.
   */
  key?: (req: Request) => string | null | undefined;
  /** Key on `key(req)` only and ignore the IP (default false) */
  ignoreIp?: boolean;
}

/**
 * Express middleware factory. Answers 429 RATE_LIMITED with Retry-After when
 * the bucket is exhausted. No-op when the database is not configured.
 */
export function rateLimit(options: RateLimitOptions): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    const pool = getPool();
    if (pool === null) {
      next();
      return;
    }
    const extra = options.key ? options.key(req) : null;
    const ip = options.ignoreIp ? null : getClientIp(req);
    const bucket = `${options.name}:${hashKey(ip, extra)}`;

    consumeRateLimit(pool, bucket, options.limit, options.windowSec).then(
      (result) => {
        res.setHeader('RateLimit-Limit', String(result.limit));
        res.setHeader('RateLimit-Remaining', String(result.remaining));
        if (!result.allowed) {
          next(
            new HttpError(429, 'RATE_LIMITED', 'Too many requests — please try again later', {
              headers: { 'Retry-After': String(result.retryAfterSec) },
              extra: { retryAfterSec: result.retryAfterSec },
            })
          );
          return;
        }
        next();
      },
      () => next() // consumeRateLimit never rejects, but stay fail-open regardless
    );
  };
}
