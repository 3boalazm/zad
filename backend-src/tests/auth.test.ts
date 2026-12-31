/**
 * ZAD API — Auth unit tests
 * Sprint Z5: password hashing, session token, /me without session.
 * Uses node:test + node:assert — no external test deps.
 *
 * These tests run WITHOUT a real DB (offline).
 * DB-dependent flows (login/logout against real DB) are verified in smoke tests.
 */
import { describe, it, before as beforeAll, after as afterAll } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomUUID } from 'node:crypto';

// ── Password hashing ─────────────────────────────────────────────────────────
describe('Password hashing — argon2id', () => {
  it('hashPassword returns argon2id format string', async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { hashPassword } = require('../auth/password.js') as typeof import('../auth/password.js');
    const hash = await hashPassword('correct-horse-battery-staple');
    assert.ok(hash.startsWith('$argon2id$'), `expected argon2id prefix, got: ${hash.substring(0, 20)}`);
  });

  it('verifyPassword returns true for correct password', async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { hashPassword, verifyPassword } = require('../auth/password.js') as typeof import('../auth/password.js');
    const raw = 'correct-horse-battery-staple';
    const hash = await hashPassword(raw);
    const ok = await verifyPassword(hash, raw);
    assert.equal(ok, true);
  });

  it('verifyPassword returns false for wrong password', async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { hashPassword, verifyPassword } = require('../auth/password.js') as typeof import('../auth/password.js');
    const hash = await hashPassword('correct-horse-battery-staple');
    const ok = await verifyPassword(hash, 'wrong-password');
    assert.equal(ok, false);
  });

  it('verifyPassword returns false for malformed hash (no throw)', async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { verifyPassword } = require('../auth/password.js') as typeof import('../auth/password.js');
    const ok = await verifyPassword('not-a-valid-hash', 'any-password');
    assert.equal(ok, false);
  });
});

// ── Session token utilities ───────────────────────────────────────────────────
describe('Session token utilities', () => {
  it('createSessionToken returns 64-char hex string', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { createSessionToken } = require('../auth/session.js') as typeof import('../auth/session.js');
    const token = createSessionToken();
    assert.equal(token.length, 64);
    assert.match(token, /^[0-9a-f]{64}$/);
  });

  it('hashSessionToken is deterministic', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { createSessionToken, hashSessionToken } = require('../auth/session.js') as typeof import('../auth/session.js');
    const token = createSessionToken();
    const h1 = hashSessionToken(token);
    const h2 = hashSessionToken(token);
    assert.equal(h1, h2);
    assert.equal(h1.length, 64); // SHA-256 hex = 64 chars
  });

  it('different tokens produce different hashes', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { createSessionToken, hashSessionToken } = require('../auth/session.js') as typeof import('../auth/session.js');
    const h1 = hashSessionToken(createSessionToken());
    const h2 = hashSessionToken(createSessionToken());
    assert.notEqual(h1, h2);
  });

  it('hashSessionToken output differs from input (not identity)', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { createSessionToken, hashSessionToken } = require('../auth/session.js') as typeof import('../auth/session.js');
    const token = createSessionToken();
    const hash = hashSessionToken(token);
    assert.notEqual(hash, token);
  });
});

// ── /auth/me without session (offline — no DB needed) ────────────────────────
describe('GET /auth/me — no session cookie', () => {
  let server: http.Server;

  async function getJson(path: string, cookies = ''): Promise<{ status: number; body: Record<string, unknown> }> {
    return new Promise((resolve, reject) => {
      const addr = server.address() as { port: number };
      const req = http.get(
        { host: '127.0.0.1', port: addr.port, path, headers: { cookie: cookies } },
        (res) => {
          let data = '';
          res.on('data', (c: string) => { data += c; });
          res.on('end', () => resolve({ status: res.statusCode ?? 0, body: JSON.parse(data) as Record<string, unknown> }));
        }
      );
      req.on('error', reject);
    });
  }

  // Use a node test lifecycle hook to start/stop server
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { before, after } = require('node:test') as typeof import('node:test');

  before(async () => {
    delete process.env['DATABASE_URL'];
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { createApp } = require('../app.js') as typeof import('../app.js');
    const app = createApp();
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', resolve);
    });
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('returns 401 with NO_SESSION when no cookie present', async () => {
    const { status, body } = await getJson('/api/v1/auth/me');
    assert.equal(status, 401);
    const err = body['error'] as Record<string, unknown>;
    assert.equal(err['code'], 'NO_SESSION');
  });

  it('login with missing fields returns 400', async () => {
    return new Promise((resolve, reject) => {
      const addr = server.address() as { port: number };
      const payload = JSON.stringify({ email: 'test@example.com' }); // missing password
      const req = http.request(
        { host: '127.0.0.1', port: addr.port, path: '/api/v1/auth/login',
          method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } },
        (res) => {
          let data = '';
          res.on('data', (c: string) => { data += c; });
          res.on('end', () => {
            try {
              assert.equal(res.statusCode, 400);
              const body = JSON.parse(data) as Record<string, unknown>;
              const err = body['error'] as Record<string, unknown>;
              assert.equal(err['code'], 'INVALID_INPUT');
              resolve();
            } catch (e) { reject(e); }
          });
        }
      );
      req.on('error', reject);
      req.write(payload);
      req.end();
    });
  });

  it('login with DB unavailable returns 503', async () => {
    return new Promise((resolve, reject) => {
      const addr = server.address() as { port: number };
      const payload = JSON.stringify({ email: 'test@example.com', password: 'pass' });
      const req = http.request(
        { host: '127.0.0.1', port: addr.port, path: '/api/v1/auth/login',
          method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } },
        (res) => {
          let data = '';
          res.on('data', (c: string) => { data += c; });
          res.on('end', () => {
            try {
              // No DB configured → 503
              assert.equal(res.statusCode, 503);
              resolve();
            } catch (e) { reject(e); }
          });
        }
      );
      req.on('error', reject);
      req.write(payload);
      req.end();
    });
  });

  it('register with missing fields returns 422', async () => {
    return new Promise((resolve, reject) => {
      const addr = server.address() as { port: number };
      const payload = JSON.stringify({ email: 'test@example.com' }); // missing password
      const req = http.request(
        { host: '127.0.0.1', port: addr.port, path: '/api/v1/auth/register',
          method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } },
        (res) => {
          let data = '';
          res.on('data', (c: string) => { data += c; });
          res.on('end', () => {
            try {
              assert.equal(res.statusCode, 422);
              const body = JSON.parse(data) as Record<string, unknown>;
              const err = body['error'] as Record<string, unknown>;
              assert.equal(err['code'], 'VALIDATION_ERROR');
              resolve();
            } catch (e) { reject(e); }
          });
        }
      );
      req.on('error', reject);
      req.write(payload);
      req.end();
    });
  });

  it('register with DB unavailable returns 503', async () => {
    return new Promise((resolve, reject) => {
      const addr = server.address() as { port: number };
      const payload = JSON.stringify({ email: 'test@example.com', password: 'password123' });
      const req = http.request(
        { host: '127.0.0.1', port: addr.port, path: '/api/v1/auth/register',
          method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } },
        (res) => {
          let data = '';
          res.on('data', (c: string) => { data += c; });
          res.on('end', () => {
            try {
              assert.equal(res.statusCode, 503);
              resolve();
            } catch (e) { reject(e); }
          });
        }
      );
      req.on('error', reject);
      req.write(payload);
      req.end();
    });
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// Sprint Z17 — password backends, session helpers, validation paths and the
// full auth flows against an in-memory pg double (still no real database).
// ═════════════════════════════════════════════════════════════════════════════

interface HttpResult {
  status: number;
  body: Record<string, unknown>;
  headers: http.IncomingHttpHeaders;
  setCookie: string[];
}

interface SendOptions {
  body?: unknown;
  cookie?: string;
}

function send(server: http.Server, method: string, path: string, options: SendOptions = {}): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const addr = server.address() as { port: number };
    const payload = options.body === undefined ? null : JSON.stringify(options.body);
    const headers: Record<string, string | number> = {};
    if (payload !== null) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(payload);
    }
    if (options.cookie) headers['Cookie'] = options.cookie;

    const req = http.request(
      { host: '127.0.0.1', port: addr.port, path, method, headers },
      (res) => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (c: string) => { data += c; });
        res.on('end', () => {
          try {
            resolve({
              status: res.statusCode ?? 0,
              body: (data ? JSON.parse(data) : {}) as Record<string, unknown>,
              headers: res.headers,
              setCookie: res.headers['set-cookie'] ?? [],
            });
          } catch (e) { reject(e); }
        });
      }
    );
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

function errorCode(result: HttpResult): unknown {
  return (result.body['error'] as Record<string, unknown> | undefined)?.['code'];
}

/** "zad_sid=<token>" taken from a Set-Cookie header, ready for a Cookie header. */
function sessionCookieFrom(result: HttpResult): string {
  const header = result.setCookie.find((c) => /^zad_sid=[0-9a-f]{64};/.test(c));
  assert.ok(header, 'expected a zad_sid session cookie to be set');
  return header.split(';')[0] as string;
}

function assertCookieCleared(result: HttpResult): void {
  const header = result.setCookie.find((c) => c.startsWith('zad_sid=;'));
  assert.ok(header, 'expected the zad_sid cookie to be cleared');
  assert.match(header, /Path=\//);
  assert.match(header, /HttpOnly/i);
  assert.match(header, /SameSite=Lax/i);
  assert.match(header, /Expires=Thu, 01 Jan 1970/);
}

function loadPasswordModule(): typeof import('../auth/password.js') {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require('../auth/password.js') as typeof import('../auth/password.js');
}

function loadSessionModule(): typeof import('../auth/session.js') {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require('../auth/session.js') as typeof import('../auth/session.js');
}

async function startApp(): Promise<http.Server> {
  delete process.env['DATABASE_URL'];
  delete process.env['POSTGRES_URL'];
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { createApp } = require('../app.js') as typeof import('../app.js');
  const app = createApp();
  return new Promise<http.Server>((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function stopApp(server: http.Server): Promise<void> {
  return new Promise<void>((resolve) => server.close(() => resolve()));
}

// ── Password backends: native addon <-> node:crypto cross-compatibility ──────
describe('Password hashing — native / built-in backends', () => {
  const pw = loadPasswordModule();
  const backends = pw.availablePasswordBackends();
  const both = backends.includes('native') && backends.includes('builtin');
  const skipUnlessBoth = both ? false : `needs both backends, have: ${backends.join(',') || 'none'}`;
  const skipUnlessBuiltin = backends.includes('builtin') ? false : 'node:crypto argon2 not available';

  const PHC_RE = /^\$argon2id\$v=19\$m=65536,t=3,p=4\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$/;
  const PASSWORD = 'correct horse — كلمة السر ١٢٣ 🔐';

  it('reports a usable backend', () => {
    const backend = pw.passwordBackend();
    assert.ok(backend === 'native' || backend === 'builtin', `no argon2 backend: ${backend}`);
    assert.equal(backend, backends[0]);
  });

  it('both backends emit the same PHC format', { skip: skipUnlessBoth }, async () => {
    const native = await pw.hashPasswordWith('native', PASSWORD);
    const builtin = await pw.hashPasswordWith('builtin', PASSWORD);
    assert.match(native, PHC_RE);
    assert.match(builtin, PHC_RE);
    assert.notEqual(native, builtin, 'salts must be random');
  });

  it('native hash verifies with the built-in backend', { skip: skipUnlessBoth }, async () => {
    const hash = await pw.hashPasswordWith('native', PASSWORD);
    assert.equal(await pw.verifyPasswordWith('builtin', hash, PASSWORD), true);
    assert.equal(await pw.verifyPasswordWith('builtin', hash, PASSWORD + 'x'), false);
    assert.equal(await pw.verifyPasswordWith('builtin', hash, 'wrong-password'), false);
  });

  it('built-in hash verifies with the native backend', { skip: skipUnlessBoth }, async () => {
    const hash = await pw.hashPasswordWith('builtin', PASSWORD);
    assert.equal(await pw.verifyPasswordWith('native', hash, PASSWORD), true);
    assert.equal(await pw.verifyPasswordWith('native', hash, PASSWORD + 'x'), false);
    assert.equal(await pw.verifyPasswordWith('native', hash, 'wrong-password'), false);
  });

  it('verifyPassword accepts hashes from either backend', { skip: skipUnlessBoth }, async () => {
    const native = await pw.hashPasswordWith('native', PASSWORD);
    const builtin = await pw.hashPasswordWith('builtin', PASSWORD);
    assert.equal(await pw.verifyPassword(native, PASSWORD), true);
    assert.equal(await pw.verifyPassword(builtin, PASSWORD), true);
    assert.equal(await pw.verifyPassword(native, 'wrong-password'), false);
    assert.equal(await pw.verifyPassword(builtin, 'wrong-password'), false);
  });

  it('built-in backend reads m/t/p from the stored hash', { skip: skipUnlessBoth }, async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const argon2 = require('argon2') as typeof import('argon2');
    const hash = await argon2.hash(PASSWORD, {
      type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1,
    });
    assert.match(hash, /^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    assert.equal(await pw.verifyPasswordWith('builtin', hash, PASSWORD), true);
    assert.equal(await pw.verifyPasswordWith('builtin', hash, 'wrong-password'), false);
  });

  it('built-in backend round-trips on its own', { skip: skipUnlessBuiltin }, async () => {
    const hash = await pw.hashPasswordWith('builtin', PASSWORD);
    assert.match(hash, PHC_RE);
    assert.equal(await pw.verifyPasswordWith('builtin', hash, PASSWORD), true);
    assert.equal(await pw.verifyPasswordWith('builtin', hash, 'wrong-password'), false);
  });

  it('built-in backend rejects malformed or tampered hashes without throwing', { skip: skipUnlessBuiltin }, async () => {
    const hash = await pw.hashPasswordWith('builtin', PASSWORD);
    const parts = hash.split('$');
    const tampered = [
      '',
      'not-a-valid-hash',
      hash.replace('v=19', 'v=16'),
      hash.replace('m=65536', 'm=65537'),
      hash.replace('t=3', 't=2'),
      hash.replace('m=65536', 'm=99999999999'),
      hash.replace('m=65536,t=3,p=4', 'm=65536,t=3'),
      hash.replace('m=65536,t=3,p=4', 'm=65536,t=3,p=4,data=AAAA'),
      hash.replace('$argon2id$', '$argon2i$'),
      [...parts.slice(0, 5), ''].join('$'),
      [...parts.slice(0, 4), '!!!!', parts[5]].join('$'),
      hash + '$extra',
    ];
    for (const candidate of tampered) {
      assert.equal(await pw.verifyPasswordWith('builtin', candidate, PASSWORD), false, candidate.substring(0, 40));
    }
  });

  it('burnPasswordWork never throws', async () => {
    await assert.doesNotReject(pw.burnPasswordWork('whatever'));
  });
});

// ── Session helpers against a query double ───────────────────────────────────
describe('Session helpers — Queryable', () => {
  const session = loadSessionModule();

  function recorder(rowCount = 0, rows: Array<Record<string, unknown>> = []) {
    const calls: Array<{ text: string; values: unknown[] }> = [];
    const db = {
      async query(text: string, values: unknown[] = []) {
        calls.push({ text: text.replace(/\s+/g, ' ').trim(), values });
        return { rows, rowCount, command: '', oid: 0, fields: [] };
      },
    } as unknown as import('../auth/session.js').Queryable;
    return { db, calls };
  }

  it('createSession stores only the token hash and a 30-day expiry', async () => {
    const { db, calls } = recorder(1);
    const started = Date.now();
    const raw = await session.createSession(db, 'user-1', { ip: '203.0.113.7', userAgent: 'test-agent' });

    assert.match(raw, /^[0-9a-f]{64}$/);
    assert.equal(calls.length, 1);
    const call = calls[0]!;
    assert.match(call.text, /^INSERT INTO sessions/);
    assert.equal(call.values[0], 'user-1');
    assert.equal(call.values[1], session.hashSessionToken(raw));
    assert.ok(!call.values.includes(raw), 'raw token must never reach the database');
    assert.equal(call.values[2], '203.0.113.7');
    assert.equal(call.values[3], 'test-agent');
    const expires = (call.values[4] as Date).getTime();
    const thirtyDays = 30 * 24 * 60 * 60 * 1000;
    assert.ok(expires >= started + thirtyDays && expires <= Date.now() + thirtyDays);
  });

  it('getSession rejects malformed tokens without querying', async () => {
    const { db, calls } = recorder();
    assert.equal(await session.getSession(db, ''), null);
    assert.equal(await session.getSession(db, 'abc'), null);
    assert.equal(await session.getSession(db, 'Z'.repeat(64)), null);
    assert.equal(await session.getSession(db, { evil: true } as unknown as string), null);
    assert.equal(calls.length, 0);
  });

  it('getSession looks a well-formed token up by its hash', async () => {
    const row = { id: 's1', user_id: 'u1', expires_at: new Date(Date.now() + 1000) };
    const { db, calls } = recorder(1, [row]);
    const raw = session.createSessionToken();
    assert.deepEqual(await session.getSession(db, raw), row);
    assert.deepEqual(calls[0]!.values, [session.hashSessionToken(raw)]);
  });

  it('revokeAllSessions returns the revoked count and honours exceptSessionId', async () => {
    const all = recorder(3);
    assert.equal(await session.revokeAllSessions(all.db, 'u1'), 3);
    assert.deepEqual(all.calls[0]!.values, ['u1']);
    assert.ok(!all.calls[0]!.text.includes('id <> $2'));

    const others = recorder(2);
    assert.equal(await session.revokeAllSessions(others.db, 'u1', 'keep-me'), 2);
    assert.deepEqual(others.calls[0]!.values, ['u1', 'keep-me']);
    assert.ok(others.calls[0]!.text.includes('id <> $2'));
  });
});

// ── Validation paths that never reach the database ───────────────────────────
describe('Auth validation — no database', () => {
  let server: http.Server;
  const validCookie = `zad_sid=${'a'.repeat(64)}`;

  beforeAll(async () => { server = await startApp(); });
  afterAll(async () => { await stopApp(server); });

  const invalidRegistrations: Array<[string, unknown]> = [
    ['empty body', {}],
    ['non-string password', { email: 'user@example.com', password: 12345678 }],
    ['non-string email', { email: { a: 1 }, password: 'password123' }],
    ['email without @', { email: 'user.example.com', password: 'password123' }],
    ['email without dot', { email: 'user@example', password: 'password123' }],
    ['email too short', { email: 'a@.b', password: 'password123' }],
    ['email with whitespace', { email: 'us er@example.com', password: 'password123' }],
    ['email longer than 254', { email: `${'a'.repeat(250)}@example.com`, password: 'password123' }],
    ['password shorter than 8', { email: 'user@example.com', password: 'short' }],
    ['password longer than 256', { email: 'user@example.com', password: 'p'.repeat(257) }],
  ];

  for (const [name, body] of invalidRegistrations) {
    it(`register rejects ${name} with 422 and a detail string`, async () => {
      const res = await send(server, 'POST', '/api/v1/auth/register', { body });
      assert.equal(res.status, 422);
      assert.equal(errorCode(res), 'VALIDATION_ERROR');
      const err = res.body['error'] as Record<string, unknown>;
      assert.equal(typeof res.body['detail'], 'string');
      assert.equal(res.body['detail'], err['message']);
      assert.equal(typeof err['reqId'], 'string');
      assert.equal(res.setCookie.length, 0);
    });
  }

  it('register accepts boundary lengths (then 503 without a database)', async () => {
    const res = await send(server, 'POST', '/api/v1/auth/register', {
      body: { email: `  ${'A'.repeat(242)}@Example.com  `, password: 'p'.repeat(256) },
    });
    assert.equal(res.status, 503);
    assert.equal(errorCode(res), 'DB_UNAVAILABLE');
  });

  const invalidLogins: Array<[string, unknown]> = [
    ['empty body', {}],
    ['missing email', { password: 'password123' }],
    ['empty password', { email: 'user@example.com', password: '' }],
    ['whitespace-only email', { email: '   ', password: 'password123' }],
    ['non-string password', { email: 'user@example.com', password: 123 }],
    ['array body', [1, 2, 3]],
  ];

  for (const [name, body] of invalidLogins) {
    it(`login rejects ${name} with 400 INVALID_INPUT`, async () => {
      const res = await send(server, 'POST', '/api/v1/auth/login', { body });
      assert.equal(res.status, 400);
      assert.equal(errorCode(res), 'INVALID_INPUT');
    });
  }

  it('login with malformed JSON returns 400 BAD_JSON', async () => {
    const res = await new Promise<{ status: number; body: Record<string, unknown> }>((resolve, reject) => {
      const addr = server.address() as { port: number };
      const payload = '{"email":';
      const req = http.request(
        { host: '127.0.0.1', port: addr.port, path: '/api/v1/auth/login', method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } },
        (r) => {
          let data = '';
          r.on('data', (c: string) => { data += c; });
          r.on('end', () => {
            try { resolve({ status: r.statusCode ?? 0, body: JSON.parse(data) as Record<string, unknown> }); }
            catch (e) { reject(e); }
          });
        }
      );
      req.on('error', reject);
      req.write(payload);
      req.end();
    });
    assert.equal(res.status, 400);
    assert.equal((res.body['error'] as Record<string, unknown>)['code'], 'BAD_JSON');
  });

  it('login with valid input returns 503 DB_UNAVAILABLE', async () => {
    const res = await send(server, 'POST', '/api/v1/auth/login', {
      body: { email: 'user@example.com', password: 'password123' },
    });
    assert.equal(res.status, 503);
    assert.equal(errorCode(res), 'DB_UNAVAILABLE');
  });

  const protectedRoutes: Array<[string, string, unknown]> = [
    ['POST', '/api/v1/auth/logout-all', undefined],
    ['POST', '/api/v1/auth/change-password', { currentPassword: 'password123', newPassword: 'password456' }],
    ['DELETE', '/api/v1/auth/account', { password: 'password123' }],
  ];

  for (const [method, path, body] of protectedRoutes) {
    it(`${method} ${path} without a cookie returns 401 NO_SESSION`, async () => {
      const res = await send(server, method, path, { body });
      assert.equal(res.status, 401);
      assert.equal(errorCode(res), 'NO_SESSION');
    });

    it(`${method} ${path} with a cookie but no database returns 503`, async () => {
      const res = await send(server, method, path, { body, cookie: validCookie });
      assert.equal(res.status, 503);
      assert.equal(errorCode(res), 'DB_UNAVAILABLE');
    });
  }

  it('me with a cookie but no database returns 503', async () => {
    const res = await send(server, 'GET', '/api/v1/auth/me', { cookie: validCookie });
    assert.equal(res.status, 503);
    assert.equal(errorCode(res), 'DB_UNAVAILABLE');
  });

  it('logout without the session cookie answers 200 and sets no cookie at all', async () => {
    // What a cross-site form POST looks like: SameSite=Lax keeps the cookie at
    // home, so the answer must not carry a Set-Cookie that would delete it.
    const anonymous = await send(server, 'POST', '/api/v1/auth/logout');
    assert.equal(anonymous.status, 200);
    assert.deepEqual(anonymous.body, { status: 'ok' });
    assert.deepEqual(anonymous.setCookie, []);
    assert.equal(anonymous.headers['set-cookie'], undefined);

    // Other cookies do not count as presenting the session cookie
    const unrelated = await send(server, 'POST', '/api/v1/auth/logout', { cookie: 'theme=dark; zad_sid_old=1' });
    assert.equal(unrelated.status, 200);
    assert.deepEqual(unrelated.body, { status: 'ok' });
    assert.deepEqual(unrelated.setCookie, []);
  });

  it('logout with the session cookie answers 200 and clears it with matching attributes', async () => {
    const withCookie = await send(server, 'POST', '/api/v1/auth/logout', { cookie: validCookie });
    assert.equal(withCookie.status, 200);
    assert.deepEqual(withCookie.body, { status: 'ok' });
    assertCookieCleared(withCookie);
    assert.equal(withCookie.setCookie.length, 1);

    // Presented in any form: garbage, an empty value, next to other cookies
    for (const cookie of ['zad_sid=garbage', 'zad_sid=', `theme=dark; ${validCookie}`]) {
      const res = await send(server, 'POST', '/api/v1/auth/logout', { cookie });
      assert.equal(res.status, 200, cookie);
      assert.deepEqual(res.body, { status: 'ok' }, cookie);
      assertCookieCleared(res);
    }
  });

  it('auth responses are never cacheable', async () => {
    const res = await send(server, 'GET', '/api/v1/auth/me');
    assert.equal(res.headers['cache-control'], 'no-store');
  });
});

// ── Full flows against an in-memory pg double ────────────────────────────────

interface FakeResult {
  rows: Array<Record<string, unknown>>;
  rowCount: number;
}

interface FakeState {
  users: Array<{ id: string; is_anonymous: boolean; display_name: string | null }>;
  auth: Array<{ user_id: string; email: string; password_hash: string; email_verified: boolean }>;
  sessions: Array<{ id: string; user_id: string; token_hash: string; expires_at: Date; revoked: boolean }>;
  loginEvents: Array<{ user_id: string | null; email_attempted: string; success: boolean; failure_reason: string | null }>;
}

type Interceptor = (sql: string, values: unknown[]) => FakeResult | Error | null;

/**
 * Minimal stand-in for pg.Pool that understands exactly the statements the
 * auth module issues. An unknown statement throws, so SQL drift is caught.
 * BEGIN snapshots the tables and ROLLBACK restores them.
 */
class FakeDb {
  state: FakeState = { users: [], auth: [], sessions: [], loginEvents: [] };
  rate = new Map<string, number>();
  log: string[] = [];
  connects = 0;
  releases = 0;
  intercept: Interceptor | null = null;
  private saved: FakeState | null = null;

  query = async (text: string, values: unknown[] = []): Promise<FakeResult> => this.run(text, values);

  connect = async (): Promise<{ query: FakeDb['query']; release: () => void }> => {
    this.connects += 1;
    return { query: this.query, release: () => { this.releases += 1; } };
  };

  private run(text: string, values: unknown[]): FakeResult {
    const sql = text.replace(/\s+/g, ' ').trim();
    this.log.push(sql);
    const done = (rows: Array<Record<string, unknown>> = [], rowCount = rows.length): FakeResult => ({ rows, rowCount });

    if (this.intercept) {
      const forced = this.intercept(sql, values);
      if (forced instanceof Error) throw forced;
      if (forced !== null) return forced;
    }

    if (sql === 'BEGIN') { this.saved = structuredClone(this.state); return done(); }
    if (sql === 'COMMIT') { this.saved = null; return done(); }
    if (sql === 'ROLLBACK') { if (this.saved) this.state = this.saved; this.saved = null; return done(); }

    const s = this.state;

    if (sql.includes('INSERT INTO rate_limits')) {
      const bucket = String(values[0]);
      const hits = (this.rate.get(bucket) ?? 0) + 1;
      this.rate.set(bucket, hits);
      return done([{ hits, retry_after: 60 }]);
    }
    if (sql.startsWith('SELECT EXISTS(SELECT 1 FROM users_auth WHERE LOWER(email) = $1)')) {
      return done([{ taken: s.auth.some((a) => a.email.toLowerCase() === values[0]) }]);
    }
    if (sql.startsWith('INSERT INTO users (id, is_anonymous)')) {
      s.users.push({ id: String(values[0]), is_anonymous: false, display_name: null });
      return done([], 1);
    }
    if (sql.startsWith('INSERT INTO users_auth (user_id, email, password_hash)')) {
      if (s.auth.some((a) => a.email.toLowerCase() === String(values[1]).toLowerCase())) {
        throw Object.assign(new Error('duplicate key value violates unique constraint "idx_users_auth_email_lower"'), { code: '23505' });
      }
      s.auth.push({ user_id: String(values[0]), email: String(values[1]), password_hash: String(values[2]), email_verified: false });
      return done([], 1);
    }
    if (sql.startsWith('INSERT INTO sessions (user_id, token_hash, ip_address, user_agent, expires_at)')) {
      s.sessions.push({ id: randomUUID(), user_id: String(values[0]), token_hash: String(values[1]), expires_at: values[4] as Date, revoked: false });
      return done([], 1);
    }
    if (sql.startsWith('SELECT id, user_id, expires_at FROM sessions WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > NOW()')) {
      const row = s.sessions.find((x) => x.token_hash === values[0] && !x.revoked && x.expires_at.getTime() > Date.now());
      return done(row ? [{ id: row.id, user_id: row.user_id, expires_at: row.expires_at }] : []);
    }
    if (sql.startsWith('UPDATE sessions SET revoked_at = NOW() WHERE token_hash = $1')) {
      const hit = s.sessions.filter((x) => x.token_hash === values[0] && !x.revoked);
      hit.forEach((x) => { x.revoked = true; });
      return done([], hit.length);
    }
    if (sql.startsWith('UPDATE sessions SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL')) {
      const keep = sql.includes('id <> $2') ? values[1] : null;
      const hit = s.sessions.filter((x) => x.user_id === values[0] && !x.revoked && x.id !== keep);
      hit.forEach((x) => { x.revoked = true; });
      return done([], hit.length);
    }
    if (sql.startsWith('SELECT ua.user_id, ua.email, ua.password_hash FROM users_auth ua JOIN users u ON u.id = ua.user_id')) {
      assert.ok(sql.includes('u.deleted_at IS NULL'), 'credential lookups must skip deleted users');
      const row = sql.includes('WHERE LOWER(ua.email) = $1')
        ? s.auth.find((a) => a.email.toLowerCase() === values[0])
        : s.auth.find((a) => a.user_id === values[0]);
      return done(row ? [{ user_id: row.user_id, email: row.email, password_hash: row.password_hash }] : []);
    }
    if (sql.startsWith('INSERT INTO login_events')) {
      s.loginEvents.push({
        user_id: (values[0] as string | null) ?? null,
        email_attempted: String(values[1]),
        success: values[2] === true,
        failure_reason: (values[5] as string | null) ?? null,
      });
      return done([], 1);
    }
    if (sql.startsWith('SELECT u.id, u.is_anonymous, u.display_name, ua.email, ua.email_verified FROM users u LEFT JOIN users_auth ua')) {
      const user = s.users.find((u) => u.id === values[0]);
      if (!user) return done();
      const a = s.auth.find((x) => x.user_id === user.id);
      return done([{ ...user, email: a?.email ?? null, email_verified: a?.email_verified ?? null }]);
    }
    if (sql.startsWith('UPDATE users_auth SET password_hash = $2 WHERE user_id = $1')) {
      const row = s.auth.find((a) => a.user_id === values[0]);
      if (row) row.password_hash = String(values[1]);
      return done([], row ? 1 : 0);
    }
    if (sql.startsWith('DELETE FROM login_events WHERE user_id = $1')) {
      const before = s.loginEvents.length;
      s.loginEvents = s.loginEvents.filter((e) => e.user_id !== values[0]);
      return done([], before - s.loginEvents.length);
    }
    if (sql.startsWith('DELETE FROM login_events WHERE LOWER(email_attempted) = $1')) {
      const before = s.loginEvents.length;
      s.loginEvents = s.loginEvents.filter((e) => e.email_attempted.toLowerCase() !== values[0]);
      return done([], before - s.loginEvents.length);
    }
    if (sql.startsWith('DELETE FROM users WHERE id = $1')) {
      const before = s.users.length;
      s.users = s.users.filter((u) => u.id !== values[0]);
      s.auth = s.auth.filter((a) => a.user_id !== values[0]);       // ON DELETE CASCADE
      s.sessions = s.sessions.filter((x) => x.user_id !== values[0]); // ON DELETE CASCADE
      return done([], before - s.users.length);
    }
    throw new Error(`fake db: unexpected SQL: ${sql.substring(0, 100)}`);
  }
}

describe('Auth flows — in-memory database double', () => {
  let server: http.Server;
  let fake: FakeDb;
  let dbModule: { getPool: () => unknown };
  let originalGetPool: () => unknown;
  let secureCookies = false;

  const EMAIL = 'flow.user@example.com';
  const PASSWORD = 'first-password-1';
  const NEW_PASSWORD = 'second-password-2';

  beforeAll(async () => {
    server = await startApp();
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    secureCookies = (require('../config/index.js') as typeof import('../config/index.js')).config.isProduction;
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    dbModule = require('../db/index.js') as unknown as { getPool: () => unknown };
    originalGetPool = dbModule.getPool;
    fake = new FakeDb();
    dbModule.getPool = () => fake;
  });

  afterAll(async () => {
    dbModule.getPool = originalGetPool;
    await stopApp(server);
  });

  function sliceLog(from: number): string[] {
    return fake.log.slice(from).filter((sql) => !sql.includes('rate_limits'));
  }

  async function login(email: string, password: string): Promise<HttpResult> {
    return send(server, 'POST', '/api/v1/auth/login', { body: { email, password } });
  }

  let cookie = '';
  let userId = '';

  it('register creates user, credentials and session in ONE transaction on ONE client', async () => {
    const logStart = fake.log.length;
    const res = await send(server, 'POST', '/api/v1/auth/register', {
      body: { email: '  Flow.User@Example.com ', password: PASSWORD },
    });
    assert.equal(res.status, 201);
    assert.equal(res.body['status'], 'ok');
    assert.equal(res.body['email'], EMAIL);
    userId = res.body['userId'] as string;
    assert.match(userId, /^[0-9a-f-]{36}$/);

    const header = res.setCookie.find((c) => c.startsWith('zad_sid='));
    assert.ok(header);
    assert.match(header, /Path=\//);
    assert.match(header, /HttpOnly/i);
    assert.match(header, /SameSite=Lax/i);
    assert.match(header, /Max-Age=2592000/);
    assert.equal(/;\s*Secure/i.test(header), secureCookies);
    cookie = sessionCookieFrom(res);

    // One checked-out client, released; pre-check, then BEGIN..COMMIT with the session inside.
    assert.equal(fake.connects, 1);
    assert.equal(fake.releases, 1);
    const ops = sliceLog(logStart).map((sql) => sql.split(' ').slice(0, 3).join(' '));
    assert.deepEqual(ops, [
      'SELECT EXISTS(SELECT 1',
      'BEGIN',
      'INSERT INTO users',
      'INSERT INTO users_auth',
      'INSERT INTO sessions',
      'COMMIT',
    ]);

    assert.equal(fake.state.users.length, 1);
    assert.equal(fake.state.sessions.length, 1);
    const stored = fake.state.auth[0]!;
    assert.equal(stored.email, EMAIL);
    assert.ok(stored.password_hash.startsWith('$argon2id$'));
    assert.ok(!stored.password_hash.includes(PASSWORD));
    // The cookie carries the raw token; the table only its SHA-256.
    const rawToken = cookie.split('=')[1]!;
    assert.equal(fake.state.sessions[0]!.token_hash, loadSessionModule().hashSessionToken(rawToken));
  });

  it('register with a taken e-mail returns 409 EMAIL_EXISTS (case-insensitive)', async () => {
    const res = await send(server, 'POST', '/api/v1/auth/register', {
      body: { email: 'FLOW.USER@EXAMPLE.COM', password: 'another-password' },
    });
    assert.equal(res.status, 409);
    assert.equal(errorCode(res), 'EMAIL_EXISTS');
    assert.equal(res.setCookie.length, 0);
    assert.equal(fake.state.users.length, 1);
  });

  it('register maps a concurrent unique violation to 409 and rolls back', async () => {
    fake.intercept = (sql) => (sql.startsWith('SELECT EXISTS') ? { rows: [{ taken: false }], rowCount: 1 } : null);
    try {
      const res = await send(server, 'POST', '/api/v1/auth/register', {
        body: { email: EMAIL, password: 'another-password' },
      });
      assert.equal(res.status, 409);
      assert.equal(errorCode(res), 'EMAIL_EXISTS');
      assert.equal(res.setCookie.length, 0);
    } finally {
      fake.intercept = null;
    }
    assert.equal(fake.state.users.length, 1, 'the users row of the failed attempt must be rolled back');
    assert.equal(fake.state.auth.length, 1);
    assert.equal(fake.connects, fake.releases);
  });

  it('register leaves no half-created account when the session insert fails', async () => {
    fake.intercept = (sql) => (sql.startsWith('INSERT INTO sessions') ? new Error('simulated failure') : null);
    try {
      const res = await send(server, 'POST', '/api/v1/auth/register', {
        body: { email: 'half@example.com', password: 'some-password-9' },
      });
      assert.equal(res.status, 500);
      assert.equal(res.setCookie.length, 0);
    } finally {
      fake.intercept = null;
    }
    assert.equal(fake.state.users.length, 1);
    assert.equal(fake.state.auth.some((a) => a.email === 'half@example.com'), false);
    assert.equal(fake.connects, fake.releases);
  });

  it('me returns the contract fields for the registered session', async () => {
    const res = await send(server, 'GET', '/api/v1/auth/me', { cookie });
    assert.equal(res.status, 200);
    assert.deepEqual(Object.keys(res.body).sort(), [
      'displayName', 'email', 'emailVerified', 'isAnonymous', 'sessionExpiresAt', 'userId',
    ]);
    assert.equal(res.body['userId'], userId);
    assert.equal(res.body['email'], EMAIL);
    assert.equal(res.body['emailVerified'], false);
    assert.equal(res.body['displayName'], null);
    assert.equal(res.body['isAnonymous'], false);
    assert.ok(Date.parse(res.body['sessionExpiresAt'] as string) > Date.now());
  });

  it('me with an unknown or malformed cookie returns 401 SESSION_INVALID and clears it', async () => {
    for (const bad of [`zad_sid=${'b'.repeat(64)}`, 'zad_sid=garbage']) {
      const res = await send(server, 'GET', '/api/v1/auth/me', { cookie: bad });
      assert.equal(res.status, 401, bad);
      assert.equal(errorCode(res), 'SESSION_INVALID');
      assertCookieCleared(res);
    }
  });

  it('a JSON cookie (cookie-parser turns "j:{...}" into an object) is treated as no session', async () => {
    const jsonCookie = 'zad_sid=j%3A%7B%22a%22%3A1%7D';
    const me = await send(server, 'GET', '/api/v1/auth/me', { cookie: jsonCookie });
    assert.equal(me.status, 401);
    assert.equal(errorCode(me), 'NO_SESSION');
    const logout = await send(server, 'POST', '/api/v1/auth/logout', { cookie: jsonCookie });
    assert.equal(logout.status, 200);
    // Not a session, but the cookie WAS presented: logout must still remove it,
    // otherwise the browser could never get rid of such a stale value.
    assertCookieCleared(logout);
    const protectedRoute = await send(server, 'POST', '/api/v1/auth/logout-all', { cookie: jsonCookie });
    assert.equal(protectedRoute.status, 401);
    assert.equal(errorCode(protectedRoute), 'SESSION_INVALID');
  });

  it('login with a wrong password returns 401 and audits invalid_password', async () => {
    const res = await login(EMAIL, 'not-the-password');
    assert.equal(res.status, 401);
    assert.equal(errorCode(res), 'INVALID_CREDENTIALS');
    assert.equal(res.setCookie.length, 0);
    const event = fake.state.loginEvents.at(-1)!;
    assert.deepEqual(event, { user_id: userId, email_attempted: EMAIL, success: false, failure_reason: 'invalid_password' });
  });

  it('login with an unknown e-mail returns the same 401 and audits user_not_found', async () => {
    const res = await login('nobody@example.com', 'whatever-password');
    assert.equal(res.status, 401);
    assert.equal(errorCode(res), 'INVALID_CREDENTIALS');
    const known = await login(EMAIL, 'not-the-password');
    assert.equal(
      (res.body['error'] as Record<string, unknown>)['message'],
      (known.body['error'] as Record<string, unknown>)['message'],
      'the message must not reveal whether the account exists'
    );
    const event = fake.state.loginEvents.at(-2)!;
    assert.deepEqual(event, { user_id: null, email_attempted: 'nobody@example.com', success: false, failure_reason: 'user_not_found' });
  });

  it('login rejects over-long input as 401 without a credential lookup', async () => {
    const logStart = fake.log.length;
    const longEmail = `${'x'.repeat(300)}@example.com`;
    const a = await login(longEmail, 'whatever-password');
    assert.equal(a.status, 401);
    assert.equal(errorCode(a), 'INVALID_CREDENTIALS');
    const b = await login(EMAIL, 'p'.repeat(257));
    assert.equal(b.status, 401);
    assert.equal(errorCode(b), 'INVALID_CREDENTIALS');

    const ops = sliceLog(logStart);
    assert.equal(ops.length, 2);
    assert.ok(ops.every((sql) => sql.startsWith('INSERT INTO login_events')));
    const [first, second] = fake.state.loginEvents.slice(-2);
    assert.equal(first!.email_attempted.length, 254);
    assert.equal(first!.failure_reason, 'input_too_long');
    assert.equal(second!.failure_reason, 'input_too_long');
  });

  let secondCookie = '';

  it('login succeeds case-insensitively, returns the e-mail and sets a new session', async () => {
    const res = await login('  FLOW.user@example.COM ', PASSWORD);
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { status: 'ok', userId, email: EMAIL });
    secondCookie = sessionCookieFrom(res);
    assert.notEqual(secondCookie, cookie);
    const event = fake.state.loginEvents.at(-1)!;
    assert.deepEqual(event, { user_id: userId, email_attempted: EMAIL, success: true, failure_reason: null });
    assert.equal(fake.state.sessions.filter((x) => !x.revoked).length, 2);
  });

  it('login is rate limited per IP and per IP+e-mail with hashed buckets', async () => {
    const buckets: string[] = [];
    fake.intercept = (sql, values) => {
      if (!sql.includes('INSERT INTO rate_limits')) return null;
      const bucket = String(values[0]);
      buckets.push(bucket);
      return bucket.startsWith('auth:login:')
        ? { rows: [{ hits: 11, retry_after: 42 }], rowCount: 1 }
        : { rows: [{ hits: 1, retry_after: 42 }], rowCount: 1 };
    };
    const eventsBefore = fake.state.loginEvents.length;
    try {
      const res = await login(EMAIL, PASSWORD);
      assert.equal(res.status, 429);
      assert.equal(errorCode(res), 'RATE_LIMITED');
      assert.equal(res.headers['retry-after'], '42');
      assert.equal(res.setCookie.length, 0);
    } finally {
      fake.intercept = null;
    }
    assert.equal(buckets.length, 2);
    assert.match(buckets[0]!, /^auth:login-ip:[0-9a-f]{32}$/);
    assert.match(buckets[1]!, /^auth:login:[0-9a-f]{32}$/);
    assert.equal(fake.state.loginEvents.length, eventsBefore, 'a limited request must not reach the handler');
  });

  it('change-password validates the new password (422) before touching credentials', async () => {
    const cases: Array<Record<string, unknown>> = [
      {},
      { currentPassword: PASSWORD },
      { currentPassword: PASSWORD, newPassword: 'short' },
      { currentPassword: PASSWORD, newPassword: 'p'.repeat(257) },
      { currentPassword: PASSWORD, newPassword: PASSWORD },
      { currentPassword: 12345678, newPassword: NEW_PASSWORD },
    ];
    for (const body of cases) {
      const res = await send(server, 'POST', '/api/v1/auth/change-password', { body, cookie });
      assert.equal(res.status, 422, JSON.stringify(Object.keys(body)));
      assert.equal(errorCode(res), 'VALIDATION_ERROR');
      assert.equal(typeof res.body['detail'], 'string');
    }
  });

  it('change-password with a wrong current password returns 401 and changes nothing', async () => {
    const hashBefore = fake.state.auth[0]!.password_hash;
    const res = await send(server, 'POST', '/api/v1/auth/change-password', {
      body: { currentPassword: 'not-the-password', newPassword: NEW_PASSWORD }, cookie,
    });
    assert.equal(res.status, 401);
    assert.equal(errorCode(res), 'INVALID_CREDENTIALS');
    assert.equal(fake.state.auth[0]!.password_hash, hashBefore);
    assert.equal(fake.state.sessions.filter((x) => !x.revoked).length, 2);
  });

  it('change-password updates the hash and revokes every OTHER session', async () => {
    const logStart = fake.log.length;
    const hashBefore = fake.state.auth[0]!.password_hash;
    const res = await send(server, 'POST', '/api/v1/auth/change-password', {
      body: { currentPassword: PASSWORD, newPassword: NEW_PASSWORD }, cookie,
    });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { status: 'ok' });
    assert.notEqual(fake.state.auth[0]!.password_hash, hashBefore);

    const ops = sliceLog(logStart);
    const begin = ops.indexOf('BEGIN');
    const commit = ops.indexOf('COMMIT');
    assert.ok(begin >= 0 && commit > begin);
    assert.ok(ops.slice(begin, commit).some((sql) => sql.startsWith('UPDATE users_auth SET password_hash')));
    assert.ok(ops.slice(begin, commit).some((sql) => sql.includes('id <> $2')));

    assert.equal((await send(server, 'GET', '/api/v1/auth/me', { cookie })).status, 200, 'current session is kept');
    const other = await send(server, 'GET', '/api/v1/auth/me', { cookie: secondCookie });
    assert.equal(other.status, 401, 'other sessions are revoked');
    assert.equal(errorCode(other), 'SESSION_INVALID');

    assert.equal((await login(EMAIL, PASSWORD)).status, 401, 'old password no longer works');
    const fresh = await login(EMAIL, NEW_PASSWORD);
    assert.equal(fresh.status, 200);
    secondCookie = sessionCookieFrom(fresh);
  });

  it('change-password and delete-account are rate limited per user, not per IP', async () => {
    const buckets: string[] = [];
    fake.intercept = (sql, values) => {
      if (!sql.includes('INSERT INTO rate_limits')) return null;
      buckets.push(String(values[0]));
      return { rows: [{ hits: 11, retry_after: 7 }], rowCount: 1 };
    };
    try {
      const change = await send(server, 'POST', '/api/v1/auth/change-password', {
        body: { currentPassword: NEW_PASSWORD, newPassword: 'third-password-3' }, cookie,
      });
      assert.equal(change.status, 429);
      assert.equal(errorCode(change), 'RATE_LIMITED');
      const del = await send(server, 'DELETE', '/api/v1/auth/account', { body: { password: NEW_PASSWORD }, cookie });
      assert.equal(del.status, 429);
      assert.equal(errorCode(del), 'RATE_LIMITED');
    } finally {
      fake.intercept = null;
    }
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { hashKey } = require('../lib/clientIp.js') as typeof import('../lib/clientIp.js');
    assert.deepEqual(buckets, [
      `auth:change-password:${hashKey(null, userId)}`,
      `auth:delete-account:${hashKey(null, userId)}`,
    ]);
    assert.equal(fake.state.users.length, 1, 'the limited delete must not run');
  });

  it('logout without the cookie sets no cookie and touches no session, database or not', async () => {
    const logStart = fake.log.length;
    const activeBefore = fake.state.sessions.filter((x) => !x.revoked).length;
    const res = await send(server, 'POST', '/api/v1/auth/logout');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { status: 'ok' });
    assert.deepEqual(res.setCookie, []);
    assert.deepEqual(sliceLog(logStart), []);
    assert.equal(fake.state.sessions.filter((x) => !x.revoked).length, activeBefore);
    assert.equal((await send(server, 'GET', '/api/v1/auth/me', { cookie })).status, 200);
  });

  it('logout revokes only the presented session', async () => {
    const res = await send(server, 'POST', '/api/v1/auth/logout', { cookie: secondCookie });
    assert.equal(res.status, 200);
    assertCookieCleared(res);
    assert.equal((await send(server, 'GET', '/api/v1/auth/me', { cookie: secondCookie })).status, 401);
    assert.equal((await send(server, 'GET', '/api/v1/auth/me', { cookie })).status, 200);
  });

  it('logout still answers 200 and clears the cookie when revocation fails', async () => {
    fake.intercept = (sql) => (sql.startsWith('UPDATE sessions') ? new Error('simulated outage') : null);
    try {
      const res = await send(server, 'POST', '/api/v1/auth/logout', { cookie });
      assert.equal(res.status, 200);
      assertCookieCleared(res);
    } finally {
      fake.intercept = null;
    }
    assert.equal((await send(server, 'GET', '/api/v1/auth/me', { cookie })).status, 200);
  });

  it('logout-all revokes every session, reports the count and clears the cookie', async () => {
    const extra = sessionCookieFrom(await login(EMAIL, NEW_PASSWORD));
    const res = await send(server, 'POST', '/api/v1/auth/logout-all', { cookie });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { status: 'ok', revoked: 2 });
    assertCookieCleared(res);
    for (const c of [cookie, extra]) {
      const me = await send(server, 'GET', '/api/v1/auth/me', { cookie: c });
      assert.equal(me.status, 401);
      assert.equal(errorCode(me), 'SESSION_INVALID');
    }
    const again = await send(server, 'POST', '/api/v1/auth/logout-all', { cookie });
    assert.equal(again.status, 401);
    assert.equal(errorCode(again), 'SESSION_INVALID');
  });

  it('delete account requires the password (401) and keeps the account otherwise', async () => {
    cookie = sessionCookieFrom(await login(EMAIL, NEW_PASSWORD));
    const bodies: unknown[] = [undefined, {}, { password: '' }, { password: 123 }, { password: 'not-the-password' }, { password: 'p'.repeat(257) }];
    for (const body of bodies) {
      const res = await send(server, 'DELETE', '/api/v1/auth/account', { body, cookie });
      assert.equal(res.status, 401, JSON.stringify(body)?.substring(0, 40));
      assert.equal(errorCode(res), 'INVALID_CREDENTIALS');
    }
    assert.equal(fake.state.users.length, 1);
  });

  it('delete account purges login_events then the user in one transaction', async () => {
    // An attempt recorded before the address belonged to anyone (user_id NULL).
    fake.state.loginEvents.push({ user_id: null, email_attempted: 'Flow.User@Example.com', success: false, failure_reason: 'user_not_found' });
    fake.state.loginEvents.push({ user_id: null, email_attempted: 'someone.else@example.com', success: false, failure_reason: 'user_not_found' });

    const logStart = fake.log.length;
    const res = await send(server, 'DELETE', '/api/v1/auth/account', { body: { password: NEW_PASSWORD }, cookie });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { status: 'ok' });
    assertCookieCleared(res);

    const ops = sliceLog(logStart);
    assert.deepEqual(ops.slice(ops.indexOf('BEGIN')), [
      'BEGIN',
      'DELETE FROM login_events WHERE user_id = $1',
      'DELETE FROM login_events WHERE LOWER(email_attempted) = $1',
      'DELETE FROM users WHERE id = $1',
      'COMMIT',
    ]);
    assert.equal(fake.connects, fake.releases);

    assert.equal(fake.state.users.length, 0);
    assert.equal(fake.state.auth.length, 0);
    assert.equal(fake.state.sessions.length, 0);
    const remaining = fake.state.loginEvents;
    assert.equal(remaining.some((e) => e.user_id === userId), false);
    assert.equal(remaining.some((e) => e.email_attempted.toLowerCase() === EMAIL), false);
    assert.equal(remaining.some((e) => e.email_attempted === 'someone.else@example.com'), true, 'other addresses are untouched');

    const me = await send(server, 'GET', '/api/v1/auth/me', { cookie });
    assert.equal(me.status, 401);
    assert.equal(errorCode(me), 'SESSION_INVALID');
    assert.equal((await login(EMAIL, NEW_PASSWORD)).status, 401);
  });

  it('me returns 401 USER_NOT_FOUND when the session outlives its user', async () => {
    const session = loadSessionModule();
    const raw = session.createSessionToken();
    fake.state.sessions.push({
      id: randomUUID(), user_id: randomUUID(), token_hash: session.hashSessionToken(raw),
      expires_at: new Date(Date.now() + 60_000), revoked: false,
    });
    const res = await send(server, 'GET', '/api/v1/auth/me', { cookie: `zad_sid=${raw}` });
    assert.equal(res.status, 401);
    assert.equal(errorCode(res), 'USER_NOT_FOUND');
    assertCookieCleared(res);
  });
});
