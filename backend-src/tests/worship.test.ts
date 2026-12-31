/**
 * ZAD API — Worship + Sync unit tests
 * Sprint Z6: endpoint auth boundary without a real DB.
 * Sprint Z17: validation helpers + handler behaviour against a fake pool.
 *
 * Pattern mirrors existing test suite (auth.test.ts, health.test.ts):
 *   - Dynamic require() for module-level imports
 *   - node:http directly (no supertest)
 *   - before/after via require('node:test')
 *
 * Auth boundary tested (real requireAuth, no database):
 *   - No cookie                → 401 NO_SESSION (always, before any validation)
 *   - Fake cookie, no real DB  → 503 DB_UNAVAILABLE (pool null)
 *                                or 401 SESSION_INVALID (pool exists)
 *     Both indicate: not authenticated. We assert status !== 200.
 *
 * Handler behaviour (validation, ordering, transaction shape, replay header,
 * per-item isolation) needs an authenticated request. No database is used:
 * the two seams the routers call at request time are swapped for fakes
 * while `fakeDb` is set —
 *   - middleware/requireAuth.requireAuth → authenticates as TEST_USER
 *   - db/index.getPool                   → a scripted in-memory pool
 * With `fakeDb === null` both delegate to the real implementations, so the
 * auth-boundary suites below still exercise the production code path.
 *
 * End-to-end behaviour against PostgreSQL is verified by smoke_test_z6.sh.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { NextFunction, Request, RequestHandler, Response } from 'express';

// Must happen before anything loads config/index.ts.
delete process.env['DATABASE_URL'];

// ── Fake database ─────────────────────────────────────────────────────────────

interface QueryCall { sql: string; params: unknown[] }
interface QueryResult { rows: unknown[]; rowCount?: number }
type Responder = (sql: string, params: unknown[]) => QueryResult | Error | undefined;

class FakeDb {
  calls: QueryCall[] = [];
  connects = 0;
  releases: boolean[] = [];
  /** When true getPool() answers null, i.e. "DATABASE_URL not configured". */
  unconfigured = false;
  responder: Responder = () => undefined;

  private run(sql: string, params: unknown[] = []): QueryResult {
    const flat = sql.replace(/\s+/g, ' ').trim();
    this.calls.push({ sql: flat, params });
    const out = this.responder(flat, params);
    if (out instanceof Error) throw out;
    return out ?? { rows: [], rowCount: 0 };
  }

  readonly pool = {
    query: async (sql: string, params?: unknown[]): Promise<QueryResult> => this.run(sql, params),
    connect: async () => {
      this.connects++;
      return {
        query: async (sql: string, params?: unknown[]): Promise<QueryResult> => this.run(sql, params),
        release: (destroy?: boolean): void => { this.releases.push(destroy === true); },
      };
    },
  };

  /** SQL statements in order, without the rate-limit bookkeeping. */
  statements(): string[] {
    return this.calls.map((c) => c.sql).filter((s) => !s.includes('rate_limits'));
  }

  has(fragment: string): boolean {
    return this.calls.some((c) => c.sql.includes(fragment));
  }
}

const TEST_USER = '11111111-2222-4333-8444-555555555555';
let fakeDb: FakeDb | null = null;

/* eslint-disable @typescript-eslint/no-require-imports */
const authModule = require('../middleware/requireAuth.js') as { requireAuth: RequestHandler };
const dbModule = require('../db/index.js') as { getPool: () => unknown };
const { SESSION_COOKIE } = require('../auth/session.js') as typeof import('../auth/session.js');
/* eslint-enable @typescript-eslint/no-require-imports */

const realRequireAuth = authModule.requireAuth;
const realGetPool = dbModule.getPool;

authModule.requireAuth = (req: Request, res: Response, next: NextFunction): void => {
  if (fakeDb === null) {
    realRequireAuth(req, res, next);
    return;
  }
  req.sessionUserId = TEST_USER;
  req.sessionId = 'test-session';
  next();
};
dbModule.getPool = (): unknown => {
  if (fakeDb === null) return realGetPool();
  return fakeDb.unconfigured ? null : fakeDb.pool;
};

const FAKE_COOKIE = `${SESSION_COOKIE}=0000000000000000000000000000000000000000000000000000000000000000`;

// ── HTTP helpers ──────────────────────────────────────────────────────────────

interface HttpResult {
  status: number;
  body: Record<string, unknown>;
  headers: http.IncomingHttpHeaders;
}

function request(
  server: http.Server,
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
  cookie = ''
): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const addr = server.address() as { port: number };
    const data = body === undefined ? undefined : JSON.stringify(body);
    const req  = http.request(
      {
        host: '127.0.0.1',
        port: addr.port,
        path,
        method,
        headers: {
          ...(data !== undefined
            ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) }
            : {}),
          ...(cookie ? { cookie } : {}),
        },
      },
      (res) => {
        let raw = '';
        res.on('data', (c: string) => { raw += c; });
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            body: JSON.parse(raw) as Record<string, unknown>,
            headers: res.headers,
          });
        });
      }
    );
    req.on('error', reject);
    if (data !== undefined) req.write(data);
    req.end();
  });
}

function httpPost(server: http.Server, path: string, body: unknown, cookie = ''): Promise<HttpResult> {
  return request(server, 'POST', path, body, cookie);
}

function httpGet(server: http.Server, path: string, cookie = ''): Promise<HttpResult> {
  return request(server, 'GET', path, undefined, cookie);
}

function errorCode(res: HttpResult): unknown {
  return (res.body['error'] as Record<string, unknown> | undefined)?.['code'];
}

async function startServer(): Promise<http.Server> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { createApp } = require('../app.js') as typeof import('../app.js');
  const app = createApp();
  return new Promise<http.Server>((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function stopServer(server: http.Server): Promise<void> {
  return new Promise<void>((resolve) => server.close(() => resolve()));
}

// ── Validation helpers (pure) ─────────────────────────────────────────────────
describe('worship validation helpers', () => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  const {
    isValidLogDate, checkPayload, checkIdempotencyKey, parseSeq, MAX_PAYLOAD_BYTES,
  } = require('../worship/worship.router.js') as typeof import('../worship/worship.router.js');
  /* eslint-enable @typescript-eslint/no-require-imports */

  it('accepts real calendar dates inside 2000-01-01..2100-12-31', () => {
    for (const d of ['2000-01-01', '2026-06-16', '2024-02-29', '2100-12-31']) {
      assert.equal(isValidLogDate(d), true, d);
    }
  });

  it('rejects dates that match the pattern but do not exist', () => {
    for (const d of ['2026-02-30', '2025-02-29', '2026-04-31', '2026-13-01', '2026-00-10', '2026-01-00', '2026-01-32']) {
      assert.equal(isValidLogDate(d), false, d);
    }
  });

  it('rejects out-of-range dates and anything that is not YYYY-MM-DD', () => {
    const bad: unknown[] = [
      '1999-12-31', '2101-01-01', '0001-01-01', '9999-12-31',
      '2026-6-16', '2026/06/16', '2026-06-16T00:00:00Z', ' 2026-06-16', '2026-06-16\n',
      '', 20260616, null, undefined, {}, ['2026-06-16'], new Date(),
    ];
    for (const d of bad) assert.equal(isValidLogDate(d), false, String(d));
  });

  it('accepts object payloads and defaults a missing payload to {}', () => {
    assert.deepEqual(checkPayload(undefined), { ok: true, json: '{}' });
    assert.deepEqual(checkPayload(null), { ok: true, json: '{}' });
    assert.deepEqual(checkPayload({ fajr: true }), { ok: true, json: '{"fajr":true}' });
  });

  it('rejects payloads that are not plain objects', () => {
    for (const p of [[], [1], 'x', 5, true]) {
      assert.deepEqual(checkPayload(p), { ok: false, reason: 'not_object' });
    }
  });

  it('enforces the 64 KB payload ceiling in UTF-8 bytes', () => {
    assert.equal(MAX_PAYLOAD_BYTES, 64 * 1024);
    const overhead = Buffer.byteLength(JSON.stringify({ a: '' }), 'utf8');
    assert.equal(checkPayload({ a: 'x'.repeat(MAX_PAYLOAD_BYTES - overhead) }).ok, true);
    assert.deepEqual(
      checkPayload({ a: 'x'.repeat(MAX_PAYLOAD_BYTES - overhead + 1) }),
      { ok: false, reason: 'too_large' }
    );
    // Arabic letters are 2 bytes each: 40 000 chars = 80 000 bytes > 64 KB.
    assert.deepEqual(checkPayload({ a: 'ز'.repeat(40_000) }), { ok: false, reason: 'too_large' });
  });

  it('rejects NUL characters (JSONB cannot store them) but not the literal text \\u0000', () => {
    assert.deepEqual(checkPayload({ a: 'x\u0000y' }), { ok: false, reason: 'invalid_text' });
    assert.deepEqual(checkPayload({ 'k\u0000': 1 }), { ok: false, reason: 'invalid_text' });
    assert.deepEqual(checkPayload({ a: '\\\u0000' }), { ok: false, reason: 'invalid_text' });
    assert.equal(checkPayload({ a: '\\u0000' }).ok, true);
    assert.equal(checkPayload({ a: 'tab\there' }).ok, true);
  });

  it('validates idempotency keys', () => {
    assert.deepEqual(checkIdempotencyKey(undefined), { ok: true, key: null });
    assert.deepEqual(checkIdempotencyKey(null), { ok: true, key: null });
    assert.deepEqual(checkIdempotencyKey('2026-06-16:1718500000'), { ok: true, key: '2026-06-16:1718500000' });
    assert.deepEqual(checkIdempotencyKey('k'.repeat(128)), { ok: true, key: 'k'.repeat(128) });
    for (const bad of ['', 'k'.repeat(129), 'a\u0000b', 'a\nb', 42, {}, ['k']]) {
      assert.deepEqual(checkIdempotencyKey(bad), { ok: false });
    }
  });

  it('parses sequence cursors strictly', () => {
    assert.equal(parseSeq(0), 0);
    assert.equal(parseSeq(42), 42);
    assert.equal(parseSeq('42'), 42);
    assert.equal(parseSeq('9007199254740991'), Number.MAX_SAFE_INTEGER);
    for (const bad of [-1, 1.5, NaN, Infinity, '9007199254740993', '-1', '1e3', '0x10', '', ' 1', 'abc', true, null, undefined, [1]]) {
      assert.equal(parseSeq(bad), null, String(bad));
    }
  });
});

// ── POST /worship/logs ────────────────────────────────────────────────────────
describe('POST /worship/logs — auth boundary', () => {
  let server: http.Server;

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { before, after } = require('node:test') as typeof import('node:test');

  before(async () => { server = await startServer(); });
  after(async () => { await stopServer(server); });

  it('returns 401 NO_SESSION when no cookie present', async () => {
    const { status, body } = await httpPost(server, '/api/v1/worship/logs', { log_date: '2026-06-16', payload: {} });
    assert.equal(status, 401);
    const err = body['error'] as Record<string, unknown>;
    assert.equal(err['code'], 'NO_SESSION');
  });

  it('checks the session BEFORE the body: invalid dates still answer 401 without a cookie', async () => {
    for (const log_date of ['2026-02-30', '2026-13-01', '1999-12-31', 'not-a-date']) {
      const res = await httpPost(server, '/api/v1/worship/logs', { log_date, payload: {} });
      assert.equal(res.status, 401, log_date);
      assert.equal(errorCode(res), 'NO_SESSION');
    }
  });

  it('returns non-200 when fake cookie (not authenticated)', async () => {
    const { status } = await httpPost(
      server,
      '/api/v1/worship/logs',
      { log_date: '2026-06-16', payload: {} },
      FAKE_COOKIE
    );
    // Pool may or may not be configured depending on test order.
    // Either 401 SESSION_INVALID (pool exists, fake token not in DB)
    // or 503 DB_UNAVAILABLE (pool null). Both mean: not authenticated.
    assert.notEqual(status, 200);
    assert.ok(status === 401 || status === 503, `expected 401 or 503, got ${status}`);
  });

  it('answers malformed JSON with 400 BAD_JSON', async () => {
    const addr = server.address() as { port: number };
    const res = await fetch(`http://127.0.0.1:${addr.port}/api/v1/worship/logs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"log_date":',
    });
    assert.equal(res.status, 400);
    const body = (await res.json()) as { error: { code: string } };
    assert.equal(body.error.code, 'BAD_JSON');
  });
});

// ── GET /worship/logs ─────────────────────────────────────────────────────────
describe('GET /worship/logs — auth boundary', () => {
  let server: http.Server;

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { before, after } = require('node:test') as typeof import('node:test');

  before(async () => { server = await startServer(); });
  after(async () => { await stopServer(server); });

  it('returns 401 NO_SESSION when no cookie present', async () => {
    const { status, body } = await httpGet(server, '/api/v1/worship/logs');
    assert.equal(status, 401);
    const err = body['error'] as Record<string, unknown>;
    assert.equal(err['code'], 'NO_SESSION');
  });

  it('checks the session BEFORE the query: bad since / order still answer 401 without a cookie', async () => {
    for (const qs of ['since=2026-02-30', 'order=sideways', 'after_seq=-1']) {
      const res = await httpGet(server, `/api/v1/worship/logs?${qs}`);
      assert.equal(res.status, 401, qs);
      assert.equal(errorCode(res), 'NO_SESSION');
    }
  });

  it('returns non-200 when fake cookie (not authenticated)', async () => {
    const { status } = await httpGet(server, '/api/v1/worship/logs', FAKE_COOKIE);
    assert.notEqual(status, 200);
    assert.ok(status === 401 || status === 503, `expected 401 or 503, got ${status}`);
  });
});

// ── POST /sync/push ───────────────────────────────────────────────────────────
describe('POST /sync/push — auth boundary', () => {
  let server: http.Server;

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { before, after } = require('node:test') as typeof import('node:test');

  before(async () => { server = await startServer(); });
  after(async () => { await stopServer(server); });

  it('returns 401 NO_SESSION when no cookie present', async () => {
    const { status, body } = await httpPost(server, '/api/v1/sync/push', { changes: [] });
    assert.equal(status, 401);
    const err = body['error'] as Record<string, unknown>;
    assert.equal(err['code'], 'NO_SESSION');
  });

  it('checks the session BEFORE the batch: an invalid date still answers 401 without a cookie', async () => {
    const res = await httpPost(server, '/api/v1/sync/push', { changes: [{ log_date: '2026-02-30', payload: {} }] });
    assert.equal(res.status, 401);
    assert.equal(errorCode(res), 'NO_SESSION');
  });

  it('returns non-200 when fake cookie (not authenticated)', async () => {
    const { status } = await httpPost(
      server,
      '/api/v1/sync/push',
      { changes: [{ log_date: '2026-06-16', payload: {} }] },
      FAKE_COOKIE
    );
    assert.notEqual(status, 200);
    assert.ok(status === 401 || status === 503, `expected 401 or 503, got ${status}`);
  });
});

// ── POST /sync/pull ───────────────────────────────────────────────────────────
describe('POST /sync/pull — auth boundary', () => {
  let server: http.Server;

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { before, after } = require('node:test') as typeof import('node:test');

  before(async () => { server = await startServer(); });
  after(async () => { await stopServer(server); });

  it('returns 401 NO_SESSION when no cookie present', async () => {
    const { status, body } = await httpPost(server, '/api/v1/sync/pull', { after_seq: 0 });
    assert.equal(status, 401);
    const err = body['error'] as Record<string, unknown>;
    assert.equal(err['code'], 'NO_SESSION');
  });

  it('returns non-200 when fake cookie (not authenticated)', async () => {
    const { status } = await httpPost(server, '/api/v1/sync/pull', { after_seq: 0 }, FAKE_COOKIE);
    assert.notEqual(status, 200);
    assert.ok(status === 401 || status === 503, `expected 401 or 503, got ${status}`);
  });
});

// ── Authenticated handlers against the fake pool ──────────────────────────────

const UPSERT_ROW = {
  id: 'aaaaaaaa-0000-4000-8000-000000000001',
  user_id: TEST_USER,
  log_date: '2026-06-16',
  payload: { fajr: true },
  server_seq: '7',
  created_at: '2026-06-16T04:00:00.000Z',
  updated_at: '2026-06-16T04:00:00.000Z',
};

function pgError(message: string, code: string): Error {
  return Object.assign(new Error(message), { code });
}

describe('POST /worship/logs — authenticated (fake pool)', () => {
  let server: http.Server;
  let db: FakeDb;

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { before, after, beforeEach } = require('node:test') as typeof import('node:test');

  before(async () => { server = await startServer(); });
  beforeEach(() => { db = new FakeDb(); fakeDb = db; });
  after(async () => { fakeDb = null; await stopServer(server); });

  it('rejects impossible and out-of-range dates with 400 INVALID_LOG_DATE before touching the DB', async () => {
    const bad: unknown[] = ['2026-02-30', '2025-02-29', '2026-13-01', '1999-12-31', '2101-01-01', '2026-6-16', 20260616, null];
    for (const log_date of bad) {
      const res = await httpPost(server, '/api/v1/worship/logs', { log_date, payload: {} });
      assert.equal(res.status, 400, String(log_date));
      assert.equal(errorCode(res), 'INVALID_LOG_DATE');
    }
    const missing = await httpPost(server, '/api/v1/worship/logs', { payload: {} });
    assert.equal(missing.status, 400);
    assert.equal(errorCode(missing), 'INVALID_LOG_DATE');

    assert.equal(db.connects, 0);
    assert.deepEqual(db.statements(), []);
  });

  it('rejects non-object and oversized payloads with 400 INVALID_PAYLOAD', async () => {
    for (const payload of [[], 'text', 5, { blob: 'x'.repeat(70 * 1024) }, { a: 'nul\u0000' }]) {
      const res = await httpPost(server, '/api/v1/worship/logs', { log_date: '2026-06-16', payload });
      assert.equal(res.status, 400);
      assert.equal(errorCode(res), 'INVALID_PAYLOAD');
    }
    assert.equal(db.connects, 0);
  });

  it('rejects a bad idempotency_key with 400 INVALID_IDEMPOTENCY_KEY', async () => {
    for (const idempotency_key of ['k'.repeat(129), '', 42]) {
      const res = await httpPost(server, '/api/v1/worship/logs', { log_date: '2026-06-16', idempotency_key });
      assert.equal(res.status, 400);
      assert.equal(errorCode(res), 'INVALID_IDEMPOTENCY_KEY');
    }
    assert.equal(db.connects, 0);
  });

  it('validates before reporting a missing database: 400 first, then 503 DB_UNAVAILABLE', async () => {
    db.unconfigured = true;
    const invalid = await httpPost(server, '/api/v1/worship/logs', { log_date: '2026-02-30' });
    assert.equal(invalid.status, 400);
    const valid = await httpPost(server, '/api/v1/worship/logs', { log_date: '2026-06-16' });
    assert.equal(valid.status, 503);
    assert.equal(errorCode(valid), 'DB_UNAVAILABLE');
  });

  it('upserts inside one transaction, under the user lock, and returns log_date as YYYY-MM-DD', async () => {
    db.responder = (sql) => (sql.startsWith('INSERT INTO worship_log') ? { rows: [UPSERT_ROW] } : undefined);

    const res = await httpPost(server, '/api/v1/worship/logs', {
      log_date: '2026-06-16', payload: { fajr: true }, idempotency_key: 'key-1',
    });

    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { data: UPSERT_ROW });
    assert.equal(res.headers['idempotent-replay'], undefined);
    assert.equal(res.headers['cache-control'], 'no-store');

    const sql = db.statements();
    assert.equal(sql.length, 7);
    assert.equal(sql[0], 'BEGIN');
    assert.match(sql[1]!, /^SELECT pg_advisory_xact_lock\(hashtext\(\$1::text\)\)$/);
    assert.match(sql[2]!, /^SELECT status, body FROM idempotency_keys WHERE key = \$1 AND user_id = \$2/);
    assert.match(sql[3]!, /^INSERT INTO worship_log .*ON CONFLICT \(user_id, log_date\).*to_char\(log_date, 'YYYY-MM-DD'\) AS log_date/);
    assert.match(sql[4]!, /^INSERT INTO idempotency_keys .*ON CONFLICT \(user_id, key\)/);
    assert.match(sql[5]!, /^INSERT INTO sync_cursors /);
    assert.equal(sql[6], 'COMMIT');

    const upsert = db.calls.find((c) => c.sql.startsWith('INSERT INTO worship_log'))!;
    assert.deepEqual(upsert.params, [TEST_USER, '2026-06-16', '{"fajr":true}']);
    const cursor = db.calls.find((c) => c.sql.startsWith('INSERT INTO sync_cursors'))!;
    assert.deepEqual(cursor.params, [TEST_USER, '7']);

    assert.equal(db.connects, 1);
    assert.deepEqual(db.releases, [false]);
  });

  it('skips the idempotency statements when no key is sent', async () => {
    db.responder = (sql) => (sql.startsWith('INSERT INTO worship_log') ? { rows: [UPSERT_ROW] } : undefined);
    const res = await httpPost(server, '/api/v1/worship/logs', { log_date: '2026-06-16' });
    assert.equal(res.status, 200);
    assert.equal(db.has('idempotency_keys'), false);
    const upsert = db.calls.find((c) => c.sql.startsWith('INSERT INTO worship_log'))!;
    assert.equal(upsert.params[2], '{}');
  });

  it('replays a cached response with Idempotent-Replay: true and writes nothing', async () => {
    const cachedBody = { data: { ...UPSERT_ROW, server_seq: '3' } };
    db.responder = (sql) =>
      sql.startsWith('SELECT status, body FROM idempotency_keys')
        ? { rows: [{ status: 200, body: cachedBody }] }
        : undefined;

    const res = await httpPost(server, '/api/v1/worship/logs', {
      log_date: '2026-06-16', payload: { fajr: false }, idempotency_key: 'key-1',
    });

    assert.equal(res.status, 200);
    assert.deepEqual(res.body, cachedBody);
    assert.equal(res.headers['idempotent-replay'], 'true');
    const sql = db.statements();
    assert.equal(sql.length, 4);
    assert.equal(sql[0], 'BEGIN');
    assert.match(sql[1]!, /^SELECT pg_advisory_xact_lock/);
    assert.match(sql[2]!, /^SELECT status, body FROM idempotency_keys/);
    assert.equal(sql[3], 'COMMIT');
    assert.deepEqual(db.calls.find((c) => c.sql.includes('FROM idempotency_keys'))!.params, ['key-1', TEST_USER]);
    assert.deepEqual(db.releases, [false]);
  });

  it('rolls back and releases the client when a statement fails', async () => {
    db.responder = (sql) =>
      sql.startsWith('INSERT INTO worship_log') ? pgError('boom', 'XX000') : undefined;

    const res = await httpPost(server, '/api/v1/worship/logs', { log_date: '2026-06-16' });

    assert.equal(res.status, 500);
    assert.equal(errorCode(res), 'INTERNAL_ERROR');
    assert.equal(db.statements().at(-1), 'ROLLBACK');
    assert.equal(db.has('COMMIT'), false);
    assert.deepEqual(db.releases, [false]);
  });

  it('maps a lost connection to 503 and destroys the client when ROLLBACK fails too', async () => {
    db.responder = (sql) =>
      sql.startsWith('INSERT INTO worship_log') || sql === 'ROLLBACK'
        ? pgError('Connection terminated unexpectedly', 'ECONNRESET')
        : undefined;

    const res = await httpPost(server, '/api/v1/worship/logs', { log_date: '2026-06-16' });

    assert.equal(res.status, 503);
    assert.equal(errorCode(res), 'DB_UNAVAILABLE');
    assert.deepEqual(db.releases, [true]);
  });

  it('is rate limited per user AFTER auth and answers 429 without opening a transaction', async () => {
    db.responder = (sql) =>
      sql.includes('rate_limits') ? { rows: [{ hits: 241, retry_after: 120 }] } : undefined;

    const res = await httpPost(server, '/api/v1/worship/logs', { log_date: '2026-06-16' });

    assert.equal(res.status, 429);
    assert.equal(errorCode(res), 'RATE_LIMITED');
    assert.equal(res.headers['retry-after'], '120');
    assert.equal(res.headers['ratelimit-limit'], '240');
    assert.equal(db.connects, 0);

    const limiter = db.calls.find((c) => c.sql.includes('rate_limits'))!;
    assert.match(String(limiter.params[0]), /^sync:write:/);
    assert.equal(limiter.params[1], 3600);
  });
});

describe('GET /worship/logs — authenticated (fake pool)', () => {
  let server: http.Server;
  let db: FakeDb;

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { before, after, beforeEach } = require('node:test') as typeof import('node:test');

  const rows = [1, 2, 3].map((n) => ({
    id: `aaaaaaaa-0000-4000-8000-00000000000${n}`,
    log_date: `2026-06-1${n}`,
    payload: {},
    server_seq: String(n),
    created_at: '2026-06-16T04:00:00.000Z',
    updated_at: '2026-06-16T04:00:00.000Z',
  }));

  before(async () => { server = await startServer(); });
  beforeEach(() => { db = new FakeDb(); fakeDb = db; });
  after(async () => { fakeDb = null; await stopServer(server); });

  it('rejects an unknown order with 400 INVALID_ORDER', async () => {
    for (const qs of ['order=sideways', 'order=', 'order=asc&order=desc', 'order=desc;DROP']) {
      const res = await httpGet(server, `/api/v1/worship/logs?${qs}`);
      assert.equal(res.status, 400, qs);
      assert.equal(errorCode(res), 'INVALID_ORDER');
    }
    assert.deepEqual(db.statements(), []);
  });

  it('rejects an impossible since with 400 INVALID_SINCE', async () => {
    for (const since of ['2026-02-30', '2026-13-01', '1999-12-31', 'yesterday', '']) {
      const res = await httpGet(server, `/api/v1/worship/logs?since=${since}`);
      assert.equal(res.status, 400, since);
      assert.equal(errorCode(res), 'INVALID_SINCE');
    }
  });

  it('rejects a bad after_seq with 400 INVALID_AFTER_SEQ', async () => {
    for (const v of ['-1', 'abc', '1.5', '1e3', '99999999999999999999']) {
      const res = await httpGet(server, `/api/v1/worship/logs?after_seq=${v}`);
      assert.equal(res.status, 400, v);
      assert.equal(errorCode(res), 'INVALID_AFTER_SEQ');
    }
  });

  it('lists ascending by default and hands out next_after_seq when there is more', async () => {
    db.responder = (sql) => (sql.includes('FROM worship_log') ? { rows } : undefined);

    const res = await httpGet(server, '/api/v1/worship/logs?limit=2&since=2026-06-01&after_seq=0');

    assert.equal(res.status, 200);
    assert.deepEqual(res.body['data'], rows.slice(0, 2));
    assert.deepEqual(res.body['meta'], { count: 2, has_more: true, next_after_seq: '2' });

    const query = db.calls.find((c) => c.sql.includes('FROM worship_log'))!;
    assert.match(query.sql, /to_char\(log_date, 'YYYY-MM-DD'\) AS log_date/);
    assert.match(query.sql, /WHERE user_id = \$1 AND log_date >= \$3::date AND server_seq > \$4 ORDER BY server_seq ASC LIMIT \$2$/);
    assert.deepEqual(query.params, [TEST_USER, 3, '2026-06-01', 0]);
    // Reads are not rate limited and need no transaction.
    assert.equal(db.has('rate_limits'), false);
    assert.equal(db.connects, 0);
  });

  it('order=desc returns the newest rows first and no forward cursor', async () => {
    const newestFirst = [...rows].reverse();
    db.responder = (sql) => (sql.includes('FROM worship_log') ? { rows: newestFirst } : undefined);

    const res = await httpGet(server, '/api/v1/worship/logs?limit=2&order=DESC');

    assert.equal(res.status, 200);
    assert.deepEqual(res.body['data'], newestFirst.slice(0, 2));
    assert.deepEqual(res.body['meta'], { count: 2, has_more: true, next_after_seq: null });
    const query = db.calls.find((c) => c.sql.includes('FROM worship_log'))!;
    assert.match(query.sql, /WHERE user_id = \$1 ORDER BY server_seq DESC LIMIT \$2$/);
  });

  it('clamps limit to 1..100 with a default of 50', async () => {
    const limitFor = async (qs: string): Promise<unknown> => {
      db.calls = [];
      await httpGet(server, `/api/v1/worship/logs${qs}`);
      return db.calls.find((c) => c.sql.includes('FROM worship_log'))!.params[1];
    };
    assert.equal(await limitFor(''), 51);
    assert.equal(await limitFor('?limit=9999'), 101);
    assert.equal(await limitFor('?limit=0'), 51);
    assert.equal(await limitFor('?limit=abc'), 51);
    assert.equal(await limitFor('?limit=7.9'), 8);
  });

  it('answers 503 DB_UNAVAILABLE when no database is configured', async () => {
    db.unconfigured = true;
    const res = await httpGet(server, '/api/v1/worship/logs');
    assert.equal(res.status, 503);
    assert.equal(errorCode(res), 'DB_UNAVAILABLE');
  });
});

describe('POST /sync/push — authenticated (fake pool)', () => {
  let server: http.Server;
  let db: FakeDb;

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { before, after, beforeEach } = require('node:test') as typeof import('node:test');

  before(async () => { server = await startServer(); });
  beforeEach(() => { db = new FakeDb(); fakeDb = db; });
  after(async () => { fakeDb = null; await stopServer(server); });

  it('keeps the envelope rules: INVALID_BODY, BATCH_TOO_LARGE, empty batch', async () => {
    for (const body of [{}, { changes: 'x' }, { changes: { 0: {} } }, []]) {
      const res = await httpPost(server, '/api/v1/sync/push', body);
      assert.equal(res.status, 400);
      assert.equal(errorCode(res), 'INVALID_BODY');
    }

    const tooMany = await httpPost(server, '/api/v1/sync/push', {
      changes: Array.from({ length: 51 }, () => ({ log_date: '2026-06-16' })),
    });
    assert.equal(tooMany.status, 400);
    assert.equal(errorCode(tooMany), 'BATCH_TOO_LARGE');

    const empty = await httpPost(server, '/api/v1/sync/push', { changes: [] });
    assert.equal(empty.status, 200);
    assert.deepEqual(empty.body, {
      results: [],
      meta: { accepted: 0, updated: 0, skipped_duplicate: 0, failed: 0 },
    });
    assert.equal(db.connects, 0);
  });

  it('isolates every item: bad input and a failing row are reported, the rest is committed', async () => {
    let seq = 10;
    db.responder = (sql, params) => {
      if (sql.startsWith('SELECT body FROM idempotency_keys') && params[0] === 'dup-key') {
        return { rows: [{ body: { status: 'accepted', server_seq: '4' } }] };
      }
      if (sql.startsWith('SELECT id FROM worship_log')) {
        return { rows: params[1] === '2026-06-12' ? [{ id: 'existing' }] : [] };
      }
      if (sql.startsWith('INSERT INTO worship_log')) {
        if (params[1] === '2026-06-13') return pgError('check violation', '23514');
        seq += 1;
        return { rows: [{ server_seq: String(seq) }] };
      }
      return undefined;
    };

    const res = await httpPost(server, '/api/v1/sync/push', {
      changes: [
        { log_date: '2026-06-11', payload: { a: 1 } },                 // accepted
        { log_date: '2026-02-30', payload: {} },                       // impossible date
        { log_date: '2026-06-12', payload: { a: 2 } },                 // updated
        5,                                                             // not an object
        { log_date: '2026-06-13' },                                    // DB error for this row
        { log_date: '2026-06-14', payload: [1, 2] },                   // payload not an object
        { log_date: '2026-06-14', payload: { b: 'x'.repeat(70_000) } }, // payload too large
        { log_date: '2026-06-14', idempotency_key: 'k'.repeat(129) },  // bad key
        { log_date: '2026-06-15', idempotency_key: 'dup-key' },        // replayed
        { log_date: '2026-06-16', idempotency_key: 'new-key' },        // accepted + cached
      ],
    });

    assert.equal(res.status, 200);
    assert.deepEqual(res.body['results'], [
      { log_date: '2026-06-11', status: 'accepted', server_seq: '11' },
      { log_date: '2026-02-30', status: 'failed', error: 'invalid log_date' },
      { log_date: '2026-06-12', status: 'updated', server_seq: '12' },
      { log_date: '', status: 'failed', error: 'change must be an object' },
      { log_date: '2026-06-13', status: 'failed', error: 'internal error' },
      { log_date: '2026-06-14', status: 'failed', error: 'payload must be object' },
      { log_date: '2026-06-14', status: 'failed', error: 'payload too large' },
      { log_date: '2026-06-14', status: 'failed', error: 'invalid idempotency_key' },
      { log_date: '2026-06-15', status: 'skipped_duplicate', server_seq: '4' },
      { log_date: '2026-06-16', status: 'accepted', server_seq: '13' },
    ]);
    assert.deepEqual(res.body['meta'], { accepted: 2, updated: 1, skipped_duplicate: 1, failed: 6 });

    const sql = db.statements();
    assert.equal(sql[0], 'BEGIN');
    assert.match(sql[1]!, /^SELECT pg_advisory_xact_lock/);
    assert.equal(sql.at(-1), 'COMMIT');
    // One savepoint per item that reached the database (5 of 10).
    assert.equal(sql.filter((s) => s === 'SAVEPOINT item_sp').length, 5);
    assert.equal(sql.filter((s) => s === 'ROLLBACK TO SAVEPOINT item_sp').length, 1);
    assert.equal(sql.filter((s) => s === 'RELEASE SAVEPOINT item_sp').length, 5);
    assert.equal(sql.includes('ROLLBACK'), false);

    const cached = db.calls.find((c) => c.sql.startsWith('INSERT INTO idempotency_keys'))!;
    assert.match(cached.sql, /ON CONFLICT \(user_id, key\)/);
    assert.deepEqual(cached.params, ['new-key', TEST_USER, 200, '{"status":"accepted","server_seq":"13"}']);

    assert.equal(db.connects, 1);
    assert.deepEqual(db.releases, [false]);
  });

  it('aborts the whole batch through the error pipeline when the connection is lost', async () => {
    db.responder = (sql) =>
      sql.startsWith('INSERT INTO worship_log')
        ? pgError('Connection terminated unexpectedly', 'ECONNRESET')
        : undefined;

    const res = await httpPost(server, '/api/v1/sync/push', {
      changes: [{ log_date: '2026-06-11' }, { log_date: '2026-06-12' }],
    });

    assert.equal(res.status, 503);
    assert.equal(errorCode(res), 'DB_UNAVAILABLE');
    assert.equal(db.statements().at(-1), 'ROLLBACK');
    assert.equal(db.has('COMMIT'), false);
    assert.deepEqual(db.releases, [false]);
  });

  it('shares the per-user write rate limit', async () => {
    db.responder = (sql) =>
      sql.includes('rate_limits') ? { rows: [{ hits: 999, retry_after: 30 }] } : undefined;

    const res = await httpPost(server, '/api/v1/sync/push', { changes: [{ log_date: '2026-06-11' }] });

    assert.equal(res.status, 429);
    assert.equal(errorCode(res), 'RATE_LIMITED');
    assert.match(String(db.calls[0]!.params[0]), /^sync:write:/);
    assert.equal(db.connects, 0);
  });

  it('answers 503 DB_UNAVAILABLE when no database is configured', async () => {
    db.unconfigured = true;
    const res = await httpPost(server, '/api/v1/sync/push', { changes: [{ log_date: '2026-06-11' }] });
    assert.equal(res.status, 503);
    assert.equal(errorCode(res), 'DB_UNAVAILABLE');
  });
});

describe('POST /sync/pull — authenticated (fake pool)', () => {
  let server: http.Server;
  let db: FakeDb;

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { before, after, beforeEach } = require('node:test') as typeof import('node:test');

  const rows = [5, 6, 7].map((n) => ({
    id: `aaaaaaaa-0000-4000-8000-00000000000${n}`,
    log_date: `2026-06-0${n}`,
    payload: { n },
    server_seq: String(n),
    created_at: '2026-06-16T04:00:00.000Z',
    updated_at: '2026-06-16T04:00:00.000Z',
  }));

  before(async () => { server = await startServer(); });
  beforeEach(() => { db = new FakeDb(); fakeDb = db; });
  after(async () => { fakeDb = null; await stopServer(server); });

  it('rejects a bad after_seq with 400 INVALID_AFTER_SEQ', async () => {
    for (const after_seq of [-1, 1.5, 'abc', '1e3', {}, true]) {
      const res = await httpPost(server, '/api/v1/sync/pull', { after_seq });
      assert.equal(res.status, 400, String(after_seq));
      assert.equal(errorCode(res), 'INVALID_AFTER_SEQ');
    }
    assert.deepEqual(db.statements(), []);
  });

  it('pages by server_seq and returns log_date as YYYY-MM-DD', async () => {
    db.responder = (sql) => (sql.includes('FROM worship_log') ? { rows } : undefined);

    const res = await httpPost(server, '/api/v1/sync/pull', { after_seq: 4, limit: 2 });

    assert.equal(res.status, 200);
    assert.deepEqual(res.body['data'], rows.slice(0, 2));
    assert.deepEqual(res.body['meta'], { count: 2, has_more: true, next_after_seq: 6 });

    const query = db.calls.find((c) => c.sql.includes('FROM worship_log'))!;
    assert.match(query.sql, /to_char\(log_date, 'YYYY-MM-DD'\) AS log_date/);
    assert.match(query.sql, /WHERE user_id = \$1 AND server_seq > \$2 ORDER BY server_seq ASC LIMIT \$3$/);
    assert.deepEqual(query.params, [TEST_USER, 4, 3]);
    assert.equal(db.has('rate_limits'), false);
  });

  it('defaults to a full sync and keeps the cursor when nothing is returned', async () => {
    const res = await httpPost(server, '/api/v1/sync/pull', {});
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { data: [], meta: { count: 0, has_more: false, next_after_seq: 0 } });
    assert.deepEqual(db.calls[0]!.params, [TEST_USER, 0, 101]);

    const later = await httpPost(server, '/api/v1/sync/pull', { after_seq: '42' });
    assert.deepEqual(later.body['meta'], { count: 0, has_more: false, next_after_seq: 42 });
  });

  it('clamps limit to an integer in 1..500', async () => {
    const limitFor = async (limit: unknown): Promise<unknown> => {
      db.calls = [];
      await httpPost(server, '/api/v1/sync/pull', { limit });
      return db.calls[0]!.params[2];
    };
    assert.equal(await limitFor(9999), 501);
    assert.equal(await limitFor(-5), 2);
    assert.equal(await limitFor(2.7), 3);
    assert.equal(await limitFor('abc'), 101);
    assert.equal(await limitFor(0), 101);
  });
});
