/**
 * ZAD API — State backup tests (no database).
 *
 * Two layers:
 *   1. HTTP auth boundary of GET / PUT /api/v1/state through the real app.
 *   2. The pure planning / validation helpers the PUT handler is built from
 *      (envelope checks, per-item validation, quota and sequence assignment).
 *
 * The SQL itself (advisory lock, jsonb comparison, upsert) needs PostgreSQL
 * and is covered by the smoke tests against a real database.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

type StateModule = typeof import('../state/state.router.js');

function request(
  server: http.Server,
  method: string,
  path: string,
  options: { body?: unknown; cookie?: string } = {}
): Promise<{ status: number; body: Record<string, unknown>; headers: http.IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const addr = server.address() as { port: number };
    const data = options.body === undefined ? null : JSON.stringify(options.body);
    const req = http.request(
      {
        host: '127.0.0.1',
        port: addr.port,
        path,
        method,
        headers: {
          ...(data !== null
            ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) }
            : {}),
          ...(options.cookie ? { cookie: options.cookie } : {}),
        },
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
    if (data !== null) req.write(data);
    req.end();
  });
}

function errorCodeOf(body: Record<string, unknown>): unknown {
  return (body['error'] as Record<string, unknown> | undefined)?.['code'];
}

// ── HTTP auth boundary ────────────────────────────────────────────────────────
describe('/api/v1/state — auth boundary', () => {
  let server: http.Server;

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

  it('GET returns 401 NO_SESSION without a cookie', async () => {
    const { status, body } = await request(server, 'GET', '/api/v1/state?after_seq=0');
    assert.equal(status, 401);
    assert.equal(errorCodeOf(body), 'NO_SESSION');
  });

  it('PUT returns 401 NO_SESSION without a cookie', async () => {
    const { status, body } = await request(server, 'PUT', '/api/v1/state', {
      body: { items: [{ key: 'zad_v2', value: { a: 1 } }] },
    });
    assert.equal(status, 401);
    assert.equal(errorCodeOf(body), 'NO_SESSION');
  });

  it('PUT without a cookie is rejected before the body is looked at', async () => {
    const { status, body } = await request(server, 'PUT', '/api/v1/state', { body: { items: 'nope' } });
    assert.equal(status, 401);
    assert.equal(errorCodeOf(body), 'NO_SESSION');
  });

  it('GET with a fake cookie is not authenticated', async () => {
    const { status, body } = await request(server, 'GET', '/api/v1/state', {
      cookie: 'zad_sid=not-a-real-session',
    });
    assert.notEqual(status, 200);
    assert.ok(status === 401 || status === 503, `unexpected status ${status}`);
    assert.ok(['SESSION_INVALID', 'DB_UNAVAILABLE'].includes(String(errorCodeOf(body))));
  });

  it('PUT with a fake cookie is not authenticated', async () => {
    const { status, body } = await request(server, 'PUT', '/api/v1/state', {
      body: { items: [{ key: 'zad_v2', value: 1 }] },
      cookie: 'zad_sid=not-a-real-session',
    });
    assert.notEqual(status, 200);
    assert.ok(status === 401 || status === 503, `unexpected status ${status}`);
    assert.ok(['SESSION_INVALID', 'DB_UNAVAILABLE'].includes(String(errorCodeOf(body))));
  });

  it('answers with a JSON error body that is never cacheable', async () => {
    const { body, headers } = await request(server, 'GET', '/api/v1/state');
    assert.equal(typeof (body['error'] as Record<string, unknown>)['message'], 'string');
    assert.equal(headers['cache-control'], 'no-store');
    assert.match(String(headers['content-type']), /^application\/json/);
  });
});

// ── Envelope validation ───────────────────────────────────────────────────────
describe('state — extractItems (400 INVALID_ITEMS)', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { extractItems, STATE_LIMITS } = require('../state/state.router.js') as StateModule;

  function assertInvalid(body: unknown): void {
    assert.throws(
      () => extractItems(body),
      (err: unknown) => {
        const e = err as { status?: number; code?: string };
        return e.status === 400 && e.code === 'INVALID_ITEMS';
      }
    );
  }

  it('rejects a missing body, missing items and non-array items', () => {
    assertInvalid(undefined);
    assertInvalid(null);
    assertInvalid({});
    assertInvalid({ items: 'x' });
    assertInvalid({ items: { key: 'a' } });
    assertInvalid([{ key: 'a', value: 1 }]);
  });

  it('rejects an empty list and more than 100 items', () => {
    assertInvalid({ items: [] });
    const many = Array.from({ length: STATE_LIMITS.maxItemsPerRequest + 1 }, (_, i) => ({ key: `k${i}`, value: i }));
    assertInvalid({ items: many });
  });

  it('rejects duplicate keys', () => {
    assertInvalid({ items: [{ key: 'a', value: 1 }, { key: 'b', value: 2 }, { key: 'a', value: 3 }] });
  });

  it('accepts 1..100 items and leaves per-item problems to the item results', () => {
    const exactly = Array.from({ length: STATE_LIMITS.maxItemsPerRequest }, (_, i) => ({ key: `k${i}`, value: i }));
    assert.equal(extractItems({ items: exactly }).length, 100);
    assert.equal(extractItems({ items: [42, null, { key: 7 }, { key: 'ok', value: 1 }] }).length, 4);
  });
});

// ── Per-item validation ───────────────────────────────────────────────────────
describe('state — prepareItem', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { prepareItem, STATE_LIMITS } = require('../state/state.router.js') as StateModule;

  it('accepts valid keys and serialises the value', () => {
    for (const key of ['zad_v2', 'a', 'Zad.profile:v1-x', 'k'.repeat(64)]) {
      const item = prepareItem({ key, value: { b: [1, 2], a: 'نص' } });
      assert.equal(item.ok, true, key);
      if (item.ok) {
        assert.equal(item.deleted, false);
        assert.equal(item.jsonText, '{"b":[1,2],"a":"نص"}');
        assert.equal(item.size, Buffer.byteLength('{"b":[1,2],"a":"نص"}', 'utf8'));
      }
    }
  });

  it('rejects invalid keys with INVALID_KEY', () => {
    for (const key of ['', '1abc', '_abc', 'a b', 'a/b', 'k'.repeat(65), 'مفتاح', 42, null, undefined]) {
      const item = prepareItem({ key, value: 1 });
      assert.equal(item.ok, false, String(key));
      if (!item.ok) assert.equal(item.error, 'INVALID_KEY');
    }
  });

  it('rejects non-object items, a missing value and a non-boolean deleted flag', () => {
    for (const raw of [null, 5, 'x', [1], undefined]) {
      const item = prepareItem(raw);
      assert.deepEqual(item, { ok: false, key: '', error: 'INVALID_ITEM' });
    }
    assert.deepEqual(prepareItem({ key: 'a' }), { ok: false, key: 'a', error: 'INVALID_ITEM' });
    assert.deepEqual(prepareItem({ key: 'a', value: 1, deleted: 'true' }), { ok: false, key: 'a', error: 'INVALID_ITEM' });
  });

  it('accepts every JSON value type, including null, arrays and strings', () => {
    const cases: Array<[unknown, string]> = [
      [null, 'null'], [0, '0'], [false, 'false'], ['', '""'], [[1, [2]], '[1,[2]]'], ['raw "blob"', '"raw \\"blob\\""'],
    ];
    for (const [value, text] of cases) {
      const item = prepareItem({ key: 'a', value });
      assert.equal(item.ok, true);
      if (item.ok) assert.equal(item.jsonText, text);
    }
  });

  it('turns deleted:true into a tombstone and ignores its value', () => {
    const item = prepareItem({ key: 'a', deleted: true, value: 'x'.repeat(10), client_updated_at: '2026-06-16T10:00:00Z' });
    assert.deepEqual(item, {
      ok: true, key: 'a', deleted: true, jsonText: null, size: 0, clientUpdatedAt: '2026-06-16T10:00:00.000Z',
    });
  });

  it('enforces the 512 KB value limit on the serialised size', () => {
    const max = STATE_LIMITS.maxValueBytes;
    const fits = prepareItem({ key: 'a', value: 'x'.repeat(max - 2) }); // + 2 quotes
    assert.equal(fits.ok, true);
    const tooBig = prepareItem({ key: 'a', value: 'x'.repeat(max - 1) });
    assert.deepEqual(tooBig, { ok: false, key: 'a', error: 'VALUE_TOO_LARGE' });
    // Arabic letters are 2 bytes each in UTF-8
    const arabic = prepareItem({ key: 'a', value: 'ب'.repeat(max / 2) });
    assert.deepEqual(arabic, { ok: false, key: 'a', error: 'VALUE_TOO_LARGE' });
  });

  it('rejects values nested deeper than the limit', () => {
    const nest = (depth: number): unknown => {
      let v: unknown = 1;
      for (let i = 0; i < depth; i++) v = [v];
      return v;
    };
    assert.equal(prepareItem({ key: 'a', value: nest(STATE_LIMITS.maxJsonDepth) }).ok, true);
    assert.deepEqual(
      prepareItem({ key: 'a', value: nest(STATE_LIMITS.maxJsonDepth + 1) }),
      { ok: false, key: 'a', error: 'INVALID_ITEM' }
    );
    // Brackets inside strings are text, not structure
    assert.equal(prepareItem({ key: 'a', value: '['.repeat(500) + '\\"{{{' }).ok, true);
  });

  it('stores NULL for a client_updated_at that is not a valid ISO instant', () => {
    const at = (v: unknown): string | null => {
      const item = prepareItem({ key: 'a', value: 1, client_updated_at: v });
      assert.equal(item.ok, true);
      return item.ok ? item.clientUpdatedAt : 'not-ok';
    };
    assert.equal(at('2026-06-16T10:20:30.123Z'), '2026-06-16T10:20:30.123Z');
    assert.equal(at('2026-06-16T12:20:30+02:00'), '2026-06-16T10:20:30.000Z');
    assert.equal(at(undefined), null);
    assert.equal(at('yesterday'), null);
    assert.equal(at('2026-06-16'), null);
    assert.equal(at('2026-13-45T99:99:99Z'), null);
    assert.equal(at(1750000000000), null);
    assert.equal(at('2026-06-16T10:20:30'), null); // no offset: ambiguous
  });
});

// ── JSON text normalisation ───────────────────────────────────────────────────
describe('state — toStorableJsonText / jsonDepthExceeds', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { toStorableJsonText, jsonDepthExceeds } = require('../state/state.router.js') as StateModule;

  it('replaces NUL and unpaired surrogates, which jsonb cannot store', () => {
    assert.equal(toStorableJsonText(JSON.stringify('a\u0000b')), '"a\\ufffdb"');
    assert.equal(toStorableJsonText(JSON.stringify('x\ud83dy')), '"x\\ufffdy"');
    assert.equal(toStorableJsonText(JSON.stringify({ 'k\udc00': 1 })), '{"k\\ufffd":1}');
  });

  it('leaves valid text untouched, including paired surrogates and other escapes', () => {
    for (const value of ['سلام 🌙', 'line\nbreak\ttab', 'quote " and \\ slash', '\u0001\u001f', 'C:\\users\\u0000']) {
      const text = JSON.stringify(value);
      assert.equal(toStorableJsonText(text), text);
      assert.equal(JSON.parse(toStorableJsonText(text)), value);
    }
  });

  it('does not mistake an escaped backslash followed by u0000 for a NUL escape', () => {
    const value = '\\u0000 and \\\\ud800'; // literal backslashes in the data
    const text = JSON.stringify(value);
    assert.equal(JSON.parse(toStorableJsonText(text)), value);
  });

  it('always yields parseable JSON', () => {
    const value = { a: 'x\u0000', b: ['\udfff', '\ud800\udc00'], 'c\\': '\\' };
    const parsed = JSON.parse(toStorableJsonText(JSON.stringify(value))) as Record<string, unknown>;
    assert.deepEqual(parsed, { a: 'x\ufffd', b: ['\ufffd', '\ud800\udc00'], 'c\\': '\\' });
  });

  it('measures nesting depth outside strings only', () => {
    assert.equal(jsonDepthExceeds('{"a":[1,{"b":[]}]}', 4), false);
    assert.equal(jsonDepthExceeds('{"a":[1,{"b":[]}]}', 3), true);
    assert.equal(jsonDepthExceeds('"[[[[[[\\"[[[["', 1), false);
    assert.equal(jsonDepthExceeds('[[],[],[]]', 2), false);
  });
});

// ── Planning: statuses, sequence numbers, quota ───────────────────────────────
describe('state — planStateWrites', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const mod = require('../state/state.router.js') as StateModule;
  const { planStateWrites, prepareItem, STATE_LIMITS } = mod;
  type Existing = import('../state/state.router.js').ExistingStateRow;

  const empty = { liveKeys: 0, totalBytes: 0, tombstones: 0 };
  const live = (serverSeq: number, storedSize: number, sameValue: boolean): Existing =>
    ({ deleted: false, serverSeq, storedSize, sameValue });
  const tomb = (serverSeq: number): Existing =>
    ({ deleted: true, serverSeq, storedSize: 0, sameValue: false });

  it('assigns consecutive sequences only to written items, in submission order', () => {
    const items = [
      prepareItem({ key: 'a', value: 1 }),
      prepareItem({ key: 'bad key', value: 1 }),
      prepareItem({ key: 'b', value: 2 }),
      prepareItem({ key: 'c', deleted: true }),
    ];
    const plan = planStateWrites(items, new Map(), empty, 41);
    assert.deepEqual(plan.results, [
      { key: 'a', status: 'saved', server_seq: 42 },
      { key: 'bad key', status: 'rejected', error: 'INVALID_KEY' },
      { key: 'b', status: 'saved', server_seq: 43 },
      { key: 'c', status: 'deleted', server_seq: 44 },
    ]);
    assert.deepEqual(plan.writes.map((w) => [w.key, w.serverSeq, w.deleted, w.jsonText]), [
      ['a', 42, false, '1'], ['b', 43, false, '2'], ['c', 44, true, null],
    ]);
    assert.equal(plan.lastSeq, 44);
    assert.deepEqual(plan.usage, { liveKeys: 2, totalBytes: 2, tombstones: 1 });
  });

  it('reports "unchanged" without a write or a sequence bump', () => {
    const items = [prepareItem({ key: 'a', value: { x: 1 } })];
    const plan = planStateWrites(items, new Map([['a', live(7, 30, true)]]), { liveKeys: 1, totalBytes: 30, tombstones: 0 }, 9);
    assert.deepEqual(plan.results, [{ key: 'a', status: 'unchanged', server_seq: 7 }]);
    assert.equal(plan.writes.length, 0);
    assert.equal(plan.lastSeq, 9);
  });

  it('writes when the stored row is a tombstone even if the comparison said equal', () => {
    const items = [prepareItem({ key: 'a', value: 'back' })];
    const plan = planStateWrites(items, new Map([['a', { ...tomb(3), sameValue: true }]]), { liveKeys: 0, totalBytes: 0, tombstones: 1 }, 3);
    assert.deepEqual(plan.results, [{ key: 'a', status: 'saved', server_seq: 4 }]);
    assert.deepEqual(plan.usage, { liveKeys: 1, totalBytes: 6, tombstones: 0 });
  });

  it('deleting is idempotent: an existing tombstone is not rewritten', () => {
    const items = [prepareItem({ key: 'a', deleted: true }), prepareItem({ key: 'b', deleted: true })];
    const existing = new Map([['a', tomb(5)], ['b', live(6, 100, false)]]);
    const plan = planStateWrites(items, existing, { liveKeys: 1, totalBytes: 100, tombstones: 1 }, 6);
    assert.deepEqual(plan.results, [
      { key: 'a', status: 'deleted', server_seq: 5 },
      { key: 'b', status: 'deleted', server_seq: 7 },
    ]);
    assert.deepEqual(plan.writes.map((w) => w.key), ['b']);
    assert.deepEqual(plan.usage, { liveKeys: 0, totalBytes: 0, tombstones: 2 });
  });

  it('rejects a new key beyond the live-key quota but still processes the rest', () => {
    const usage = { liveKeys: STATE_LIMITS.maxLiveKeys, totalBytes: 1000, tombstones: 0 };
    const items = [
      prepareItem({ key: 'fresh', value: 1 }),
      prepareItem({ key: 'known', value: 2 }),
      prepareItem({ key: 'gone', deleted: true }),
      prepareItem({ key: 'fresh2', value: 3 }),
    ];
    const existing = new Map([['known', live(1, 10, false)], ['gone', live(2, 10, false)]]);
    const plan = planStateWrites(items, existing, usage, 10);
    assert.deepEqual(plan.results, [
      { key: 'fresh', status: 'rejected', error: 'QUOTA_EXCEEDED' },
      { key: 'known', status: 'saved', server_seq: 11 },
      { key: 'gone', status: 'deleted', server_seq: 12 },
      { key: 'fresh2', status: 'saved', server_seq: 13 }, // the delete freed a slot
    ]);
    assert.equal(plan.usage.liveKeys, STATE_LIMITS.maxLiveKeys);
  });

  it('tracks the byte quota across the batch', () => {
    const max = STATE_LIMITS.maxTotalBytes;
    const big = 'x'.repeat(400 * 1024);                       // 409 602 bytes serialised
    const size = Buffer.byteLength(JSON.stringify(big), 'utf8');
    const usage = { liveKeys: 10, totalBytes: max - size - 10, tombstones: 0 };
    const items = [
      prepareItem({ key: 'one', value: big }),   // fits: leaves 10 bytes
      prepareItem({ key: 'two', value: big }),   // would exceed
      prepareItem({ key: 'tiny', value: 1234 }), // 4 bytes still fit
    ];
    const plan = planStateWrites(items, new Map(), usage, 0);
    assert.deepEqual(plan.results.map((r) => [r.key, r.status, r.error]), [
      ['one', 'saved', undefined],
      ['two', 'rejected', 'QUOTA_EXCEEDED'],
      ['tiny', 'saved', undefined],
    ]);
    assert.equal(plan.usage.totalBytes, max - 10 + 4);
    assert.deepEqual(plan.writes.map((w) => w.serverSeq), [1, 2]);
  });

  it('gives back the stored size of a replaced value', () => {
    const max = STATE_LIMITS.maxTotalBytes;
    const items = [prepareItem({ key: 'a', value: 'y'.repeat(998) })]; // 1000 bytes
    const plan = planStateWrites(items, new Map([['a', live(1, 5000, false)]]), { liveKeys: 1, totalBytes: max, tombstones: 0 }, 1);
    assert.equal(plan.results[0]?.status, 'saved');
    assert.equal(plan.usage.totalBytes, max - 5000 + 1000);
  });

  it('never blocks a write that shrinks usage, even when the account is over quota', () => {
    const over = STATE_LIMITS.maxTotalBytes + 50_000;
    const items = [prepareItem({ key: 'a', value: 'small' }), prepareItem({ key: 'b', value: 'z'.repeat(20_000) })];
    const existing = new Map([['a', live(1, 9000, false)], ['b', live(2, 100, false)]]);
    const plan = planStateWrites(items, existing, { liveKeys: 2, totalBytes: over, tombstones: 0 }, 2);
    assert.deepEqual(plan.results.map((r) => r.status), ['saved', 'rejected']);
    assert.equal(plan.results[1]?.error, 'QUOTA_EXCEEDED');
  });
});

// ── Handlers against a scripted pool ──────────────────────────────────────────
// No PostgreSQL: getPool() is swapped for an object that records every
// statement and answers with canned rows. This checks the handler wiring —
// statement order, the JSON handed to the database, response shapes — while
// the SQL semantics themselves stay with the real-database smoke tests.
describe('/api/v1/state — handlers with a scripted pool', () => {
  interface Statement { sql: string; params: unknown[] }
  type Reply = { rows: unknown[]; rowCount?: number };

  let server: http.Server;
  let statements: Statement[] = [];
  let usageRow = { max_seq: '0', live_keys: 0, tombstones: 0, total_bytes: '0' };
  let existingRows: unknown[] = [];
  let pageRows: unknown[] = [];

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const db = require('../db/index.js') as { getPool: () => unknown };
  const realGetPool = db.getPool;
  // A well-formed token: the session module rejects anything else before it queries.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const sessionModule = require('../auth/session.js') as typeof import('../auth/session.js');
  const COOKIE = `${sessionModule.SESSION_COOKIE}=${sessionModule.createSessionToken()}`;
  const USER_ID = '6f1d2c3b-0000-4000-8000-000000000001';

  function answer(sql: string, params: unknown[]): Reply {
    if (sql.includes('FROM sessions')) {
      return { rows: [{ id: 'session-1', user_id: USER_ID, expires_at: new Date(Date.now() + 60_000) }] };
    }
    if (sql.includes('INTO rate_limits')) return { rows: [{ hits: 1, retry_after: 3600 }] };
    statements.push({ sql: sql.replace(/\s+/g, ' ').trim(), params });
    if (sql.includes('MAX(server_seq)')) return { rows: [usageRow] };
    if (sql.includes('JOIN user_state')) return { rows: existingRows };
    if (sql.includes('ORDER BY user_state.server_seq ASC')) return { rows: pageRows };
    return { rows: [], rowCount: 0 };
  }

  const fakePool = {
    query: (sql: string, params: unknown[] = []) => Promise.resolve(answer(sql, params)),
    connect: () =>
      Promise.resolve({
        query: (sql: string, params: unknown[] = []) => Promise.resolve(answer(sql, params)),
        release: () => undefined,
      }),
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
    statements = [];
    usageRow = { max_seq: '0', live_keys: 0, tombstones: 0, total_bytes: '0' };
    existingRows = [];
    pageRows = [];
  }

  it('PUT 400 INVALID_ITEMS for a bad envelope, before any state query', async () => {
    const dup = [{ key: 'a', value: 1 }, { key: 'a', value: 2 }];
    const tooMany = Array.from({ length: 101 }, (_, i) => ({ key: `k${i}`, value: i }));
    for (const body of [{}, { items: 'x' }, { items: [] }, { items: dup }, { items: tooMany }]) {
      reset();
      const res = await request(server, 'PUT', '/api/v1/state', { body, cookie: COOKIE });
      assert.equal(res.status, 400);
      assert.equal(errorCodeOf(res.body), 'INVALID_ITEMS');
      assert.equal(statements.length, 0);
    }
  });

  it('PUT runs lock -> usage -> lookup -> one batched upsert inside a transaction', async () => {
    reset();
    usageRow = { max_seq: '12', live_keys: 2, tombstones: 0, total_bytes: '400' };
    existingRows = [
      { key: 'same', deleted: false, server_seq: '5', stored_size: 40, same_value: true },
      { key: 'old', deleted: false, server_seq: '9', stored_size: 360, same_value: false },
    ];
    const res = await request(server, 'PUT', '/api/v1/state', {
      cookie: COOKIE,
      body: {
        items: [
          { key: 'zad_v2', value: { list: [1, 2, 3], name: 'زاد "اليوم"' }, client_updated_at: '2026-06-16T10:00:00Z' },
          { key: 'same', value: { x: 1 } },
          { key: '9bad', value: 1 },
          { key: 'old', deleted: true },
          { key: 'arr', value: [1, 'two', null], client_updated_at: 'garbage' },
        ],
      },
    });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, {
      results: [
        { key: 'zad_v2', status: 'saved', server_seq: 13 },
        { key: 'same', status: 'unchanged', server_seq: 5 },
        { key: '9bad', status: 'rejected', error: 'INVALID_KEY' },
        { key: 'old', status: 'deleted', server_seq: 14 },
        { key: 'arr', status: 'saved', server_seq: 15 },
      ],
      meta: { saved: 2, unchanged: 1, deleted: 1, rejected: 1, last_seq: 15 },
    });

    const order = statements.map((s) => s.sql.split(' ').slice(0, 3).join(' '));
    assert.deepEqual(order, [
      'BEGIN',
      'SELECT pg_advisory_xact_lock(hashtext(\'state:\' ||',
      'SELECT COALESCE(MAX(server_seq), 0)::text',
      'SELECT s.key, s.deleted,',
      'INSERT INTO user_state',
      'COMMIT',
    ]);
    for (const s of statements.slice(1, 5)) assert.equal(s.params[0], USER_ID);

    // Lookup: every valid item, values as JSON (arrays stay arrays).
    const lookup = JSON.parse(String(statements[3]?.params[1])) as unknown[];
    assert.deepEqual(lookup, [
      { k: 'zad_v2', v: { list: [1, 2, 3], name: 'زاد "اليوم"' } },
      { k: 'same', v: { x: 1 } },
      { k: 'old' },
      { k: 'arr', v: [1, 'two', null] },
    ]);

    // Upsert: only the written items, with their sequences.
    const written = JSON.parse(String(statements[4]?.params[1])) as unknown[];
    assert.deepEqual(written, [
      { k: 'zad_v2', d: false, s: 13, c: '2026-06-16T10:00:00.000Z', v: { list: [1, 2, 3], name: 'زاد "اليوم"' } },
      { k: 'old', d: true, s: 14, c: null },
      { k: 'arr', d: false, s: 15, c: null, v: [1, 'two', null] },
    ]);
  });

  it('PUT with nothing to write issues no upsert and keeps last_seq', async () => {
    reset();
    usageRow = { max_seq: '7', live_keys: 1, tombstones: 0, total_bytes: '10' };
    existingRows = [{ key: 'a', deleted: false, server_seq: '7', stored_size: 10, same_value: true }];
    const res = await request(server, 'PUT', '/api/v1/state', {
      cookie: COOKIE,
      body: { items: [{ key: 'a', value: 1 }, 'not-an-object'] },
    });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body['meta'], { saved: 0, unchanged: 1, deleted: 0, rejected: 1, last_seq: 7 });
    assert.ok(!statements.some((s) => s.sql.startsWith('INSERT INTO user_state')));
    assert.ok(!statements.some((s) => s.sql.startsWith('DELETE')));
  });

  it('PUT prunes old tombstones once the cap is passed', async () => {
    reset();
    usageRow = { max_seq: '900', live_keys: 0, tombstones: 500, total_bytes: '0' };
    const res = await request(server, 'PUT', '/api/v1/state', {
      cookie: COOKIE,
      body: { items: [{ key: 'gone', deleted: true }] },
    });
    assert.equal(res.status, 200);
    const prune = statements.find((s) => s.sql.startsWith('DELETE FROM user_state'));
    assert.ok(prune, 'expected a prune statement');
    assert.deepEqual(prune.params, [USER_ID, 500]);
    assert.equal(statements[statements.length - 1]?.sql, 'COMMIT');
  });

  it('GET returns the page, numeric sequences and the next cursor', async () => {
    reset();
    const at = new Date('2026-06-16T10:00:00.000Z');
    pageRows = [
      { key: 'a', value: { n: 1 }, deleted: false, client_updated_at: at, server_seq: '4', updated_at: at },
      { key: 'b', value: null, deleted: true, client_updated_at: null, server_seq: '6', updated_at: at },
      { key: 'c', value: [1], deleted: false, client_updated_at: null, server_seq: '8', updated_at: at },
    ];
    const res = await request(server, 'GET', '/api/v1/state?after_seq=3&limit=2', { cookie: COOKIE });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, {
      data: [
        { key: 'a', value: { n: 1 }, deleted: false, client_updated_at: at.toISOString(), server_seq: 4, updated_at: at.toISOString() },
        { key: 'b', value: null, deleted: true, client_updated_at: null, server_seq: 6, updated_at: at.toISOString() },
      ],
      meta: { count: 2, has_more: true, next_after_seq: 6 },
    });
    assert.deepEqual(statements[0]?.params, [USER_ID, 3, 3]); // limit + 1 probes for another page
  });

  it('GET with no rows echoes after_seq; limit is clamped to 1..200; keys become a filter', async () => {
    reset();
    const empty = await request(server, 'GET', '/api/v1/state?after_seq=41&limit=9999&keys=zad_v2,%20zad_profile,,zad_v2', { cookie: COOKIE });
    assert.equal(empty.status, 200);
    assert.deepEqual(empty.body, { data: [], meta: { count: 0, has_more: false, next_after_seq: 41 } });
    assert.deepEqual(statements[0]?.params, [USER_ID, 41, 201, ['zad_v2', 'zad_profile']]);
    assert.ok(statements[0]?.sql.includes('key = ANY($4::text[])'));

    reset();
    await request(server, 'GET', '/api/v1/state', { cookie: COOKIE });
    assert.deepEqual(statements[0]?.params, [USER_ID, 0, 101]);
  });

  it('GET 400 for a bad cursor or key filter', async () => {
    for (const [query, code] of [
      ['after_seq=-1', 'INVALID_AFTER_SEQ'],
      ['after_seq=abc', 'INVALID_AFTER_SEQ'],
      ['after_seq=1.5', 'INVALID_AFTER_SEQ'],
      ['keys=ok,bad%20key', 'INVALID_KEYS'],
      ['keys[a]=b', 'INVALID_KEYS'],
    ] as const) {
      reset();
      const res = await request(server, 'GET', `/api/v1/state?${query}`, { cookie: COOKIE });
      assert.equal(res.status, 400, query);
      assert.equal(errorCodeOf(res.body), code);
      assert.equal(statements.length, 0);
    }
  });
});
