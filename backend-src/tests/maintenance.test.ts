/**
 * ZAD API — Maintenance cleanup tests (no database).
 *
 * config is read once when the config module is first loaded, so each suite
 * sets its environment, drops the compiled application modules from the
 * require cache and loads the app again.
 *
 *   - CRON_SECRET unset            -> 503 CRON_NOT_CONFIGURED (endpoint closed)
 *   - CRON_SECRET set, bad header  -> 401 UNAUTHORIZED
 *   - CRON_SECRET set, good header -> 503 DB_UNAVAILABLE (no database here)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';

const APP_ROOT = path.resolve(__dirname, '..') + path.sep;
const SECRET = 'test-cron-secret-3f9c1b7e5a2d4c6f';
const PATH = '/api/v1/maintenance/cleanup';

/** Loads a fresh copy of the app with the given environment overrides. */
function loadFreshApp(env: Record<string, string | undefined>): import('express').Application {
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  for (const id of Object.keys(require.cache)) {
    if (id.startsWith(APP_ROOT) && !id.includes(`${path.sep}node_modules${path.sep}`)) {
      delete require.cache[id];
    }
  }
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { createApp } = require('../app.js') as typeof import('../app.js');
  return createApp();
}

function listen(app: import('express').Application): Promise<http.Server> {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function call(
  server: http.Server,
  method: 'GET' | 'POST',
  authorization?: string
): Promise<{ status: number; body: Record<string, unknown>; headers: http.IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const addr = server.address() as { port: number };
    const req = http.request(
      {
        host: '127.0.0.1',
        port: addr.port,
        path: PATH,
        method,
        headers: { ...(authorization !== undefined ? { authorization } : {}) },
      },
      (res) => {
        let raw = '';
        res.on('data', (c: string) => { raw += c; });
        res.on('end', () => {
          let body: Record<string, unknown> = {};
          try { body = JSON.parse(raw) as Record<string, unknown>; } catch { /* keep empty */ }
          resolve({ status: res.statusCode ?? 0, body, headers: res.headers });
        });
      }
    );
    req.on('error', reject);
    req.end();
  });
}

function codeOf(body: Record<string, unknown>): unknown {
  return (body['error'] as Record<string, unknown> | undefined)?.['code'];
}

describe('maintenance cleanup — CRON_SECRET not configured', () => {
  let server: http.Server;

  before(async () => {
    server = await listen(loadFreshApp({ CRON_SECRET: undefined, DATABASE_URL: undefined, POSTGRES_URL: undefined }));
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('GET answers 503 CRON_NOT_CONFIGURED', async () => {
    const res = await call(server, 'GET');
    assert.equal(res.status, 503);
    assert.equal(codeOf(res.body), 'CRON_NOT_CONFIGURED');
  });

  it('POST answers 503 CRON_NOT_CONFIGURED whatever token is sent', async () => {
    for (const auth of [undefined, 'Bearer ', 'Bearer null', 'Bearer undefined', `Bearer ${SECRET}`]) {
      const res = await call(server, 'POST', auth);
      assert.equal(res.status, 503, String(auth));
      assert.equal(codeOf(res.body), 'CRON_NOT_CONFIGURED');
    }
  });
});

describe('maintenance cleanup — CRON_SECRET configured, no database', () => {
  let server: http.Server;

  before(async () => {
    server = await listen(loadFreshApp({ CRON_SECRET: SECRET, DATABASE_URL: undefined, POSTGRES_URL: undefined }));
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    delete process.env['CRON_SECRET'];
  });

  it('401 UNAUTHORIZED without an Authorization header', async () => {
    for (const method of ['GET', 'POST'] as const) {
      const res = await call(server, method);
      assert.equal(res.status, 401, method);
      assert.equal(codeOf(res.body), 'UNAUTHORIZED');
      assert.equal(res.headers['www-authenticate'], 'Bearer');
    }
  });

  it('401 UNAUTHORIZED for a wrong token or a wrong scheme', async () => {
    const wrong = [
      'Bearer wrong-token',
      `Bearer ${SECRET}x`,
      `Bearer ${SECRET.substring(0, SECRET.length - 1)}`,
      `Bearer ${SECRET.toUpperCase()}`,
      `Basic ${SECRET}`,
      SECRET,
      'Bearer',
      'Bearer ',
    ];
    for (const auth of wrong) {
      const res = await call(server, 'GET', auth);
      assert.equal(res.status, 401, auth);
      assert.equal(codeOf(res.body), 'UNAUTHORIZED');
    }
  });

  it('never reveals the secret in an error response', async () => {
    const res = await call(server, 'GET', 'Bearer nope');
    assert.ok(!JSON.stringify(res.body).includes(SECRET));
  });

  it('503 DB_UNAVAILABLE with the right token when no database is configured', async () => {
    for (const method of ['GET', 'POST'] as const) {
      const res = await call(server, method, `Bearer ${SECRET}`);
      assert.equal(res.status, 503, method);
      assert.equal(codeOf(res.body), 'DB_UNAVAILABLE');
    }
  });

  it('accepts the scheme case-insensitively', async () => {
    const res = await call(server, 'GET', `bearer ${SECRET}`);
    assert.equal(res.status, 503);
    assert.equal(codeOf(res.body), 'DB_UNAVAILABLE');
  });
});

// ── Cleanup run against a scripted pool ───────────────────────────────────────
describe('maintenance cleanup — statements and result reporting', () => {
  let server: http.Server;
  let executed: string[] = [];
  let failing: Record<string, Error> = {};
  let db: { getPool: () => unknown };
  let realGetPool: () => unknown;

  const TABLES = ['idempotency_keys', 'sessions', 'login_events', 'rate_limits', 'reports'];
  const COUNTS: Record<string, number> = { idempotency_keys: 4, sessions: 2, login_events: 0, rate_limits: 31, reports: 1 };

  const fakePool = {
    query: (sql: string): Promise<{ rows: unknown[]; rowCount: number }> => {
      const table = /DELETE FROM (\w+)/.exec(sql)?.[1] ?? 'unknown';
      executed.push(sql.replace(/\s+/g, ' ').trim());
      const failure = failing[table];
      if (failure !== undefined) return Promise.reject(failure);
      return Promise.resolve({ rows: [], rowCount: COUNTS[table] ?? 0 });
    },
  };

  before(async () => {
    const app = loadFreshApp({ CRON_SECRET: SECRET, DATABASE_URL: undefined, POSTGRES_URL: undefined });
    // Same module instance the freshly loaded router imported.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    db = require('../db/index.js') as { getPool: () => unknown };
    realGetPool = db.getPool;
    db.getPool = () => fakePool;
    server = await listen(app);
  });

  after(async () => {
    db.getPool = realGetPool;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    delete process.env['CRON_SECRET'];
  });

  function reset(): void {
    executed = [];
    failing = {};
  }

  it('200 ok: one DELETE per table, row counts reported', async () => {
    reset();
    const res = await call(server, 'GET', `Bearer ${SECRET}`);
    assert.equal(res.status, 200);
    assert.equal(res.body['status'], 'ok');
    assert.deepEqual(res.body['deleted'], COUNTS);
    assert.equal(res.body['errors'], undefined);
    assert.ok(Number.isFinite(Date.parse(String(res.body['ts']))));
    assert.equal(res.headers['cache-control'], 'no-store');

    assert.deepEqual(executed.map((sql) => /DELETE FROM (\w+)/.exec(sql)?.[1]), TABLES);
    assert.equal(executed[0], 'DELETE FROM idempotency_keys WHERE expires_at < now()');
    assert.equal(
      executed[1],
      "DELETE FROM sessions WHERE expires_at < now() - interval '7 days' OR revoked_at < now() - interval '7 days'"
    );
    assert.equal(executed[2], "DELETE FROM login_events WHERE created_at < now() - interval '90 days'");
    assert.equal(executed[3], 'DELETE FROM rate_limits WHERE expires_at < now()');
    assert.equal(executed[4], "DELETE FROM reports WHERE status = 'spam' AND created_at < now() - interval '30 days'");
  });

  it('nothing is executed without the right token', async () => {
    reset();
    const res = await call(server, 'POST', 'Bearer wrong');
    assert.equal(res.status, 401);
    assert.equal(executed.length, 0);
  });

  it('200 partial: one failing table does not stop the others', async () => {
    reset();
    failing = { sessions: Object.assign(new Error('relation "sessions" does not exist'), { code: '42P01' }) };
    const res = await call(server, 'POST', `Bearer ${SECRET}`);
    assert.equal(res.status, 200);
    assert.equal(res.body['status'], 'partial');
    assert.deepEqual(res.body['deleted'], { ...COUNTS, sessions: null });
    assert.deepEqual(res.body['errors'], { sessions: 'DB_SCHEMA_OUTDATED' });
    assert.equal(executed.length, 5);
    assert.ok(!JSON.stringify(res.body).includes('does not exist'), 'database messages stay in the log');
  });

  it('a lost connection skips the remaining tables instead of waiting on each', async () => {
    reset();
    failing = { login_events: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) };
    const res = await call(server, 'GET', `Bearer ${SECRET}`);
    assert.equal(res.status, 200);
    assert.equal(res.body['status'], 'partial');
    assert.deepEqual(res.body['deleted'], {
      idempotency_keys: 4, sessions: 2, login_events: null, rate_limits: null, reports: null,
    });
    assert.deepEqual(res.body['errors'], {
      login_events: 'DB_UNAVAILABLE', rate_limits: 'DB_UNAVAILABLE', reports: 'DB_UNAVAILABLE',
    });
    assert.equal(executed.length, 3);
  });

  it('503 DB_UNAVAILABLE when the database is unreachable from the first statement', async () => {
    reset();
    failing = { idempotency_keys: Object.assign(new Error('connect ETIMEDOUT'), { code: 'ETIMEDOUT' }) };
    const res = await call(server, 'GET', `Bearer ${SECRET}`);
    assert.equal(res.status, 503);
    assert.equal(codeOf(res.body), 'DB_UNAVAILABLE');
    assert.equal(executed.length, 1);
  });

  it('a run in which every statement fails is not reported as a success', async () => {
    reset();
    for (const table of TABLES) failing[table] = Object.assign(new Error('permission denied'), { code: '42501' });
    const res = await call(server, 'GET', `Bearer ${SECRET}`);
    assert.equal(res.status, 500);
    assert.equal(codeOf(res.body), 'INTERNAL_ERROR');
    assert.equal(executed.length, 5);
  });
});
