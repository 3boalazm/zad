/**
 * ZAD API — Database module
 *
 * One pg.Pool per process / function instance, created LAZILY on first use.
 *
 * Why lazy: on Vercel the entry point is api/index.ts -> app.ts. server.ts
 * (the self-hosted listener) never runs there, so the pool cannot be created
 * in server.ts only. getPool() therefore builds the pool on demand from
 * config.databaseUrl and caches it at module scope, which is the lifetime
 * Vercel recommends for database pools in Functions.
 *
 * Design decisions:
 *   - No ORM, no query builder. Plain SQL.
 *   - Migrations live in api/db/migrations and are applied with
 *     `npm run migrate` (backend-scripts/migrate.mjs), never at request time.
 *   - TLS: verified TLS for every non-local host. A `sslmode` parameter in the
 *     URL always wins (pg parses it itself).
 *   - On Vercel the pool is registered with attachDatabasePool() so idle
 *     connections are released before the instance is suspended.
 */

import { Pool, PoolClient, PoolConfig, types } from 'pg';
import { config } from '../config/index.js';

export type DbStatus = 'not_configured' | 'connecting' | 'ok' | 'error';

// DATE (oid 1082) -> keep the literal 'YYYY-MM-DD' string. The default parser
// builds a JS Date at local midnight, which shifts the day when the process
// time zone is not UTC and serialises as a full timestamp.
types.setTypeParser(1082, (value: string) => value);

let _pool: Pool | null = null;
let _poolInitFailed = false;

function isLocalHost(host: string): boolean {
  const h = host.toLowerCase();
  return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]' || h.endsWith('.localhost');
}

function logDb(level: 'info' | 'warn' | 'error', msg: string, extra: Record<string, unknown> = {}): void {
  const line = JSON.stringify({ ts: new Date().toISOString(), level, msg, ...extra }) + '\n';
  (level === 'error' ? process.stderr : process.stdout).write(line);
}

/**
 * pg 8 treats sslmode=require | prefer | verify-ca as verify-full (full
 * certificate verification) and prints a deprecation warning on every cold
 * start, because pg 9 will switch to the weaker libpq semantics. Managed
 * providers (Neon, and the Vercel integration that injects DATABASE_URL) hand
 * out URLs with sslmode=require. Make today's behaviour explicit so the
 * connection stays fully verified across the pg upgrade and the log is quiet.
 * URLs that opt into libpq semantics (uselibpqcompat=true) are left alone.
 */
export function normalizeSslMode(connectionString: string): string {
  if (/[?&]uselibpqcompat=true(?:&|$)/.test(connectionString)) return connectionString;
  return connectionString.replace(
    /([?&]sslmode=)(?:require|prefer|verify-ca)(?=&|$)/,
    '$1verify-full'
  );
}

/**
 * Builds the pg PoolConfig for a connection string.
 * Exported for unit tests — pure function of (connectionString, env).
 *
 * SSL resolution order:
 *   1. URL contains sslmode=...        -> leave `ssl` unset, pg honours the URL
 *   2. DB_SSL=false | disable          -> plain TCP
 *   3. DB_SSL=no-verify                -> TLS without certificate verification
 *   4. DB_SSL=true | require           -> verified TLS
 *   5. otherwise                       -> verified TLS for remote hosts,
 *                                         plain TCP for localhost
 */
export function buildPoolConfig(
  connectionString: string,
  env: NodeJS.ProcessEnv = process.env
): PoolConfig {
  const serverless = Boolean(env['VERCEL']) || Boolean(env['AWS_LAMBDA_FUNCTION_NAME']);

  const maxRaw = Number(env['DB_POOL_MAX']);
  const max = Number.isInteger(maxRaw) && maxRaw >= 1 && maxRaw <= 50
    ? maxRaw
    : serverless ? 5 : 10;

  connectionString = normalizeSslMode(connectionString);

  const cfg: PoolConfig = {
    connectionString,
    max,
    // Serverless: release idle sockets quickly so a suspended instance does
    // not pin connections. 10s connect timeout covers a scale-to-zero wake-up.
    idleTimeoutMillis: serverless ? 5_000 : 30_000,
    connectionTimeoutMillis: 10_000,
    allowExitOnIdle: !serverless,
  };

  let host = '';
  let hasSslMode = false;
  try {
    const u = new URL(connectionString);
    host = u.hostname;
    hasSslMode = u.searchParams.has('sslmode') || u.searchParams.has('ssl');
  } catch {
    // Unparseable URL (e.g. unix socket form) — let pg deal with it.
  }

  if (!hasSslMode) {
    const mode = (env['DB_SSL'] ?? '').toLowerCase();
    if (mode === 'false' || mode === 'disable' || mode === '0') {
      cfg.ssl = false;
    } else if (mode === 'no-verify') {
      cfg.ssl = { rejectUnauthorized: false };
    } else if (mode === 'true' || mode === 'require' || mode === '1') {
      cfg.ssl = true;
    } else {
      cfg.ssl = host !== '' && !isLocalHost(host);
    }
  }

  return cfg;
}

/**
 * Creates and stores the singleton pool. Idempotent: a second call returns
 * the existing pool. Used by server.ts at startup and by getPool() lazily.
 */
export function createPool(connectionString: string): Pool {
  if (_pool !== null) return _pool;

  const pool = new Pool(buildPoolConfig(connectionString));

  // Log pool-level errors so they don't silently crash the process
  pool.on('error', (err) => {
    logDb('error', 'pg pool idle client error', { error: err.message });
  });

  if (process.env['VERCEL']) {
    try {
      // Optional dependency at runtime: only meaningful on Vercel (Fluid compute).
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const fns = require('@vercel/functions') as { attachDatabasePool?: (p: unknown) => void };
      fns.attachDatabasePool?.(pool);
    } catch (err) {
      logDb('warn', 'attachDatabasePool unavailable', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  _pool = pool;
  return pool;
}

/**
 * Returns the pool, creating it on first use when DATABASE_URL is configured.
 * Returns null when no database is configured (routes answer 503).
 */
export function getPool(): Pool | null {
  if (_pool !== null) return _pool;
  if (config.databaseUrl === null || _poolInitFailed) return null;
  try {
    return createPool(config.databaseUrl);
  } catch (err) {
    _poolInitFailed = true;
    logDb('error', 'failed to create pg pool', {
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

/**
 * Pings the database with SELECT 1.
 *   'not_configured' — no DATABASE_URL
 *   'ok'             — query succeeded
 *   'error'          — pool exists but the query failed
 * Never throws.
 */
export async function getDbStatus(): Promise<DbStatus> {
  const pool = getPool();
  if (pool === null) return config.databaseUrl === null ? 'not_configured' : 'error';
  try {
    await pool.query('SELECT 1');
    return 'ok';
  } catch (err) {
    logDb('error', 'db health check failed', {
      error: err instanceof Error ? err.message : String(err),
      code: (err as { code?: string } | null)?.code,
    });
    return 'error';
  }
}

/**
 * Runs fn inside a transaction on a single checked-out client.
 * COMMITs on success, ROLLBACKs on any throw, always releases the client.
 */
export async function withTransaction<T>(
  pool: Pool,
  fn: (client: PoolClient) => Promise<T>
): Promise<T> {
  const client = await pool.connect();
  let broken = false;
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      broken = true; // connection is unusable — destroy it instead of reusing
    }
    throw err;
  } finally {
    client.release(broken);
  }
}

const CONNECTION_ERROR_CODES = new Set([
  'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'EPIPE',
  '57P01', // admin_shutdown
  '57P02', // crash_shutdown
  '57P03', // cannot_connect_now
  '53300', // too_many_connections
  '08000', '08001', '08003', '08004', '08006', '08P01',
]);

/** True when err looks like "the database is unreachable", not a query bug. */
export function isDbConnectionError(err: unknown): boolean {
  if (err === null || typeof err !== 'object') return false;
  const code = (err as { code?: unknown }).code;
  if (typeof code === 'string' && CONNECTION_ERROR_CODES.has(code)) return true;
  const message = (err as { message?: unknown }).message;
  return typeof message === 'string' &&
    /timeout exceeded when trying to connect|Connection terminated|connection timeout/i.test(message);
}

/**
 * Gracefully closes all pool connections (self-hosted shutdown, tests).
 */
export async function closePool(): Promise<void> {
  if (_pool !== null) {
    const pool = _pool;
    _pool = null;
    await pool.end();
  }
  _poolInitFailed = false;
}
