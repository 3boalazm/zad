/**
 * ZAD API — Reports tests (no database).
 *
 *   - 422 VALIDATION_ERROR for every malformed report (validation runs before
 *     the database is needed, so these are reachable offline)
 *   - 503 DB_UNAVAILABLE for a valid report when no database is configured
 *   - validateReport(): trimming, control-character stripping, defaults
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

function post(
  server: http.Server,
  path: string,
  body: unknown,
  options: { cookie?: string; raw?: boolean } = {}
): Promise<{ status: number; body: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const addr = server.address() as { port: number };
    const data = options.raw === true ? String(body) : JSON.stringify(body);
    const req = http.request(
      {
        host: '127.0.0.1',
        port: addr.port,
        path,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(data),
          ...(options.cookie ? { cookie: options.cookie } : {}),
        },
      },
      (res) => {
        let raw = '';
        res.on('data', (c: string) => { raw += c; });
        res.on('end', () => {
          let parsed: Record<string, unknown> = {};
          try { parsed = JSON.parse(raw) as Record<string, unknown>; } catch { /* keep empty */ }
          resolve({ status: res.statusCode ?? 0, body: parsed });
        });
      }
    );
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

function errorOf(body: Record<string, unknown>): Record<string, unknown> {
  return (body['error'] ?? {}) as Record<string, unknown>;
}

describe('POST /api/v1/reports — without a database', () => {
  let server: http.Server;
  const PATH = '/api/v1/reports';

  before(async () => {
    delete process.env['DATABASE_URL'];
    delete process.env['POSTGRES_URL'];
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

  async function assert422(body: unknown, field: string): Promise<void> {
    const res = await post(server, PATH, body);
    assert.equal(res.status, 422, JSON.stringify(body).substring(0, 80));
    assert.equal(errorOf(res.body)['code'], 'VALIDATION_ERROR');
    assert.equal(errorOf(res.body)['field'], field);
    assert.equal(typeof errorOf(res.body)['message'], 'string');
  }

  it('422 when message is missing, not a string or blank', async () => {
    await assert422({}, 'message');
    await assert422({ message: 42 }, 'message');
    await assert422({ message: null }, 'message');
    await assert422({ message: '' }, 'message');
    await assert422({ message: '   \n\t  ' }, 'message');
    await assert422({ message: '\u0000\u0007\u001b' }, 'message'); // only control characters
  });

  it('422 when message is longer than 5000 characters', async () => {
    await assert422({ message: 'م'.repeat(5001) }, 'message');
  });

  it('422 when the body is not a JSON object', async () => {
    await assert422(['message'], 'body');
  });

  it('422 for over-long or wrongly typed optional fields', async () => {
    await assert422({ message: 'ok', kind: 'k'.repeat(33) }, 'kind');
    await assert422({ message: 'ok', kind: 7 }, 'kind');
    await assert422({ message: 'ok', page: '/' + 'p'.repeat(300) }, 'page');
    await assert422({ message: 'ok', contact: 'c'.repeat(201) }, 'contact');
    await assert422({ message: 'ok', contact: { email: 'a@b.c' } }, 'contact');
    await assert422({ message: 'ok', appVersion: 'v'.repeat(33) }, 'appVersion');
  });

  it('422 when details is not an object or exceeds 8 KB', async () => {
    await assert422({ message: 'ok', details: 'text' }, 'details');
    await assert422({ message: 'ok', details: [1, 2, 3] }, 'details');
    await assert422({ message: 'ok', details: { blob: 'x'.repeat(8 * 1024) } }, 'details');
  });

  it('400 BAD_JSON for a body that is not JSON', async () => {
    const res = await post(server, PATH, '{"message": ', { raw: true });
    assert.equal(res.status, 400);
    assert.equal(errorOf(res.body)['code'], 'BAD_JSON');
  });

  it('503 DB_UNAVAILABLE for a valid report when no database is configured', async () => {
    const res = await post(server, PATH, {
      message: 'الصفحة لا تفتح بعد التحديث',
      kind: 'problem',
      page: '/quran.html',
      contact: 'user@example.com',
      details: { online: true, standalone: false },
      appVersion: '2.4.0',
    });
    assert.equal(res.status, 503);
    assert.equal(errorOf(res.body)['code'], 'DB_UNAVAILABLE');
  });

  it('a session cookie is optional: a fake one changes nothing', async () => {
    const res = await post(server, PATH, { message: 'works without login' }, { cookie: 'zad_sid=fake' });
    assert.equal(res.status, 503);
    assert.equal(errorOf(res.body)['code'], 'DB_UNAVAILABLE');
  });

  it('never echoes the submitted report back', async () => {
    const marker = 'SECRET-MARKER-9f3a';
    const invalid = await post(server, PATH, { message: marker, contact: 'c'.repeat(201) });
    assert.equal(invalid.status, 422);
    assert.ok(!JSON.stringify(invalid.body).includes(marker));
    const valid = await post(server, PATH, { message: marker });
    assert.ok(!JSON.stringify(valid.body).includes(marker));
  });
});

describe('validateReport', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { validateReport } = require('../reports/reports.router.js') as typeof import('../reports/reports.router.js');

  it('applies defaults for a minimal report', () => {
    assert.deepEqual(validateReport({ message: 'مشكلة' }), {
      message: 'مشكلة',
      kind: 'problem',
      page: null,
      contact: null,
      appVersion: null,
      detailsJson: '{}',
    });
  });

  it('trims fields and treats blank optional fields as absent', () => {
    const r = validateReport({ message: '  hello  ', kind: '  ', page: ' /a.html ', contact: '', appVersion: ' 1.0 ', details: null });
    assert.equal(r.message, 'hello');
    assert.equal(r.kind, 'problem');
    assert.equal(r.page, '/a.html');
    assert.equal(r.contact, null);
    assert.equal(r.appVersion, '1.0');
    assert.equal(r.detailsJson, '{}');
  });

  it('strips control characters but keeps line breaks and tabs in the message', () => {
    const r = validateReport({
      message: 'line1\r\nline2\u0000\u0007\tend\u009f\u007f',
      contact: 'a@b.c\r\nBcc: x@y.z',
      page: '/p\u0000age\n.html',
    });
    assert.equal(r.message, 'line1\nline2\tend');
    assert.equal(r.contact, 'a@b.c Bcc: x@y.z');
    assert.equal(r.page, '/p age .html');
  });

  it('counts characters, not UTF-16 units, against the limits', () => {
    const emoji = '🌙'.repeat(5000); // 10 000 UTF-16 units, 5000 characters
    assert.equal(validateReport({ message: emoji }).message, emoji);
    assert.throws(() => validateReport({ message: emoji + '🌙' }), { code: 'VALIDATION_ERROR' });
    assert.equal(validateReport({ message: 'x', kind: '🌙'.repeat(32) }).kind, '🌙'.repeat(32));
  });

  it('serialises details and makes it storable as jsonb', () => {
    const r = validateReport({ message: 'x', details: { ua: 'a\u0000b', n: [1, 2] } });
    assert.deepEqual(JSON.parse(r.detailsJson), { ua: 'a\ufffdb', n: [1, 2] });
    const exact = { blob: 'x'.repeat(8 * 1024 - 11) }; // {"blob":""} is 11 bytes
    assert.equal(Buffer.byteLength(validateReport({ message: 'x', details: exact }).detailsJson), 8 * 1024);
  });
});

// ── Handler against a scripted pool ───────────────────────────────────────────
// getPool() is swapped for an object that records statements and returns
// canned rows, so the storage path is exercised without PostgreSQL.
describe('POST /api/v1/reports — storage path with a scripted pool', () => {
  interface Statement { sql: string; params: unknown[] }

  let server: http.Server;
  let inserts: Statement[] = [];
  let rateHits = 1;
  let sessionUserId: string | null = null;
  let sessionLookupFails = false;
  let failInsertsWithFk = 0;
  const PATH = '/api/v1/reports';
  const REPORT_ID = '0b7c9a52-1111-4222-8333-444455556666';
  const USER_ID = '6f1d2c3b-0000-4000-8000-000000000001';

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const db = require('../db/index.js') as { getPool: () => unknown };
  const realGetPool = db.getPool;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const sessionModule = require('../auth/session.js') as typeof import('../auth/session.js');
  const COOKIE = `${sessionModule.SESSION_COOKIE}=${sessionModule.createSessionToken()}`;

  const fakePool = {
    query: (sql: string, params: unknown[] = []): Promise<{ rows: unknown[] }> => {
      if (sql.includes('INTO rate_limits')) {
        return Promise.resolve({ rows: [{ hits: rateHits, retry_after: 1800 }] });
      }
      if (sql.includes('FROM sessions')) {
        if (sessionLookupFails) return Promise.reject(new Error('session lookup exploded'));
        return Promise.resolve({
          rows: sessionUserId === null
            ? []
            : [{ id: 'session-1', user_id: sessionUserId, expires_at: new Date(Date.now() + 60_000) }],
        });
      }
      if (sql.includes('INSERT INTO reports')) {
        inserts.push({ sql, params });
        if (failInsertsWithFk > 0) {
          failInsertsWithFk -= 1;
          return Promise.reject(Object.assign(new Error('fk violation'), { code: '23503' }));
        }
        return Promise.resolve({ rows: [{ id: REPORT_ID }] });
      }
      return Promise.resolve({ rows: [] });
    },
  };

  before(async () => {
    db.getPool = () => fakePool;
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { createApp } = require('../app.js') as typeof import('../app.js');
    const app = createApp();
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', resolve);
    });
  });

  after(async () => {
    db.getPool = realGetPool;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  function reset(): void {
    inserts = [];
    rateHits = 1;
    sessionUserId = null;
    sessionLookupFails = false;
    failInsertsWithFk = 0;
  }

  it('201 { status, id } for an anonymous report; stores cleaned fields and a hashed IP', async () => {
    reset();
    const res = await post(server, PATH, {
      message: '  الزر لا يعمل\r\nفي صفحة الأذكار  ',
      page: ' /azkar.html ',
      contact: 'user@example.com',
      details: { online: true, tags: ['a', 'b'] },
      appVersion: '2.4.0',
    });
    assert.equal(res.status, 201);
    assert.deepEqual(res.body, { status: 'ok', id: REPORT_ID });

    assert.equal(inserts.length, 1);
    const p = inserts[0]?.params ?? [];
    assert.equal(p[0], null);                                  // user_id
    assert.equal(p[1], 'problem');                             // kind (default)
    assert.equal(p[2], 'الزر لا يعمل\nفي صفحة الأذكار');        // message
    assert.equal(p[3], '/azkar.html');                         // page
    assert.equal(p[4], 'user@example.com');                    // contact
    assert.deepEqual(JSON.parse(String(p[5])), { online: true, tags: ['a', 'b'] });
    assert.equal(p[7], '2.4.0');                               // app_version
    assert.match(String(p[8]), /^[0-9a-f]{32}$/);              // ip_hash, never the raw address
    assert.ok(!String(p[8]).includes('127.0.0.1'));
    assert.ok(inserts[0]?.sql.includes('$6::jsonb'));
  });

  it('attaches user_id when the session cookie is valid', async () => {
    reset();
    sessionUserId = USER_ID;
    const res = await post(server, PATH, { message: 'signed in', kind: 'suggestion' }, { cookie: COOKIE });
    assert.equal(res.status, 201);
    assert.equal(inserts[0]?.params[0], USER_ID);
    assert.equal(inserts[0]?.params[1], 'suggestion');
  });

  it('stores an anonymous report when the session is unknown or the lookup fails', async () => {
    reset();
    const unknown = await post(server, PATH, { message: 'expired session' }, { cookie: COOKIE });
    assert.equal(unknown.status, 201);
    assert.equal(inserts[0]?.params[0], null);

    reset();
    sessionUserId = USER_ID;
    sessionLookupFails = true;
    const broken = await post(server, PATH, { message: 'lookup failed' }, { cookie: COOKIE });
    assert.equal(broken.status, 201);
    assert.equal(inserts[0]?.params[0], null);
  });

  it('keeps the report without the link when the account vanished mid-request', async () => {
    reset();
    sessionUserId = USER_ID;
    failInsertsWithFk = 1;
    const res = await post(server, PATH, { message: 'account deleted meanwhile' }, { cookie: COOKIE });
    assert.equal(res.status, 201);
    assert.deepEqual(inserts.map((i) => i.params[0]), [USER_ID, null]);
  });

  it('429 RATE_LIMITED after the hourly allowance, without storing anything', async () => {
    reset();
    rateHits = 6;
    const res = await post(server, PATH, { message: 'one too many' });
    assert.equal(res.status, 429);
    assert.equal(errorOf(res.body)['code'], 'RATE_LIMITED');
    assert.equal(inserts.length, 0);
  });

  it('an invalid report is answered 422 without touching the allowance or the table', async () => {
    reset();
    rateHits = 6; // would be 429 if the limiter ran first
    const res = await post(server, PATH, { message: '' });
    assert.equal(res.status, 422);
    assert.equal(inserts.length, 0);
  });
});
