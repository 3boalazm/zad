/**
 * ZAD API — end-to-end integration suite against a REAL PostgreSQL.
 *
 * The whole suite is SKIPPED unless TEST_DATABASE_URL is set, so `npm test`
 * stays green on a machine without a database.
 *
 * Running it
 *   1. Point TEST_DATABASE_URL at a disposable database (a local PostgreSQL or
 *      a Neon branch). Do NOT use the production database: the suite creates
 *      and deletes accounts and calls the maintenance cleanup endpoint.
 *   2. Apply the migrations to it once:
 *        MIGRATE_DATABASE_URL="$TEST_DATABASE_URL" npm run migrate
 *   3. TEST_DATABASE_URL=postgres://... npm test
 *      PowerShell: $env:TEST_DATABASE_URL = 'postgres://...'; npm test
 *
 * What it does
 *   - Sets DATABASE_URL = TEST_DATABASE_URL, a random CRON_SECRET, no
 *     GROQ_API_KEY and TRUST_PROXY=1 BEFORE the application modules are
 *     loaded (config reads the environment at import), then serves the real
 *     app on an ephemeral port and talks to it over HTTP.
 *   - Every run uses its own random e-mail addresses and its own random client
 *     addresses (sent as X-Forwarded-For), so rate-limit buckets are fresh and
 *     the suite can be repeated against the same database.
 *   - The account is deleted through the API at the end; after() additionally
 *     removes anything a failed run could have left behind (users, login
 *     events, reports, rate-limit rows).
 *
 * The tests run sequentially and share one account. Each test states the
 * precondition it needs, so a failure early on shows up as an explicit
 * "precondition" message later instead of a confusing mismatch.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type { AddressInfo } from 'node:net';
import type { Pool, QueryResultRow } from 'pg';

// ── Run configuration ─────────────────────────────────────────────────────────

const TEST_DATABASE_URL = (process.env['TEST_DATABASE_URL'] ?? '').trim();
const SKIP_REASON: string | false =
  TEST_DATABASE_URL === '' ? 'TEST_DATABASE_URL is not set — integration suite skipped' : false;

const RUN_ID = randomBytes(6).toString('hex');

/** The account every test works with (lower-case = what the server stores). */
const MAIN_EMAIL = `it-${RUN_ID}@zad-test.invalid`;
/** Same address as a user might type it: padded and in mixed case. */
const MAIN_EMAIL_AS_TYPED = `  IT-${RUN_ID.toUpperCase()}@Zad-Test.Invalid `;
/** Never registered: used for "unknown e-mail" logins. */
const GHOST_EMAIL = `it-ghost-${RUN_ID}@zad-test.invalid`;
/** Never registered: hammered until the login limiter answers 429. */
const RATE_LIMIT_EMAIL = `it-rl-${RUN_ID}@zad-test.invalid`;
const ALL_EMAILS = [MAIN_EMAIL, GHOST_EMAIL, RATE_LIMIT_EMAIL];

function randomPassword(): string {
  return `Pw-${randomBytes(12).toString('base64url')}`;
}
const PASSWORD_ORIGINAL = randomPassword();
const PASSWORD_CHANGED = randomPassword();
const PASSWORD_WRONG = randomPassword();

const CRON_SECRET_VALUE = `it-cron-${randomBytes(16).toString('hex')}`;

// Three distinct client addresses that are unique to this run.
const IP_PREFIX = ((): string => {
  const b = randomBytes(2);
  return `10.${b[0]}.${b[1]}`;
})();
const IP_DEVICE_A = `${IP_PREFIX}.11`;
const IP_DEVICE_B = `${IP_PREFIX}.12`;
const IP_HAMMER = `${IP_PREFIX}.13`;
const ALL_IPS = [IP_DEVICE_A, IP_DEVICE_B, IP_HAMMER];

// Mirrors of the limits configured in the routers (not exported there).
const LOGIN_LIMIT_PER_EMAIL = 10; // auth.router.ts — rateLimit 'auth:login'
const LOGIN_WINDOW_SEC = 15 * 60;
const STATE_MAX_LIVE_KEYS = 300; // state.router.ts — STATE_LIMITS.maxLiveKeys
const SESSION_DAYS = 30; // auth/session.ts — SESSION_DURATION_DAYS

const SESSION_COOKIE_NAME = 'zad_sid';
const REQUEST_TIMEOUT_MS = 30_000;

const API = '/api/v1';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ISO_INSTANT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const REQUIRED_TABLES = [
  'users', 'users_auth', 'sessions', 'login_events', 'worship_log', 'sync_cursors',
  'idempotency_keys', 'rate_limits', 'user_state', 'reports',
];

// ── Application handle (filled by before()) ───────────────────────────────────

interface Loaded {
  server: http.Server;
  port: number;
  pool: Pool;
  closePool: () => Promise<void>;
  hashKey: (...parts: Array<string | null | undefined>) => string;
}

let loadedApp: Loaded | null = null;

function app(): Loaded {
  assert.ok(loadedApp !== null, 'precondition: suite setup (before hook) did not complete');
  return loadedApp;
}

async function sql<R extends QueryResultRow = QueryResultRow>(
  text: string,
  params: unknown[] = []
): Promise<R[]> {
  const result = await app().pool.query<R>(text, params);
  return result.rows;
}

/** COUNT(*) of the rows of `table` that belong to the user. Table names are literals. */
async function countForUser(
  table: 'users' | 'users_auth' | 'sessions' | 'worship_log' | 'user_state' | 'sync_cursors' |
    'idempotency_keys' | 'login_events',
  id: string
): Promise<number> {
  const column = table === 'users' ? 'id' : 'user_id';
  const rows = await sql<{ n: number }>(`SELECT COUNT(*)::int AS n FROM ${table} WHERE ${column} = $1`, [id]);
  return rows[0]?.n ?? -1;
}

// ── Minimal HTTP client with a hand-written cookie jar ────────────────────────

type Json = Record<string, unknown>;

interface HttpResult {
  method: string;
  path: string;
  status: number;
  headers: http.IncomingHttpHeaders;
  setCookies: string[];
  text: string;
  /** Parsed body, or undefined when the body is empty / not JSON */
  json: unknown;
}

interface RequestOptions {
  /** Serialised as JSON */
  body?: unknown;
  /** Sent verbatim (takes precedence over `body`) */
  raw?: string;
  headers?: Record<string, string>;
}

function send(
  method: string,
  path: string,
  headers: Record<string, string>,
  payload: string | undefined
): Promise<HttpResult> {
  const { port } = app();
  return new Promise<HttpResult>((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, method, path, headers, agent: false },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => { chunks.push(chunk); });
        res.on('error', reject);
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json: unknown;
          try {
            json = text === '' ? undefined : JSON.parse(text);
          } catch {
            json = undefined;
          }
          resolve({
            method,
            path,
            status: res.statusCode ?? 0,
            headers: res.headers,
            setCookies: res.headers['set-cookie'] ?? [],
            text,
            json,
          });
        });
      }
    );
    req.setTimeout(REQUEST_TIMEOUT_MS, () => {
      req.destroy(new Error(`${method} ${path} timed out after ${REQUEST_TIMEOUT_MS} ms`));
    });
    req.on('error', reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

/** One browser profile: a client address plus its own cookie jar. */
class Device {
  private readonly jar = new Map<string, string>();

  constructor(private readonly ip: string) {}

  async request(method: string, path: string, options: RequestOptions = {}): Promise<HttpResult> {
    const headers: Record<string, string> = {
      accept: 'application/json',
      'user-agent': 'zad-integration-test',
      'x-forwarded-for': this.ip,
      ...(options.headers ?? {}),
    };
    const payload =
      options.raw !== undefined ? options.raw
        : options.body !== undefined ? JSON.stringify(options.body)
          : undefined;
    if (payload !== undefined) {
      if (headers['content-type'] === undefined) headers['content-type'] = 'application/json';
      headers['content-length'] = String(Buffer.byteLength(payload, 'utf8'));
    }
    if (this.jar.size > 0) {
      headers['cookie'] = [...this.jar].map(([name, value]) => `${name}=${value}`).join('; ');
    }
    const result = await send(method, path, headers, payload);
    for (const line of result.setCookies) this.storeCookie(line);
    return result;
  }

  get(path: string, headers?: Record<string, string>): Promise<HttpResult> {
    return this.request('GET', path, headers ? { headers } : {});
  }

  post(path: string, body?: unknown, headers?: Record<string, string>): Promise<HttpResult> {
    return this.request('POST', path, { body, ...(headers ? { headers } : {}) });
  }

  put(path: string, body?: unknown): Promise<HttpResult> {
    return this.request('PUT', path, { body });
  }

  delete(path: string, body?: unknown): Promise<HttpResult> {
    return this.request('DELETE', path, { body });
  }

  /** Applies one Set-Cookie line: stores the cookie, or drops it when it was cleared. */
  private storeCookie(line: string): void {
    const parts = line.split(';');
    const pair = parts[0] ?? '';
    const eq = pair.indexOf('=');
    if (eq <= 0) return;
    const name = pair.slice(0, eq).trim();
    const value = pair.slice(eq + 1).trim();

    let expired = value === '';
    for (const attribute of parts.slice(1)) {
      const sep = attribute.indexOf('=');
      const key = (sep === -1 ? attribute : attribute.slice(0, sep)).trim().toLowerCase();
      const val = sep === -1 ? '' : attribute.slice(sep + 1).trim();
      if (key === 'max-age' && Number(val) <= 0) expired = true;
      if (key === 'expires') {
        const at = Date.parse(val);
        if (Number.isFinite(at) && at <= Date.now()) expired = true;
      }
    }
    if (expired) this.jar.delete(name);
    else this.jar.set(name, value);
  }

  sessionToken(): string | undefined {
    return this.jar.get(SESSION_COOKIE_NAME);
  }

  useSessionToken(token: string): this {
    this.jar.set(SESSION_COOKIE_NAME, token);
    return this;
  }

  hasSession(): boolean {
    return this.jar.has(SESSION_COOKIE_NAME);
  }
}

/** A client without any cookie, coming from device A's address. */
function visitor(): Device {
  return new Device(IP_DEVICE_A);
}

// ── Assertion helpers ─────────────────────────────────────────────────────────

function describeResult(res: HttpResult): string {
  return `${res.method} ${res.path} -> ${res.status} ${res.text.slice(0, 400)}`;
}

function isObject(v: unknown): v is Json {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function asObject(v: unknown, what: string): Json {
  assert.ok(isObject(v), `${what} must be a JSON object, got ${JSON.stringify(v)?.slice(0, 200)}`);
  return v;
}

function asArray(v: unknown, what: string): unknown[] {
  assert.ok(Array.isArray(v), `${what} must be an array, got ${JSON.stringify(v)?.slice(0, 200)}`);
  return v;
}

function expectStatus(res: HttpResult, status: number): Json {
  assert.equal(res.status, status, describeResult(res));
  return asObject(res.json, `${res.method} ${res.path} body`);
}

/** Asserts the standard error envelope { error: { code, message } }. */
function expectError(res: HttpResult, status: number, code: string): Json {
  const body = expectStatus(res, status);
  const error = asObject(body['error'], 'error');
  assert.equal(error['code'], code, describeResult(res));
  assert.equal(typeof error['message'], 'string', 'error.message must be a string');
  return error;
}

function header(res: HttpResult, name: string): string | undefined {
  const value = res.headers[name];
  return Array.isArray(value) ? value[0] : value;
}

function sessionCookieLine(res: HttpResult): string | undefined {
  return res.setCookies.find((line) => line.startsWith(`${SESSION_COOKIE_NAME}=`));
}

function rowsOf(res: HttpResult, field: 'data' | 'results'): Json[] {
  const body = asObject(res.json, `${res.method} ${res.path} body`);
  return asArray(body[field], field).map((row, i) => asObject(row, `${field}[${i}]`));
}

function metaOf(res: HttpResult): Json {
  return asObject(asObject(res.json, 'body')['meta'], 'meta');
}

function query(params: Record<string, string | number>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) search.set(key, String(value));
  return `?${search.toString()}`;
}

/** Deep copy with the keys of every object in reverse insertion order. */
function reverseKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(reverseKeys);
  if (isObject(value)) {
    const out: Json = {};
    for (const key of Object.keys(value).reverse()) out[key] = reverseKeys(value[key]);
    return out;
  }
  return value;
}

// ── Fixtures ──────────────────────────────────────────────────────────────────

const DAY_1 = '2026-03-01';
const DAY_2 = '2026-03-02';
const DAY_3 = '2026-03-03';
const DAY_4 = '2026-03-04';

const NESTED_STATE = {
  version: 2,
  profile: { name: 'عبد الله', city: null, tags: ['فجر', 'ورد', ''] },
  history: {
    '2026-03-01': { fajr: true, pages: 4.5 },
    '2026-03-02': { fajr: false, pages: 0 },
  },
  matrix: [[1, 2, [3, [4, { deep: [null, true, false, 'x'] }]]], [], {}],
  flags: { a: true, b: false },
  emptyString: '',
};

interface StateFixture {
  key: string;
  value: unknown;
  client_updated_at?: string;
  /** What GET must report for client_updated_at (default null) */
  expectedClientUpdatedAt?: string;
}

const LONGEST_KEY = `k${'x'.repeat(63)}`; // 64 characters: the maximum

const STATE_FIXTURES: StateFixture[] = [
  {
    key: 'zad_v2',
    value: NESTED_STATE,
    client_updated_at: '2026-03-01T10:20:30.123Z',
    expectedClientUpdatedAt: '2026-03-01T10:20:30.123Z',
  },
  {
    key: 'it_array',
    value: [1, 'two', null, true, false, 3.5, { k: 'v' }, [], [[]]],
    client_updated_at: '2026-03-01T10:20:30+03:00',
    expectedClientUpdatedAt: '2026-03-01T07:20:30.000Z',
  },
  {
    key: 'it_string',
    value: 'نصٌّ عربي — "quotes" \\ backslash / slash \n newline \t tab 🌙 é \u2028 end',
    client_updated_at: 'yesterday', // not an ISO instant: stored as NULL, item still saved
  },
  // The characters backslash-u-0-0-0-0 as TEXT (not a NUL escape) must survive.
  { key: 'it_string_escape', value: 'literal \\u0000 and \\n stay text; back\\\\slash' },
  { key: 'it_empty_string', value: '' },
  { key: 'it_numeric_string', value: '1.0' },
  { key: 'it_json_string', value: '{"a":[1,2]}' },
  { key: 'it_int', value: 42 },
  { key: 'it_zero', value: 0 },
  { key: 'it_negative_float', value: -3.14159 },
  { key: 'it_max_safe_int', value: 9007199254740991 },
  { key: 'it_exp_large', value: 1e21 },
  { key: 'it_exp_small', value: 1.5e-7 },
  { key: 'it_true', value: true },
  { key: 'it_false', value: false },
  { key: 'it_null', value: null },
  { key: 'it_empty_object', value: {} },
  { key: 'it_empty_array', value: [] },
  { key: 'a', value: 'single letter key' },
  { key: 'K.with:odd-chars_1', value: 1 },
  { key: LONGEST_KEY, value: 'longest key' },
];

function stateItems(fixtures: StateFixture[]): Json[] {
  return fixtures.map((f) => ({
    key: f.key,
    value: f.value,
    ...(f.client_updated_at !== undefined ? { client_updated_at: f.client_updated_at } : {}),
  }));
}

// ══════════════════════════════════════════════════════════════════════════════

describe('integration — full API against a real PostgreSQL', { skip: SKIP_REASON }, () => {
  const deviceA = new Device(IP_DEVICE_A);
  const deviceB = new Device(IP_DEVICE_B);

  let userId = '';
  /** The password the account currently has (changes in the change-password test). */
  let currentPassword = PASSWORD_ORIGINAL;
  let accountDeleted = false;
  const reportIds: string[] = [];
  const plantedRateLimitBucket = `it-expired:${RUN_ID}`;
  const idempotencyKey1 = `it-${RUN_ID}-worship`;
  const idempotencyKey2 = `it-${RUN_ID}-push`;

  function requireUser(): string {
    assert.ok(userId !== '', 'precondition: the register test must have created the account');
    return userId;
  }

  function requireSession(device: Device, name: string): void {
    requireUser();
    assert.ok(device.hasSession(), `precondition: ${name} must hold a session cookie`);
  }

  async function pullAll(): Promise<Json[]> {
    const res = await deviceA.post(`${API}/sync/pull`, { after_seq: 0, limit: 500 });
    expectStatus(res, 200);
    return rowsOf(res, 'data');
  }

  async function walkState(limit: number, extra: Record<string, string> = {}): Promise<Json[]> {
    const collected: Json[] = [];
    let afterSeq = 0;
    for (let page = 0; page < 500; page++) {
      const res = await deviceA.get(`${API}/state${query({ ...extra, after_seq: afterSeq, limit })}`);
      expectStatus(res, 200);
      const rows = rowsOf(res, 'data');
      const meta = metaOf(res);
      assert.ok(rows.length <= limit, `page holds ${rows.length} rows, limit is ${limit}`);
      assert.equal(meta['count'], rows.length);
      const last = rows[rows.length - 1];
      assert.equal(
        meta['next_after_seq'],
        last !== undefined ? last['server_seq'] : afterSeq,
        'next_after_seq must be the server_seq of the last row (or after_seq when empty)'
      );
      collected.push(...rows);
      if (meta['has_more'] !== true) {
        assert.equal(meta['has_more'], false);
        return collected;
      }
      assert.equal(rows.length, limit, 'a page that reports has_more must be full');
      afterSeq = Number(meta['next_after_seq']);
    }
    assert.fail('state paging did not terminate');
  }

  // ── Setup / teardown ────────────────────────────────────────────────────────

  before(async () => {
    // Environment first: config/index.ts reads it when the module is loaded.
    process.env['DATABASE_URL'] = TEST_DATABASE_URL;
    process.env['CRON_SECRET'] = CRON_SECRET_VALUE;
    process.env['TRUST_PROXY'] = '1'; // req.ip = the X-Forwarded-For each Device sends
    delete process.env['GROQ_API_KEY'];
    delete process.env['API_PREFIX'];

    /* eslint-disable @typescript-eslint/no-require-imports */
    const { createApp } = require('../app.js') as typeof import('../app.js');
    const db = require('../db/index.js') as typeof import('../db/index.js');
    const { hashKey } = require('../lib/clientIp.js') as typeof import('../lib/clientIp.js');
    /* eslint-enable @typescript-eslint/no-require-imports */

    const pool = db.getPool();
    assert.ok(pool !== null, 'getPool() returned null although TEST_DATABASE_URL is set');

    try {
      const tables = await pool.query<{ name: string; present: boolean }>(
        `SELECT t.name, to_regclass(t.name) IS NOT NULL AS present
         FROM unnest($1::text[]) AS t(name)`,
        [REQUIRED_TABLES]
      );
      const missing = tables.rows.filter((row) => !row.present).map((row) => row.name);
      assert.deepEqual(
        missing,
        [],
        `the test database is missing tables (${missing.join(', ')}) — apply the migrations first: ` +
          'MIGRATE_DATABASE_URL="$TEST_DATABASE_URL" npm run migrate'
      );
    } catch (err) {
      await db.closePool();
      throw err;
    }

    const server = http.createServer(createApp());
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
    const { port } = server.address() as AddressInfo;

    loadedApp = { server, port, pool, closePool: db.closePool, hashKey };
  });

  after(async () => {
    const handle = loadedApp;
    if (handle === null) return;

    // Safety net: remove whatever this run created, even after a failed test.
    const cleanup: Array<[string, string, unknown[]]> = [
      [
        'users',
        `DELETE FROM users
         WHERE id IN (SELECT user_id FROM users_auth WHERE LOWER(email) = ANY($1::text[]))`,
        [ALL_EMAILS],
      ],
      ['login_events', `DELETE FROM login_events WHERE LOWER(email_attempted) = ANY($1::text[])`, [ALL_EMAILS]],
      ['reports', `DELETE FROM reports WHERE id = ANY($1::uuid[])`, [reportIds]],
      ['rate_limits (planted)', `DELETE FROM rate_limits WHERE bucket = $1`, [plantedRateLimitBucket]],
    ];
    if (userId !== '') cleanup.unshift(['users (by id)', `DELETE FROM users WHERE id = $1`, [userId]]);

    // Buckets are "<name>:<hashKey(ip, extra)>" — match on the hash, which is
    // unique to this run's addresses, e-mails and user id.
    const hashes = new Set<string>();
    for (const ip of ALL_IPS) {
      hashes.add(handle.hashKey(ip, null));
      hashes.add(handle.hashKey(ip));
      for (const email of ALL_EMAILS) hashes.add(handle.hashKey(ip, email));
    }
    if (userId !== '') hashes.add(handle.hashKey(null, userId));
    cleanup.push(['rate_limits', `DELETE FROM rate_limits WHERE right(bucket, 32) = ANY($1::text[])`, [[...hashes]]]);

    for (const [label, text, params] of cleanup) {
      try {
        await handle.pool.query(text, params);
      } catch (err) {
        process.stderr.write(
          `integration cleanup of ${label} failed: ${err instanceof Error ? err.message : String(err)}\n`
        );
      }
    }

    handle.server.closeAllConnections();
    await new Promise<void>((resolve) => { handle.server.close(() => resolve()); });
    await handle.closePool();
    loadedApp = null;
  });

  // ── Health ──────────────────────────────────────────────────────────────────

  it('health: live, ready (db ok) and the API index', async () => {
    const live = await visitor().get('/health/live');
    const liveBody = expectStatus(live, 200);
    assert.equal(liveBody['status'], 'ok');
    assert.equal(liveBody['check'], 'live');

    const ready = await visitor().get('/health/ready');
    const readyBody = expectStatus(ready, 200);
    assert.equal(readyBody['status'], 'ok');
    assert.equal(readyBody['check'], 'ready');
    assert.equal(readyBody['db'], 'ok');
    assert.equal(readyBody['service'], 'zad-api');
    assert.match(String(readyBody['ts']), ISO_INSTANT_RE);

    const index = await visitor().get(API);
    const indexBody = expectStatus(index, 200);
    assert.equal(indexBody['service'], 'zad-api');
    assert.equal(typeof indexBody['version'], 'string');
    const endpoints = asArray(indexBody['endpoints'], 'endpoints');
    assert.ok(endpoints.some((e) => typeof e === 'string' && e.endsWith('/api/v1/state')));
    assert.equal(header(index, 'cache-control'), 'no-store');

    const unknown = await visitor().get(`${API}/does-not-exist`);
    expectError(unknown, 404, 'NOT_FOUND');
  });

  // ── Auth: register ──────────────────────────────────────────────────────────

  it('auth: register rejects invalid input with 422 and creates nothing', async () => {
    const cases: Array<{ why: string; body: unknown }> = [
      { why: 'empty body', body: {} },
      { why: 'missing password', body: { email: MAIN_EMAIL } },
      { why: 'missing email', body: { password: PASSWORD_ORIGINAL } },
      { why: 'malformed email', body: { email: 'not-an-email', password: PASSWORD_ORIGINAL } },
      { why: 'email with a space', body: { email: 'a b@zad-test.invalid', password: PASSWORD_ORIGINAL } },
      { why: 'short password', body: { email: MAIN_EMAIL, password: 'short' } },
      { why: 'over-long password', body: { email: MAIN_EMAIL, password: 'x'.repeat(257) } },
      { why: 'non-string password', body: { email: MAIN_EMAIL, password: 12345678 } },
    ];
    for (const { why, body } of cases) {
      const res = await visitor().post(`${API}/auth/register`, body);
      const error = expectError(res, 422, 'VALIDATION_ERROR');
      const detail = asObject(res.json, 'body')['detail'];
      assert.equal(typeof detail, 'string', `${why}: top-level detail must be a string`);
      assert.equal(detail, error['message'], `${why}: detail mirrors error.message`);
      assert.equal(sessionCookieLine(res), undefined, `${why}: no session cookie on a rejected form`);
    }

    const malformed = await visitor().request('POST', `${API}/auth/register`, { raw: '{"email":' });
    expectError(malformed, 400, 'BAD_JSON');

    const rows = await sql(`SELECT 1 FROM users_auth WHERE LOWER(email) = $1`, [MAIN_EMAIL]);
    assert.equal(rows.length, 0, 'rejected registrations must not create an account');
  });

  it('auth: register creates the account and sets an HttpOnly session cookie', async () => {
    const res = await deviceA.post(`${API}/auth/register`, {
      email: MAIN_EMAIL_AS_TYPED,
      password: PASSWORD_ORIGINAL,
    });
    const body = expectStatus(res, 201);
    assert.equal(body['status'], 'ok');
    assert.equal(body['email'], MAIN_EMAIL, 'the e-mail is trimmed and lower-cased');
    assert.match(String(body['userId']), UUID_RE);
    userId = String(body['userId']);

    const cookie = sessionCookieLine(res);
    assert.ok(cookie !== undefined, 'register must set the session cookie');
    assert.match(cookie, /^zad_sid=[0-9a-f]{64};/);
    assert.match(cookie, /;\s*HttpOnly/i);
    assert.match(cookie, /;\s*SameSite=Lax/i);
    assert.match(cookie, /;\s*Path=\/(;|$)/i);
    assert.match(cookie, new RegExp(`;\\s*Max-Age=${SESSION_DAYS * 24 * 60 * 60}(;|$)`, 'i'));
    assert.equal(header(res, 'cache-control'), 'no-store');

    const users = await sql<{ is_anonymous: boolean; deleted_at: Date | null }>(
      `SELECT is_anonymous, deleted_at FROM users WHERE id = $1`,
      [userId]
    );
    assert.equal(users.length, 1);
    assert.equal(users[0]?.is_anonymous, false);
    assert.equal(users[0]?.deleted_at, null);

    const credentials = await sql<{ email: string; password_hash: string; email_verified: boolean }>(
      `SELECT email, password_hash, email_verified FROM users_auth WHERE user_id = $1`,
      [userId]
    );
    assert.equal(credentials.length, 1);
    assert.equal(credentials[0]?.email, MAIN_EMAIL);
    assert.equal(credentials[0]?.email_verified, false);
    const hash = credentials[0]?.password_hash ?? '';
    assert.ok(hash.startsWith('$argon2id$'), 'the password is stored as an argon2id hash');
    assert.ok(!hash.includes(PASSWORD_ORIGINAL), 'the raw password is never stored');

    const sessions = await sql<{ token_hash: string; revoked_at: Date | null }>(
      `SELECT token_hash, revoked_at FROM sessions WHERE user_id = $1`,
      [userId]
    );
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0]?.revoked_at, null);
    assert.match(sessions[0]?.token_hash ?? '', /^[0-9a-f]{64}$/);
    assert.notEqual(sessions[0]?.token_hash, deviceA.sessionToken(), 'only a hash of the token is stored');
  });

  it('auth: registering the same e-mail again answers 409 EMAIL_EXISTS', async () => {
    requireUser();
    for (const email of [MAIN_EMAIL, MAIN_EMAIL.toUpperCase()]) {
      const res = await visitor().post(`${API}/auth/register`, { email, password: PASSWORD_WRONG });
      expectError(res, 409, 'EMAIL_EXISTS');
      assert.equal(sessionCookieLine(res), undefined);
    }
    const rows = await sql<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM users_auth WHERE LOWER(email) = $1`,
      [MAIN_EMAIL]
    );
    assert.equal(rows[0]?.n, 1);
  });

  // ── Auth: me / logout / login ───────────────────────────────────────────────

  it('auth: me returns the account; missing or forged cookies answer 401', async () => {
    requireSession(deviceA, 'device A');

    const res = await deviceA.get(`${API}/auth/me`);
    const body = expectStatus(res, 200);
    assert.equal(body['userId'], userId);
    assert.equal(body['email'], MAIN_EMAIL);
    assert.equal(body['emailVerified'], false);
    assert.equal(body['displayName'], null);
    assert.equal(body['isAnonymous'], false);
    assert.match(String(body['sessionExpiresAt']), ISO_INSTANT_RE);
    const daysLeft = (Date.parse(String(body['sessionExpiresAt'])) - Date.now()) / 86_400_000;
    assert.ok(
      daysLeft > SESSION_DAYS - 1 && daysLeft < SESSION_DAYS + 1,
      `the session should expire in about ${SESSION_DAYS} days, got ${daysLeft.toFixed(2)}`
    );

    expectError(await visitor().get(`${API}/auth/me`), 401, 'NO_SESSION');

    const forged = visitor().useSessionToken(randomBytes(32).toString('hex'));
    expectError(await forged.get(`${API}/auth/me`), 401, 'SESSION_INVALID');

    const malformed = visitor().useSessionToken('not-a-session-token');
    expectError(await malformed.get(`${API}/auth/me`), 401, 'SESSION_INVALID');
  });

  it('auth: logout revokes the session on the server, then me answers 401', async () => {
    requireSession(deviceA, 'device A');
    const token = deviceA.sessionToken() as string;

    const res = await deviceA.post(`${API}/auth/logout`);
    const body = expectStatus(res, 200);
    assert.deepEqual(body, { status: 'ok' });
    assert.equal(deviceA.hasSession(), false, 'logout must clear the cookie');

    // No cookie any more ...
    expectError(await deviceA.get(`${API}/auth/me`), 401, 'NO_SESSION');
    // ... and the old token itself is dead, not merely forgotten by the browser.
    const replay = visitor().useSessionToken(token);
    expectError(await replay.get(`${API}/auth/me`), 401, 'SESSION_INVALID');

    const sessions = await sql<{ revoked: boolean }>(
      `SELECT revoked_at IS NOT NULL AS revoked FROM sessions WHERE user_id = $1`,
      [userId]
    );
    assert.deepEqual(sessions.map((s) => s.revoked), [true]);

    // Logging out twice is harmless.
    assert.deepEqual(expectStatus(await visitor().post(`${API}/auth/logout`), 200), { status: 'ok' });
  });

  it('auth: login with a wrong password or unknown e-mail answers 401 INVALID_CREDENTIALS', async () => {
    requireUser();

    const wrong = await deviceA.post(`${API}/auth/login`, { email: MAIN_EMAIL, password: PASSWORD_WRONG });
    const wrongError = expectError(wrong, 401, 'INVALID_CREDENTIALS');
    assert.equal(sessionCookieLine(wrong), undefined);
    assert.equal(deviceA.hasSession(), false);

    const ghost = await deviceA.post(`${API}/auth/login`, { email: GHOST_EMAIL, password: PASSWORD_WRONG });
    const ghostError = expectError(ghost, 401, 'INVALID_CREDENTIALS');
    assert.equal(ghostError['message'], wrongError['message'], 'the answer must not reveal whether the account exists');

    for (const body of [{}, { email: MAIN_EMAIL }, { password: PASSWORD_ORIGINAL }, { email: MAIN_EMAIL, password: '' }]) {
      expectError(await visitor().post(`${API}/auth/login`, body), 400, 'INVALID_INPUT');
    }

    const events = await sql<{ success: boolean; failure_reason: string | null; user_id: string | null }>(
      `SELECT success, failure_reason, user_id FROM login_events
       WHERE LOWER(email_attempted) = ANY($1::text[])
       ORDER BY created_at`,
      [[MAIN_EMAIL, GHOST_EMAIL]]
    );
    assert.deepEqual(
      events.map((e) => [e.success, e.failure_reason, e.user_id]),
      [[false, 'invalid_password', userId], [false, 'user_not_found', null]]
    );
  });

  it('auth: login with the right password returns the e-mail and a new session', async () => {
    requireUser();

    const res = await deviceA.post(`${API}/auth/login`, {
      email: MAIN_EMAIL_AS_TYPED,
      password: currentPassword,
    });
    const body = expectStatus(res, 200);
    assert.deepEqual(body, { status: 'ok', userId, email: MAIN_EMAIL });

    const cookie = sessionCookieLine(res);
    assert.ok(cookie !== undefined, 'login must set the session cookie');
    assert.match(cookie, /^zad_sid=[0-9a-f]{64};/);
    assert.match(cookie, /;\s*HttpOnly/i);

    const me = expectStatus(await deviceA.get(`${API}/auth/me`), 200);
    assert.equal(me['email'], MAIN_EMAIL);
  });

  // ── Worship logs ────────────────────────────────────────────────────────────

  it('worship: POST inserts with server_seq 1, an upsert of the same date bumps it', async () => {
    requireSession(deviceA, 'device A');

    expectError(await visitor().post(`${API}/worship/logs`, { log_date: DAY_1, payload: {} }), 401, 'NO_SESSION');

    const firstPayload = {
      fajr: true,
      dhuhr: false,
      count: 3,
      note: 'ورد اليوم',
      nested: { list: [1, 'two', null], ratio: 0.25 },
    };
    const first = await deviceA.post(`${API}/worship/logs`, { log_date: DAY_1, payload: firstPayload });
    const firstData = asObject(expectStatus(first, 200)['data'], 'data');
    assert.strictEqual(firstData['log_date'], DAY_1, 'log_date is echoed as the same YYYY-MM-DD string');
    assert.equal(Number(firstData['server_seq']), 1, 'the first write of a user gets server_seq 1');
    assert.deepEqual(firstData['payload'], firstPayload);
    assert.equal(firstData['user_id'], userId);
    assert.match(String(firstData['id']), UUID_RE);
    assert.match(String(firstData['created_at']), ISO_INSTANT_RE);
    assert.match(String(firstData['updated_at']), ISO_INSTANT_RE);
    assert.equal(header(first, 'idempotent-replay'), undefined);

    const secondPayload = { fajr: true, dhuhr: true, count: 5 };
    const second = await deviceA.post(`${API}/worship/logs`, { log_date: DAY_1, payload: secondPayload });
    const secondData = asObject(expectStatus(second, 200)['data'], 'data');
    assert.strictEqual(secondData['log_date'], DAY_1);
    assert.equal(Number(secondData['server_seq']), 2, 'an upsert of the same date takes the next sequence');
    assert.deepEqual(secondData['payload'], secondPayload, 'the payload is replaced, not merged');
    assert.equal(secondData['id'], firstData['id'], 'same row');
    assert.equal(secondData['created_at'], firstData['created_at']);
    assert.ok(
      Date.parse(String(secondData['updated_at'])) >= Date.parse(String(firstData['updated_at'])),
      'updated_at moves forward'
    );

    const stored = await sql<{ log_date: string; server_seq: string; payload: unknown }>(
      `SELECT log_date, server_seq, payload FROM worship_log WHERE user_id = $1`,
      [userId]
    );
    assert.equal(stored.length, 1, 'one row per (user, date)');
    assert.equal(stored[0]?.log_date, DAY_1, 'DATE columns come back as YYYY-MM-DD strings');
    assert.equal(Number(stored[0]?.server_seq), 2);
    assert.deepEqual(stored[0]?.payload, secondPayload);

    const cursor = await sql<{ last_seq: string }>(`SELECT last_seq FROM sync_cursors WHERE user_id = $1`, [userId]);
    assert.equal(Number(cursor[0]?.last_seq), 2);
  });

  it('worship: an impossible calendar date or a bad payload answers 400 and writes nothing', async () => {
    requireSession(deviceA, 'device A');
    const before = await countForUser('worship_log', userId);

    const badDates: unknown[] = [
      '2026-02-30', '2026-13-01', '2025-02-29', '2026-00-10', '1999-12-31', '2101-01-01',
      '2026-3-1', '01-03-2026', 'yesterday', '', 20260301, null,
    ];
    for (const logDate of badDates) {
      const res = await deviceA.post(`${API}/worship/logs`, { log_date: logDate, payload: {} });
      expectError(res, 400, 'INVALID_LOG_DATE');
    }
    expectError(await deviceA.post(`${API}/worship/logs`, { payload: {} }), 400, 'INVALID_LOG_DATE');

    for (const payload of [[1, 2, 3], 'text', 42]) {
      const res = await deviceA.post(`${API}/worship/logs`, { log_date: DAY_4, payload });
      expectError(res, 400, 'INVALID_PAYLOAD');
    }
    const tooLarge = await deviceA.post(`${API}/worship/logs`, {
      log_date: DAY_4,
      payload: { blob: 'x'.repeat(65 * 1024) },
    });
    expectError(tooLarge, 400, 'INVALID_PAYLOAD');

    for (const key of ['', 'k'.repeat(129), 7]) {
      const res = await deviceA.post(`${API}/worship/logs`, { log_date: DAY_4, payload: {}, idempotency_key: key });
      expectError(res, 400, 'INVALID_IDEMPOTENCY_KEY');
    }

    assert.equal(await countForUser('worship_log', userId), before, 'rejected requests must not write');
  });

  it('worship: a repeated idempotency_key replays the identical body and writes nothing', async () => {
    requireSession(deviceA, 'device A');

    const original = { v: 1, label: 'first attempt' };
    const first = await deviceA.post(`${API}/worship/logs`, {
      log_date: DAY_2,
      payload: original,
      idempotency_key: idempotencyKey1,
    });
    const firstBody = expectStatus(first, 200);
    const firstData = asObject(firstBody['data'], 'data');
    assert.strictEqual(firstData['log_date'], DAY_2);
    assert.equal(header(first, 'idempotent-replay'), undefined);

    const replay = await deviceA.post(`${API}/worship/logs`, {
      log_date: DAY_2,
      payload: { v: 2, label: 'retry with different content' },
      idempotency_key: idempotencyKey1,
    });
    const replayBody = expectStatus(replay, 200);
    assert.deepStrictEqual(replayBody, firstBody, 'the stored response is replayed unchanged');
    assert.equal(header(replay, 'idempotent-replay'), 'true');

    const stored = await sql<{ server_seq: string; payload: unknown }>(
      `SELECT server_seq, payload FROM worship_log WHERE user_id = $1 AND log_date = $2::date`,
      [userId, DAY_2]
    );
    assert.equal(stored.length, 1);
    assert.deepEqual(stored[0]?.payload, original, 'the replay must not overwrite the row');
    assert.equal(Number(stored[0]?.server_seq), Number(firstData['server_seq']), 'no sequence bump on replay');
  });

  it('worship: GET lists with since, after_seq, limit and order=desc', async () => {
    requireSession(deviceA, 'device A');

    expectError(await visitor().get(`${API}/worship/logs`), 401, 'NO_SESSION');

    const all = await deviceA.get(`${API}/worship/logs`);
    expectStatus(all, 200);
    const rows = rowsOf(all, 'data');
    assert.deepEqual(rows.map((r) => r['log_date']), [DAY_1, DAY_2], 'ascending by server_seq');
    for (const row of rows) {
      assert.match(String(row['log_date']), ISO_DATE_RE);
      assert.match(String(row['id']), UUID_RE);
      assert.ok(isObject(row['payload']));
      assert.match(String(row['updated_at']), ISO_INSTANT_RE);
    }
    const seqs = rows.map((r) => Number(r['server_seq']));
    const [seqDay1, seqDay2] = seqs as [number, number];
    assert.ok(seqDay1 < seqDay2);
    assert.deepEqual(metaOf(all), { count: 2, has_more: false, next_after_seq: null });

    const since = await deviceA.get(`${API}/worship/logs${query({ since: DAY_2 })}`);
    expectStatus(since, 200);
    assert.deepEqual(rowsOf(since, 'data').map((r) => r['log_date']), [DAY_2]);

    const sinceLater = await deviceA.get(`${API}/worship/logs${query({ since: DAY_3 })}`);
    expectStatus(sinceLater, 200);
    assert.deepEqual(rowsOf(sinceLater, 'data'), []);
    assert.deepEqual(metaOf(sinceLater), { count: 0, has_more: false, next_after_seq: null });

    const afterFirst = await deviceA.get(`${API}/worship/logs${query({ after_seq: seqDay1 })}`);
    expectStatus(afterFirst, 200);
    assert.deepEqual(rowsOf(afterFirst, 'data').map((r) => r['log_date']), [DAY_2]);

    const afterLast = await deviceA.get(`${API}/worship/logs${query({ after_seq: seqDay2 })}`);
    expectStatus(afterLast, 200);
    assert.deepEqual(rowsOf(afterLast, 'data'), []);

    const firstPage = await deviceA.get(`${API}/worship/logs${query({ limit: 1 })}`);
    expectStatus(firstPage, 200);
    assert.deepEqual(rowsOf(firstPage, 'data').map((r) => r['log_date']), [DAY_1]);
    const firstMeta = metaOf(firstPage);
    assert.equal(firstMeta['count'], 1);
    assert.equal(firstMeta['has_more'], true);
    assert.equal(Number(firstMeta['next_after_seq']), seqDay1, 'the cursor is the last returned server_seq');

    const desc = await deviceA.get(`${API}/worship/logs${query({ order: 'desc' })}`);
    expectStatus(desc, 200);
    assert.deepEqual(rowsOf(desc, 'data').map((r) => r['log_date']), [DAY_2, DAY_1], 'newest first');
    assert.deepEqual(metaOf(desc), { count: 2, has_more: false, next_after_seq: null });

    const newest = await deviceA.get(`${API}/worship/logs${query({ order: 'desc', limit: 1 })}`);
    expectStatus(newest, 200);
    assert.deepEqual(rowsOf(newest, 'data').map((r) => r['log_date']), [DAY_2]);
    assert.deepEqual(metaOf(newest), { count: 1, has_more: true, next_after_seq: null });

    const combined = await deviceA.get(
      `${API}/worship/logs${query({ since: DAY_1, after_seq: seqDay1, order: 'desc' })}`
    );
    expectStatus(combined, 200);
    assert.deepEqual(rowsOf(combined, 'data').map((r) => r['log_date']), [DAY_2]);

    expectError(await deviceA.get(`${API}/worship/logs${query({ since: '2026-02-30' })}`), 400, 'INVALID_SINCE');
    expectError(await deviceA.get(`${API}/worship/logs${query({ after_seq: -1 })}`), 400, 'INVALID_AFTER_SEQ');
    expectError(await deviceA.get(`${API}/worship/logs${query({ after_seq: 'abc' })}`), 400, 'INVALID_AFTER_SEQ');
    expectError(await deviceA.get(`${API}/worship/logs${query({ order: 'sideways' })}`), 400, 'INVALID_ORDER');
  });

  // ── Sync ────────────────────────────────────────────────────────────────────

  it('sync: push reports a status per item and one invalid item does not abort the batch', async () => {
    requireSession(deviceA, 'device A');

    expectError(await visitor().post(`${API}/sync/push`, { changes: [] }), 401, 'NO_SESSION');

    const existing = await pullAll();
    assert.ok(existing.some((r) => r['log_date'] === DAY_1), 'precondition: the worship tests wrote DAY_1');
    const base = Math.max(0, ...existing.map((r) => Number(r['server_seq'])));

    const day4Payload = { b: 2, from: 'push' };
    const res = await deviceA.post(`${API}/sync/push`, {
      changes: [
        { log_date: DAY_3, payload: { a: 1 } },
        { log_date: '2026-02-30', payload: { never: 'stored' } },
        { log_date: DAY_1, payload: { updated: 'by push' } },
        { log_date: DAY_4, payload: day4Payload, idempotency_key: idempotencyKey2 },
        'not-an-object',
        { log_date: DAY_2, payload: ['not', 'an', 'object'] },
      ],
    });
    expectStatus(res, 200);
    const results = rowsOf(res, 'results');
    assert.equal(results.length, 6, 'one result per submitted change, in order');

    assert.deepEqual(
      results.map((r) => [r['log_date'], r['status']]),
      [
        [DAY_3, 'accepted'],
        ['2026-02-30', 'failed'],
        [DAY_1, 'updated'],
        [DAY_4, 'accepted'],
        ['', 'failed'],
        [DAY_2, 'failed'],
      ]
    );
    assert.equal(Number(results[0]?.['server_seq']), base + 1);
    assert.equal(results[1]?.['error'], 'invalid log_date');
    assert.equal(results[1]?.['server_seq'], undefined);
    assert.equal(Number(results[2]?.['server_seq']), base + 2);
    assert.equal(Number(results[3]?.['server_seq']), base + 3);
    assert.equal(results[4]?.['error'], 'change must be an object');
    assert.equal(results[5]?.['error'], 'payload must be object');
    assert.deepEqual(metaOf(res), { accepted: 2, updated: 1, skipped_duplicate: 0, failed: 3 });

    // The same idempotency_key again: nothing is written, the old sequence is reported.
    const again = await deviceA.post(`${API}/sync/push`, {
      changes: [{ log_date: DAY_4, payload: { b: 'changed' }, idempotency_key: idempotencyKey2 }],
    });
    expectStatus(again, 200);
    const againResults = rowsOf(again, 'results');
    assert.equal(againResults.length, 1);
    assert.equal(againResults[0]?.['log_date'], DAY_4);
    assert.equal(againResults[0]?.['status'], 'skipped_duplicate');
    assert.equal(Number(againResults[0]?.['server_seq']), base + 3);
    assert.deepEqual(metaOf(again), { accepted: 0, updated: 0, skipped_duplicate: 1, failed: 0 });

    const stored = await sql<{ log_date: string; payload: unknown; server_seq: string }>(
      `SELECT log_date, payload, server_seq FROM worship_log WHERE user_id = $1 ORDER BY server_seq`,
      [userId]
    );
    assert.deepEqual(stored.map((r) => r.log_date), [DAY_2, DAY_3, DAY_1, DAY_4]);
    assert.deepEqual(stored[2]?.payload, { updated: 'by push' });
    assert.deepEqual(stored[3]?.payload, day4Payload, 'the duplicate push did not overwrite DAY_4');
    assert.equal(Number(stored[3]?.server_seq), base + 3);

    const empty = await deviceA.post(`${API}/sync/push`, { changes: [] });
    expectStatus(empty, 200);
    assert.deepEqual(empty.json, {
      results: [],
      meta: { accepted: 0, updated: 0, skipped_duplicate: 0, failed: 0 },
    });

    expectError(await deviceA.post(`${API}/sync/push`, {}), 400, 'INVALID_BODY');
    expectError(await deviceA.post(`${API}/sync/push`, { changes: 'nope' }), 400, 'INVALID_BODY');
    const tooMany = Array.from({ length: 51 }, () => ({ log_date: DAY_1, payload: {} }));
    expectError(await deviceA.post(`${API}/sync/push`, { changes: tooMany }), 400, 'BATCH_TOO_LARGE');
  });

  it('sync: pull pages through the log with after_seq / has_more / next_after_seq', async () => {
    requireSession(deviceA, 'device A');

    expectError(await visitor().post(`${API}/sync/pull`, {}), 401, 'NO_SESSION');

    const everything = await pullAll();
    assert.equal(everything.length, 4, 'precondition: the earlier tests left four worship rows');
    const expectedSeqs = everything.map((r) => Number(r['server_seq']));
    assert.deepEqual([...expectedSeqs].sort((a, b) => a - b), expectedSeqs, 'ordered by server_seq ASC');
    assert.equal(new Set(expectedSeqs).size, 4, 'server_seq is unique per user');

    const page1 = await deviceA.post(`${API}/sync/pull`, { after_seq: 0, limit: 3 });
    expectStatus(page1, 200);
    const rows1 = rowsOf(page1, 'data');
    const meta1 = metaOf(page1);
    assert.deepEqual(rows1.map((r) => Number(r['server_seq'])), expectedSeqs.slice(0, 3));
    assert.deepEqual(meta1, { count: 3, has_more: true, next_after_seq: expectedSeqs[2] });
    assert.equal(typeof meta1['next_after_seq'], 'number');

    const page2 = await deviceA.post(`${API}/sync/pull`, { after_seq: meta1['next_after_seq'], limit: 3 });
    expectStatus(page2, 200);
    const rows2 = rowsOf(page2, 'data');
    assert.deepEqual(rows2.map((r) => Number(r['server_seq'])), expectedSeqs.slice(3));
    assert.deepEqual(metaOf(page2), { count: 1, has_more: false, next_after_seq: expectedSeqs[3] });

    const page3 = await deviceA.post(`${API}/sync/pull`, { after_seq: expectedSeqs[3] });
    expectStatus(page3, 200);
    assert.deepEqual(rowsOf(page3, 'data'), []);
    assert.deepEqual(
      metaOf(page3),
      { count: 0, has_more: false, next_after_seq: expectedSeqs[3] },
      'an empty page keeps the cursor where it was'
    );

    const combined = [...rows1, ...rows2];
    assert.deepEqual(combined.map((r) => r['log_date']), [DAY_2, DAY_3, DAY_1, DAY_4]);
    for (const row of combined) {
      assert.deepEqual(
        Object.keys(row).sort(),
        ['created_at', 'id', 'log_date', 'payload', 'server_seq', 'updated_at']
      );
      assert.match(String(row['log_date']), ISO_DATE_RE);
      assert.match(String(row['id']), UUID_RE);
    }
    assert.deepEqual(combined[2]?.['payload'], { updated: 'by push' });

    // A string cursor (BIGINT as text) and a default body are accepted too.
    const stringCursor = await deviceA.post(`${API}/sync/pull`, { after_seq: String(expectedSeqs[2]) });
    expectStatus(stringCursor, 200);
    assert.equal(rowsOf(stringCursor, 'data').length, 1);
    const defaults = await deviceA.post(`${API}/sync/pull`, {});
    expectStatus(defaults, 200);
    assert.equal(rowsOf(defaults, 'data').length, 4);

    for (const afterSeq of ['abc', -1, 1.5]) {
      expectError(await deviceA.post(`${API}/sync/pull`, { after_seq: afterSeq }), 400, 'INVALID_AFTER_SEQ');
    }
  });

  // ── State backup ────────────────────────────────────────────────────────────

  it('state: requires a session and rejects a malformed items envelope with 400', async () => {
    requireSession(deviceA, 'device A');

    expectError(await visitor().get(`${API}/state`), 401, 'NO_SESSION');
    expectError(await visitor().put(`${API}/state`, { items: [{ key: 'a', value: 1 }] }), 401, 'NO_SESSION');

    const duplicate = [{ key: 'same', value: 1 }, { key: 'other', value: 2 }, { key: 'same', value: 3 }];
    const tooMany = Array.from({ length: 101 }, (_, i) => ({ key: `bulk_${i}`, value: i }));
    const envelopes: Array<{ why: string; body: unknown }> = [
      { why: 'items missing', body: {} },
      { why: 'items not an array', body: { items: { key: 'a', value: 1 } } },
      { why: 'items is a string', body: { items: 'a' } },
      { why: 'items empty', body: { items: [] } },
      { why: 'duplicate keys', body: { items: duplicate } },
      { why: 'more than 100 items', body: { items: tooMany } },
      { why: 'body is an array', body: [{ key: 'a', value: 1 }] },
    ];
    for (const { why, body } of envelopes) {
      const res = await deviceA.put(`${API}/state`, body);
      assert.equal(res.status, 400, `${why}: ${describeResult(res)}`);
      expectError(res, 400, 'INVALID_ITEMS');
    }

    assert.equal(await countForUser('user_state', userId), 0, 'a rejected envelope stores nothing');
  });

  it('state: PUT saves every JSON type and GET returns the values exactly', async () => {
    requireSession(deviceA, 'device A');
    assert.equal(await countForUser('user_state', userId), 0, 'precondition: no state stored yet');

    const put = await deviceA.put(`${API}/state`, { items: stateItems(STATE_FIXTURES) });
    expectStatus(put, 200);
    const results = rowsOf(put, 'results');
    assert.deepEqual(
      results,
      STATE_FIXTURES.map((f, i) => ({ key: f.key, status: 'saved', server_seq: i + 1 })),
      'every item is saved and numbered 1..n in submission order'
    );
    const total = STATE_FIXTURES.length;
    assert.deepEqual(metaOf(put), { saved: total, unchanged: 0, deleted: 0, rejected: 0, last_seq: total });

    const get = await deviceA.get(`${API}/state${query({ limit: 200 })}`);
    expectStatus(get, 200);
    const rows = rowsOf(get, 'data');
    assert.deepEqual(metaOf(get), { count: total, has_more: false, next_after_seq: total });
    assert.equal(rows.length, total);

    rows.forEach((row, i) => {
      const fixture = STATE_FIXTURES[i] as StateFixture;
      assert.deepEqual(
        Object.keys(row).sort(),
        ['client_updated_at', 'deleted', 'key', 'server_seq', 'updated_at', 'value'],
        `row ${i} has exactly the contract fields`
      );
      assert.equal(row['key'], fixture.key);
      assert.strictEqual(row['server_seq'], i + 1, 'server_seq is a JSON number');
      assert.strictEqual(row['deleted'], false);
      assert.deepStrictEqual(row['value'], fixture.value, `value of "${fixture.key}" must round-trip exactly`);
      assert.strictEqual(typeof row['value'], typeof fixture.value, `type of "${fixture.key}" is preserved`);
      assert.strictEqual(row['client_updated_at'], fixture.expectedClientUpdatedAt ?? null);
      assert.match(String(row['updated_at']), ISO_INSTANT_RE);
    });
  });

  it('state: an identical PUT is "unchanged" and does not bump the sequence', async () => {
    requireSession(deviceA, 'device A');
    const total = STATE_FIXTURES.length;
    const beforeRows = await sql<{ key: string; server_seq: string; updated_at: Date }>(
      `SELECT key, server_seq, updated_at FROM user_state WHERE user_id = $1 ORDER BY server_seq`,
      [userId]
    );
    assert.equal(beforeRows.length, total, 'precondition: the fixtures are stored');

    // Same values, but every object is serialised with its keys in reverse
    // order: equality must be structural, not textual.
    const reordered = STATE_FIXTURES.map((f) => ({ key: f.key, value: reverseKeys(f.value) }));
    assert.notEqual(JSON.stringify(reordered[0]?.value), JSON.stringify(STATE_FIXTURES[0]?.value));

    for (const items of [stateItems(STATE_FIXTURES), reordered]) {
      const res = await deviceA.put(`${API}/state`, { items });
      expectStatus(res, 200);
      assert.deepEqual(
        rowsOf(res, 'results'),
        STATE_FIXTURES.map((f, i) => ({ key: f.key, status: 'unchanged', server_seq: i + 1 }))
      );
      assert.deepEqual(metaOf(res), { saved: 0, unchanged: total, deleted: 0, rejected: 0, last_seq: total });
    }

    const afterRows = await sql<{ key: string; server_seq: string; updated_at: Date }>(
      `SELECT key, server_seq, updated_at FROM user_state WHERE user_id = $1 ORDER BY server_seq`,
      [userId]
    );
    assert.deepEqual(afterRows, beforeRows, 'no row was rewritten');

    const delta = await deviceA.get(`${API}/state${query({ after_seq: total })}`);
    expectStatus(delta, 200);
    assert.deepEqual(rowsOf(delta, 'data'), []);
    assert.deepEqual(metaOf(delta), { count: 0, has_more: false, next_after_seq: total });
  });

  it('state: a changed value is "saved" with a higher sequence', async () => {
    requireSession(deviceA, 'device A');
    const total = STATE_FIXTURES.length;

    const res = await deviceA.put(`${API}/state`, {
      items: [
        { key: 'it_int', value: 43 },
        { key: 'zad_v2', value: NESTED_STATE },
        { key: 'it_true', value: 'true' }, // boolean -> string is a change
        { key: 'it_new', value: { created: 'later' } },
      ],
    });
    expectStatus(res, 200);
    assert.deepEqual(rowsOf(res, 'results'), [
      { key: 'it_int', status: 'saved', server_seq: total + 1 },
      { key: 'zad_v2', status: 'unchanged', server_seq: 1 },
      { key: 'it_true', status: 'saved', server_seq: total + 2 },
      { key: 'it_new', status: 'saved', server_seq: total + 3 },
    ]);
    assert.deepEqual(metaOf(res), { saved: 3, unchanged: 1, deleted: 0, rejected: 0, last_seq: total + 3 });

    const delta = await deviceA.get(`${API}/state${query({ after_seq: total })}`);
    expectStatus(delta, 200);
    assert.deepEqual(
      rowsOf(delta, 'data').map((r) => [r['key'], r['value'], r['server_seq'], r['deleted']]),
      [
        ['it_int', 43, total + 1, false],
        ['it_true', 'true', total + 2, false],
        ['it_new', { created: 'later' }, total + 3, false],
      ]
    );
    assert.deepEqual(metaOf(delta), { count: 3, has_more: false, next_after_seq: total + 3 });

    // Restore the boolean so later tests see the fixture value again.
    const restore = await deviceA.put(`${API}/state`, { items: [{ key: 'it_true', value: true }] });
    expectStatus(restore, 200);
    assert.deepEqual(rowsOf(restore, 'results'), [{ key: 'it_true', status: 'saved', server_seq: total + 4 }]);
  });

  it('state: invalid items are rejected one by one while the others are stored', async () => {
    requireSession(deviceA, 'device A');
    const lastSeq = Number(
      (await sql<{ m: string }>(`SELECT COALESCE(MAX(server_seq), 0)::text AS m FROM user_state WHERE user_id = $1`, [userId]))[0]?.m
    );

    const res = await deviceA.put(`${API}/state`, {
      items: [
        { key: '9starts_with_digit', value: 1 },
        { key: 'has space', value: 1 },
        { key: '', value: 1 },
        { key: 'y'.repeat(65), value: 1 },
        { key: 'مفتاح', value: 1 },
        { key: 123, value: 1 },
        'not-an-object',
        { key: 'it_no_value' },
        { key: 'it_bad_deleted', value: 1, deleted: 'yes' },
        { key: 'it_too_large', value: 'x'.repeat(513 * 1024) },
        { key: 'it_after_bad', value: 'still stored' },
      ],
    });
    expectStatus(res, 200);
    assert.deepEqual(rowsOf(res, 'results'), [
      { key: '9starts_with_digit', status: 'rejected', error: 'INVALID_KEY' },
      { key: 'has space', status: 'rejected', error: 'INVALID_KEY' },
      { key: '', status: 'rejected', error: 'INVALID_KEY' },
      { key: 'y'.repeat(64), status: 'rejected', error: 'INVALID_KEY' },
      { key: 'مفتاح', status: 'rejected', error: 'INVALID_KEY' },
      { key: '', status: 'rejected', error: 'INVALID_KEY' },
      { key: '', status: 'rejected', error: 'INVALID_ITEM' },
      { key: 'it_no_value', status: 'rejected', error: 'INVALID_ITEM' },
      { key: 'it_bad_deleted', status: 'rejected', error: 'INVALID_ITEM' },
      { key: 'it_too_large', status: 'rejected', error: 'VALUE_TOO_LARGE' },
      { key: 'it_after_bad', status: 'saved', server_seq: lastSeq + 1 },
    ]);
    assert.deepEqual(metaOf(res), { saved: 1, unchanged: 0, deleted: 0, rejected: 10, last_seq: lastSeq + 1 });

    const stored = await sql<{ key: string }>(
      `SELECT key FROM user_state WHERE user_id = $1 AND server_seq > $2`,
      [userId, lastSeq]
    );
    assert.deepEqual(stored.map((r) => r.key), ['it_after_bad'], 'only the valid item reached the table');

    // A batch made only of invalid items is still a 200 with nothing written.
    const onlyBad = await deviceA.put(`${API}/state`, { items: [{ key: 'bad key', value: 1 }] });
    expectStatus(onlyBad, 200);
    assert.deepEqual(metaOf(onlyBad), { saved: 0, unchanged: 0, deleted: 0, rejected: 1, last_seq: lastSeq + 1 });
  });

  it('state: deleted:true stores a tombstone with a new sequence', async () => {
    requireSession(deviceA, 'device A');
    const lastSeq = Number(
      (await sql<{ m: string }>(`SELECT COALESCE(MAX(server_seq), 0)::text AS m FROM user_state WHERE user_id = $1`, [userId]))[0]?.m
    );

    const res = await deviceA.put(`${API}/state`, {
      items: [{ key: 'it_string', deleted: true, client_updated_at: '2026-03-05T00:00:00.000Z' }],
    });
    expectStatus(res, 200);
    assert.deepEqual(rowsOf(res, 'results'), [{ key: 'it_string', status: 'deleted', server_seq: lastSeq + 1 }]);
    assert.deepEqual(metaOf(res), { saved: 0, unchanged: 0, deleted: 1, rejected: 0, last_seq: lastSeq + 1 });

    const stored = await sql<{ value: unknown; deleted: boolean; server_seq: string }>(
      `SELECT value, deleted, server_seq FROM user_state WHERE user_id = $1 AND key = 'it_string'`,
      [userId]
    );
    assert.deepEqual(stored, [{ value: null, deleted: true, server_seq: String(lastSeq + 1) }]);

    const get = await deviceA.get(`${API}/state${query({ keys: 'it_string' })}`);
    expectStatus(get, 200);
    const rows = rowsOf(get, 'data');
    assert.equal(rows.length, 1);
    assert.strictEqual(rows[0]?.['value'], null);
    assert.strictEqual(rows[0]?.['deleted'], true);
    assert.strictEqual(rows[0]?.['server_seq'], lastSeq + 1);
    assert.strictEqual(rows[0]?.['client_updated_at'], '2026-03-05T00:00:00.000Z');

    // A delta pull from before the delete sees the tombstone.
    const delta = await deviceA.get(`${API}/state${query({ after_seq: lastSeq })}`);
    expectStatus(delta, 200);
    assert.deepEqual(rowsOf(delta, 'data').map((r) => [r['key'], r['deleted']]), [['it_string', true]]);

    // Deleting again is idempotent: same sequence, nothing written.
    const again = await deviceA.put(`${API}/state`, { items: [{ key: 'it_string', deleted: true }] });
    expectStatus(again, 200);
    assert.deepEqual(rowsOf(again, 'results'), [{ key: 'it_string', status: 'deleted', server_seq: lastSeq + 1 }]);
    assert.deepEqual(metaOf(again), { saved: 0, unchanged: 0, deleted: 1, rejected: 0, last_seq: lastSeq + 1 });

    // Writing the key again brings it back with the next sequence.
    const revive = await deviceA.put(`${API}/state`, { items: [{ key: 'it_string', value: 'back again' }] });
    expectStatus(revive, 200);
    assert.deepEqual(rowsOf(revive, 'results'), [{ key: 'it_string', status: 'saved', server_seq: lastSeq + 2 }]);
    const revived = await deviceA.get(`${API}/state${query({ keys: 'it_string' })}`);
    expectStatus(revived, 200);
    assert.deepEqual(
      rowsOf(revived, 'data').map((r) => [r['key'], r['value'], r['deleted'], r['server_seq']]),
      [['it_string', 'back again', false, lastSeq + 2]]
    );

    // A second tombstone stays in place for the paging test below.
    const second = await deviceA.put(`${API}/state`, { items: [{ key: 'it_json_string', deleted: true }] });
    expectStatus(second, 200);
    assert.deepEqual(rowsOf(second, 'results'), [
      { key: 'it_json_string', status: 'deleted', server_seq: lastSeq + 3 },
    ]);
  });

  it('state: GET pages with after_seq and filters with keys', async () => {
    requireSession(deviceA, 'device A');

    const expected = await sql<{ key: string; server_seq: string; deleted: boolean }>(
      `SELECT key, server_seq, deleted FROM user_state WHERE user_id = $1 ORDER BY server_seq`,
      [userId]
    );
    assert.ok(expected.length > 8, 'precondition: enough rows for several pages');
    assert.ok(expected.some((r) => r.deleted), 'precondition: at least one tombstone');

    const walked = await walkState(4);
    assert.deepEqual(
      walked.map((r) => [r['key'], r['server_seq'], r['deleted']]),
      expected.map((r) => [r.key, Number(r.server_seq), r.deleted]),
      'paging returns every row exactly once, ordered by server_seq'
    );
    for (const row of walked) {
      if (row['deleted'] === true) assert.strictEqual(row['value'], null, 'a tombstone carries value null');
    }

    // First page by hand: full page, has_more, cursor = last row.
    const firstPage = await deviceA.get(`${API}/state${query({ after_seq: 0, limit: 4 })}`);
    expectStatus(firstPage, 200);
    const firstRows = rowsOf(firstPage, 'data');
    assert.equal(firstRows.length, 4);
    assert.deepEqual(metaOf(firstPage), { count: 4, has_more: true, next_after_seq: firstRows[3]?.['server_seq'] });

    // Past the end: empty page, cursor unchanged.
    const maxSeq = Number(expected[expected.length - 1]?.server_seq);
    const pastEnd = await deviceA.get(`${API}/state${query({ after_seq: maxSeq + 50 })}`);
    expectStatus(pastEnd, 200);
    assert.deepEqual(pastEnd.json, { data: [], meta: { count: 0, has_more: false, next_after_seq: maxSeq + 50 } });

    // keys filter (order of the list does not matter; unknown keys match nothing).
    const filtered = await deviceA.get(`${API}/state${query({ keys: 'it_null,zad_v2,it_never_written' })}`);
    expectStatus(filtered, 200);
    const filteredRows = rowsOf(filtered, 'data');
    assert.deepEqual(filteredRows.map((r) => r['key']), ['zad_v2', 'it_null'], 'ordered by server_seq');
    assert.deepStrictEqual(filteredRows[0]?.['value'], NESTED_STATE);
    assert.strictEqual(filteredRows[1]?.['value'], null);
    assert.strictEqual(filteredRows[1]?.['deleted'], false, 'a stored JSON null is not a tombstone');
    assert.deepEqual(metaOf(filtered), {
      count: 2,
      has_more: false,
      next_after_seq: filteredRows[1]?.['server_seq'],
    });

    // keys + after_seq + limit combine.
    const zadSeq = Number(filteredRows[0]?.['server_seq']);
    const filteredAfter = await deviceA.get(
      `${API}/state${query({ keys: 'it_null,zad_v2', after_seq: zadSeq })}`
    );
    expectStatus(filteredAfter, 200);
    assert.deepEqual(rowsOf(filteredAfter, 'data').map((r) => r['key']), ['it_null']);

    const filteredPaged = await walkState(1, { keys: 'zad_v2,it_null,a' });
    assert.deepEqual(filteredPaged.map((r) => r['key']).sort(), ['a', 'it_null', 'zad_v2']);

    // limit is clamped, never an error.
    const clampedLow = await deviceA.get(`${API}/state${query({ limit: 0 })}`);
    expectStatus(clampedLow, 200);
    assert.equal(rowsOf(clampedLow, 'data').length, 1);
    const clampedHigh = await deviceA.get(`${API}/state${query({ limit: 100000 })}`);
    expectStatus(clampedHigh, 200);
    assert.equal(rowsOf(clampedHigh, 'data').length, expected.length);

    expectError(await deviceA.get(`${API}/state${query({ after_seq: 'abc' })}`), 400, 'INVALID_AFTER_SEQ');
    expectError(await deviceA.get(`${API}/state${query({ after_seq: -1 })}`), 400, 'INVALID_AFTER_SEQ');
    expectError(await deviceA.get(`${API}/state${query({ keys: 'ok,bad key' })}`), 400, 'INVALID_KEYS');
  });

  it('state: the live-key quota rejects only the items that exceed it', async () => {
    requireSession(deviceA, 'device A');

    const usage = await sql<{ live: number; max_seq: string }>(
      `SELECT (COUNT(*) FILTER (WHERE NOT deleted))::int AS live,
              COALESCE(MAX(server_seq), 0)::text AS max_seq
       FROM user_state WHERE user_id = $1`,
      [userId]
    );
    const live = usage[0]?.live ?? 0;
    let lastSeq = Number(usage[0]?.max_seq);
    const room = STATE_MAX_LIVE_KEYS - live;
    assert.ok(room > 0 && room < STATE_MAX_LIVE_KEYS, `precondition: 0 < room (${room}) < ${STATE_MAX_LIVE_KEYS}`);

    // room + 2 new keys: the last two do not fit.
    const newKeys = Array.from({ length: room + 2 }, (_, i) => `quota_${String(i).padStart(3, '0')}`);
    const statuses: string[] = [];
    for (let offset = 0; offset < newKeys.length; offset += 100) {
      const batch = newKeys.slice(offset, offset + 100);
      const isLastBatch = offset + 100 >= newKeys.length;
      const items: Json[] = batch.map((key) => ({ key, value: { n: key } }));
      // An update of an existing key and a delete are sent AFTER the rejected
      // items: neither needs a new slot, so both must still go through.
      if (isLastBatch) {
        items.push({ key: 'it_int', value: 'updated at the quota limit' });
        items.push({ key: 'it_zero', deleted: true });
      }
      const res = await deviceA.put(`${API}/state`, { items });
      expectStatus(res, 200);
      const results = rowsOf(res, 'results');
      assert.equal(results.length, items.length);
      for (const result of results.slice(0, batch.length)) {
        statuses.push(String(result['status']));
        if (result['status'] === 'saved') {
          lastSeq += 1;
          assert.equal(result['server_seq'], lastSeq);
        } else {
          assert.deepEqual(result, { key: result['key'], status: 'rejected', error: 'QUOTA_EXCEEDED' });
        }
      }
      if (isLastBatch) {
        assert.deepEqual(results.slice(batch.length), [
          { key: 'it_int', status: 'saved', server_seq: lastSeq + 1 },
          { key: 'it_zero', status: 'deleted', server_seq: lastSeq + 2 },
        ]);
        assert.equal(metaOf(res)['last_seq'], lastSeq + 2);
        assert.equal(metaOf(res)['rejected'], 2);
      }
    }
    assert.deepEqual(
      statuses,
      [...Array.from({ length: room }, () => 'saved'), 'rejected', 'rejected'],
      'exactly the items beyond the 300th live key are rejected'
    );

    const after = await sql<{ live: number }>(
      `SELECT (COUNT(*) FILTER (WHERE NOT deleted))::int AS live FROM user_state WHERE user_id = $1`,
      [userId]
    );
    // 300 after the new keys, minus the one deleted in the last batch.
    assert.equal(after[0]?.live, STATE_MAX_LIVE_KEYS - 1);
  });

  // ── Reports ─────────────────────────────────────────────────────────────────

  it('reports: invalid forms answer 422 VALIDATION_ERROR', async () => {
    const cases: Array<{ field: string; body: unknown }> = [
      { field: 'message', body: {} },
      { field: 'message', body: { message: '   \n  ' } },
      { field: 'message', body: { message: 42 } },
      { field: 'message', body: { message: 'x'.repeat(5001) } },
      { field: 'kind', body: { message: 'ok', kind: 'k'.repeat(33) } },
      { field: 'page', body: { message: 'ok', page: 'p'.repeat(301) } },
      { field: 'contact', body: { message: 'ok', contact: 'c'.repeat(201) } },
      { field: 'appVersion', body: { message: 'ok', appVersion: 'v'.repeat(33) } },
      { field: 'details', body: { message: 'ok', details: ['not', 'an', 'object'] } },
      { field: 'details', body: { message: 'ok', details: { blob: 'x'.repeat(9 * 1024) } } },
      { field: 'body', body: ['not', 'an', 'object'] },
    ];
    for (const { field, body } of cases) {
      const res = await visitor().post(`${API}/reports`, body);
      const error = expectError(res, 422, 'VALIDATION_ERROR');
      assert.equal(error['field'], field, describeResult(res));
    }
  });

  it('reports: 201 anonymous and 201 linked to the session user', async () => {
    requireSession(deviceA, 'device A');
    const { hashKey } = app();

    interface ReportRow {
      user_id: string | null;
      kind: string;
      message: string;
      page: string | null;
      contact: string | null;
      details: unknown;
      user_agent: string | null;
      app_version: string | null;
      ip_hash: string | null;
      status: string;
    }
    const load = async (id: string): Promise<ReportRow> => {
      const rows = await sql<ReportRow>(
        `SELECT user_id, kind, message, page, contact, details, user_agent, app_version, ip_hash, status
         FROM reports WHERE id = $1`,
        [id]
      );
      assert.equal(rows.length, 1, `report ${id} must be stored`);
      return rows[0] as ReportRow;
    };

    // Anonymous, every optional field set.
    const details = { typeLabel: 'اختبار', sysInfo: { lang: 'ar', online: true }, list: [1, 2, 3] };
    const anonymous = await visitor().post(`${API}/reports`, {
      message: `  [integration ${RUN_ID}] تقرير تجريبي\r\nسطر ثانٍ  `,
      kind: 'it-test',
      page: '/report.html',
      contact: 'reporter@zad-test.invalid',
      details,
      appVersion: '9.9.9-it',
    });
    const anonymousBody = expectStatus(anonymous, 201);
    assert.equal(anonymousBody['status'], 'ok');
    assert.match(String(anonymousBody['id']), UUID_RE);
    assert.deepEqual(Object.keys(anonymousBody).sort(), ['id', 'status'], 'the stored report is not echoed');
    reportIds.push(String(anonymousBody['id']));

    const anonymousRow = await load(String(anonymousBody['id']));
    assert.equal(anonymousRow.user_id, null, 'no cookie -> anonymous report');
    assert.equal(anonymousRow.kind, 'it-test');
    assert.equal(anonymousRow.message, `[integration ${RUN_ID}] تقرير تجريبي\nسطر ثانٍ`);
    assert.equal(anonymousRow.page, '/report.html');
    assert.equal(anonymousRow.contact, 'reporter@zad-test.invalid');
    assert.deepEqual(anonymousRow.details, details);
    assert.equal(anonymousRow.app_version, '9.9.9-it');
    assert.equal(anonymousRow.user_agent, 'zad-integration-test');
    assert.equal(anonymousRow.status, 'new');
    assert.equal(anonymousRow.ip_hash, hashKey(IP_DEVICE_A), 'only a hash of the client address is stored');
    assert.notEqual(anonymousRow.ip_hash, IP_DEVICE_A);

    // With a valid session cookie: linked to the user, defaults applied.
    const linked = await deviceA.post(`${API}/reports`, { message: `[integration ${RUN_ID}] with session` });
    const linkedBody = expectStatus(linked, 201);
    assert.equal(linkedBody['status'], 'ok');
    reportIds.push(String(linkedBody['id']));

    const linkedRow = await load(String(linkedBody['id']));
    assert.equal(linkedRow.user_id, userId, 'a valid session attaches user_id');
    assert.equal(linkedRow.kind, 'problem', 'default kind');
    assert.equal(linkedRow.page, null);
    assert.equal(linkedRow.contact, null);
    assert.deepEqual(linkedRow.details, {});
    assert.equal(linkedRow.app_version, null);

    // A dead / forged cookie never blocks a report: it is stored anonymously.
    const forged = visitor().useSessionToken(randomBytes(32).toString('hex'));
    const forgedRes = await forged.post(`${API}/reports`, { message: `[integration ${RUN_ID}] forged cookie` });
    const forgedBody = expectStatus(forgedRes, 201);
    reportIds.push(String(forgedBody['id']));
    assert.equal((await load(String(forgedBody['id']))).user_id, null);
  });

  // ── Auth: change password / logout-all ──────────────────────────────────────

  it('auth: change-password keeps this session, revokes the others and replaces the password', async () => {
    requireSession(deviceA, 'device A');
    const path = `${API}/auth/change-password`;

    // A second device signs in.
    const loginB = await deviceB.post(`${API}/auth/login`, { email: MAIN_EMAIL, password: currentPassword });
    expectStatus(loginB, 200);
    expectStatus(await deviceB.get(`${API}/auth/me`), 200);

    expectError(
      await visitor().post(path, { currentPassword, newPassword: PASSWORD_CHANGED }),
      401,
      'NO_SESSION'
    );

    const invalid: unknown[] = [
      {},
      { currentPassword },
      { currentPassword, newPassword: 'short' },
      { currentPassword, newPassword: 'x'.repeat(257) },
      { currentPassword, newPassword: currentPassword },
    ];
    for (const body of invalid) {
      const res = await deviceA.post(path, body);
      const error = expectError(res, 422, 'VALIDATION_ERROR');
      assert.equal(asObject(res.json, 'body')['detail'], error['message']);
    }

    const wrong = await deviceA.post(path, { currentPassword: PASSWORD_WRONG, newPassword: PASSWORD_CHANGED });
    expectError(wrong, 401, 'INVALID_CREDENTIALS');
    // A wrong current password is not a lost session: both devices stay signed in.
    expectStatus(await deviceA.get(`${API}/auth/me`), 200);
    expectStatus(await deviceB.get(`${API}/auth/me`), 200);

    const changed = await deviceA.post(path, { currentPassword, newPassword: PASSWORD_CHANGED });
    assert.deepEqual(expectStatus(changed, 200), { status: 'ok' });
    const previousPassword = currentPassword;
    currentPassword = PASSWORD_CHANGED;

    // Current session kept, the other one revoked.
    expectStatus(await deviceA.get(`${API}/auth/me`), 200);
    expectError(await deviceB.get(`${API}/auth/me`), 401, 'SESSION_INVALID');
    const active = await sql<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM sessions WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > now()`,
      [userId]
    );
    assert.equal(active[0]?.n, 1, 'exactly the session that changed the password survives');

    // The old password stops working, the new one works.
    const oldLogin = await deviceB.post(`${API}/auth/login`, { email: MAIN_EMAIL, password: previousPassword });
    expectError(oldLogin, 401, 'INVALID_CREDENTIALS');
    const newLogin = await deviceB.post(`${API}/auth/login`, { email: MAIN_EMAIL, password: currentPassword });
    assert.deepEqual(expectStatus(newLogin, 200), { status: 'ok', userId, email: MAIN_EMAIL });
    expectStatus(await deviceB.get(`${API}/auth/me`), 200);

    const hash = (await sql<{ password_hash: string }>(
      `SELECT password_hash FROM users_auth WHERE user_id = $1`,
      [userId]
    ))[0]?.password_hash ?? '';
    assert.ok(hash.startsWith('$argon2id$'));
    assert.ok(!hash.includes(PASSWORD_CHANGED));
  });

  it('auth: logout-all revokes every session of the user', async () => {
    requireSession(deviceA, 'device A');
    requireSession(deviceB, 'device B');

    expectError(await visitor().post(`${API}/auth/logout-all`), 401, 'NO_SESSION');

    const tokenA = deviceA.sessionToken() as string;
    const tokenB = deviceB.sessionToken() as string;
    const activeBefore = (await sql<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM sessions WHERE user_id = $1 AND revoked_at IS NULL`,
      [userId]
    ))[0]?.n ?? 0;
    assert.ok(activeBefore >= 2, 'precondition: both devices hold an active session');

    const res = await deviceA.post(`${API}/auth/logout-all`);
    assert.deepEqual(expectStatus(res, 200), { status: 'ok', revoked: activeBefore });
    assert.equal(deviceA.hasSession(), false, 'logout-all clears the cookie of the calling device');

    for (const token of [tokenA, tokenB]) {
      const replay = visitor().useSessionToken(token);
      expectError(await replay.get(`${API}/auth/me`), 401, 'SESSION_INVALID');
    }
    const activeAfter = await sql<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM sessions WHERE user_id = $1 AND revoked_at IS NULL`,
      [userId]
    );
    assert.equal(activeAfter[0]?.n, 0);

    // Sign device A in again for the remaining tests.
    const login = await deviceA.post(`${API}/auth/login`, { email: MAIN_EMAIL, password: currentPassword });
    expectStatus(login, 200);
    assert.ok(deviceA.hasSession());
  });

  // ── Maintenance ─────────────────────────────────────────────────────────────

  it('maintenance: cleanup needs the cron secret and purges expired rows', async () => {
    requireSession(deviceA, 'device A');
    const path = `${API}/maintenance/cleanup`;

    const noHeader = await visitor().post(path);
    expectError(noHeader, 401, 'UNAUTHORIZED');
    assert.equal(header(noHeader, 'www-authenticate'), 'Bearer');
    expectError(await visitor().post(path, undefined, { authorization: 'Bearer wrong-token' }), 401, 'UNAUTHORIZED');
    expectError(await visitor().get(path, { authorization: `Basic ${CRON_SECRET_VALUE}` }), 401, 'UNAUTHORIZED');
    expectError(
      await visitor().get(path, { authorization: `Bearer ${CRON_SECRET_VALUE}x` }),
      401,
      'UNAUTHORIZED'
    );

    // Plant one expired row in two of the purged tables.
    const expiredKey = `it-${RUN_ID}-expired`;
    await sql(
      `INSERT INTO rate_limits (bucket, window_start, hits, expires_at)
       VALUES ($1, now() - interval '3 hours', 1, now() - interval '1 hour')`,
      [plantedRateLimitBucket]
    );
    await sql(
      `INSERT INTO idempotency_keys (key, user_id, status, body, expires_at)
       VALUES ($1, $2, 200, '{}'::jsonb, now() - interval '1 hour')`,
      [expiredKey, userId]
    );

    const res = await visitor().post(path, undefined, { authorization: `Bearer ${CRON_SECRET_VALUE}` });
    const body = expectStatus(res, 200);
    assert.equal(body['status'], 'ok');
    assert.equal(body['errors'], undefined);
    assert.match(String(body['ts']), ISO_INSTANT_RE);
    const deleted = asObject(body['deleted'], 'deleted');
    assert.deepEqual(
      Object.keys(deleted).sort(),
      ['idempotency_keys', 'login_events', 'rate_limits', 'reports', 'sessions']
    );
    for (const [table, count] of Object.entries(deleted)) {
      assert.ok(Number.isInteger(count) && (count as number) >= 0, `deleted.${table} must be a count, got ${String(count)}`);
    }
    assert.ok((deleted['rate_limits'] as number) >= 1, 'the planted expired rate-limit row was purged');
    assert.ok((deleted['idempotency_keys'] as number) >= 1, 'the planted expired idempotency key was purged');

    assert.equal((await sql(`SELECT 1 FROM rate_limits WHERE bucket = $1`, [plantedRateLimitBucket])).length, 0);
    const keys = await sql<{ key: string }>(
      `SELECT key FROM idempotency_keys WHERE user_id = $1`,
      [userId]
    );
    assert.deepEqual(
      keys.map((k) => k.key).sort(),
      [idempotencyKey1, idempotencyKey2].sort(),
      'live idempotency keys survive, the expired one is gone'
    );
    // Live data is untouched: the session still works.
    expectStatus(await deviceA.get(`${API}/auth/me`), 200);

    // Vercel Cron calls the endpoint with GET.
    const viaGet = await visitor().get(path, { authorization: `Bearer ${CRON_SECRET_VALUE}` });
    assert.equal(expectStatus(viaGet, 200)['status'], 'ok');
  });

  // ── AI ──────────────────────────────────────────────────────────────────────

  it('ai: without GROQ_API_KEY the route answers 503 with a plain string error', async () => {
    const res = await visitor().post('/api/gemini', {
      messages: [{ role: 'user', content: 'السلام عليكم' }],
    });
    const body = expectStatus(res, 503);
    assert.equal(typeof body['error'], 'string', 'the frontend reads data.text || data.error');
    assert.ok((body['error'] as string).trim() !== '');
    assert.equal(body['text'], undefined);
    assert.match(header(res, 'content-type') ?? '', /application\/json/);
  });

  // ── Rate limiting ───────────────────────────────────────────────────────────

  it('rate limit: repeated failed logins for one e-mail end in 429 with Retry-After', { timeout: 180_000 }, async () => {
    // The limiter uses fixed windows aligned to the database clock. Do not
    // start a burst that could straddle a window boundary.
    const clock = await sql<{ seconds_left: number }>(
      `SELECT ($1::int - (floor(extract(epoch FROM now()))::bigint % $1::int))::int AS seconds_left`,
      [LOGIN_WINDOW_SEC]
    );
    const secondsLeft = clock[0]?.seconds_left ?? LOGIN_WINDOW_SEC;
    if (secondsLeft < 45) await sleep((secondsLeft + 1) * 1000);

    const hammer = new Device(IP_HAMMER);
    const attempt = (): Promise<HttpResult> =>
      hammer.post(`${API}/auth/login`, { email: RATE_LIMIT_EMAIL, password: PASSWORD_WRONG });

    for (let n = 1; n <= LOGIN_LIMIT_PER_EMAIL; n++) {
      const res = await attempt();
      expectError(res, 401, 'INVALID_CREDENTIALS');
      assert.equal(header(res, 'ratelimit-limit'), String(LOGIN_LIMIT_PER_EMAIL), `attempt ${n}`);
      assert.equal(header(res, 'ratelimit-remaining'), String(LOGIN_LIMIT_PER_EMAIL - n), `attempt ${n}`);
    }

    const blocked = await attempt(); // attempt limit + 1
    const error = expectError(blocked, 429, 'RATE_LIMITED');
    const retryAfter = Number(header(blocked, 'retry-after'));
    assert.ok(
      Number.isInteger(retryAfter) && retryAfter >= 1 && retryAfter <= LOGIN_WINDOW_SEC,
      `Retry-After must be 1..${LOGIN_WINDOW_SEC} seconds, got ${header(blocked, 'retry-after')}`
    );
    assert.equal(error['retryAfterSec'], retryAfter);
    assert.equal(header(blocked, 'ratelimit-remaining'), '0');
    assert.equal(sessionCookieLine(blocked), undefined);

    // Still blocked on the next try, and the limiter stopped the request
    // before the handler: no further login event was recorded.
    expectError(await attempt(), 429, 'RATE_LIMITED');
    const events = await sql<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM login_events WHERE LOWER(email_attempted) = $1`,
      [RATE_LIMIT_EMAIL]
    );
    assert.equal(events[0]?.n, LOGIN_LIMIT_PER_EMAIL);

    // The bucket is per e-mail: the main account is not locked out.
    if (userId !== '' && !accountDeleted) {
      const other = await hammer.post(`${API}/auth/login`, { email: MAIN_EMAIL, password: PASSWORD_WRONG });
      expectError(other, 401, 'INVALID_CREDENTIALS');
    }
  });

  // ── Auth: account deletion ──────────────────────────────────────────────────

  it('auth: DELETE account removes the user and everything that belongs to it', async () => {
    requireSession(deviceA, 'device A');
    const path = `${API}/auth/account`;

    // There is real data to remove.
    for (const table of ['users', 'users_auth', 'sessions', 'worship_log', 'user_state'] as const) {
      assert.ok((await countForUser(table, userId)) > 0, `precondition: ${table} holds rows of the user`);
    }

    expectError(await visitor().delete(path, { password: currentPassword }), 401, 'NO_SESSION');
    expectError(await deviceA.delete(path, { password: PASSWORD_WRONG }), 401, 'INVALID_CREDENTIALS');
    expectError(await deviceA.delete(path, {}), 401, 'INVALID_CREDENTIALS');
    expectError(await deviceA.delete(path), 401, 'INVALID_CREDENTIALS');
    // A wrong password deletes nothing and keeps the session.
    expectStatus(await deviceA.get(`${API}/auth/me`), 200);
    assert.equal(await countForUser('users', userId), 1);

    const token = deviceA.sessionToken() as string;
    const res = await deviceA.delete(path, { password: currentPassword });
    assert.deepEqual(expectStatus(res, 200), { status: 'ok' });
    accountDeleted = true;
    assert.equal(deviceA.hasSession(), false, 'the cookie is cleared');

    const replay = visitor().useSessionToken(token);
    expectError(await replay.get(`${API}/auth/me`), 401, 'SESSION_INVALID');
    const login = await deviceA.post(`${API}/auth/login`, { email: MAIN_EMAIL, password: currentPassword });
    expectError(login, 401, 'INVALID_CREDENTIALS');
    assert.equal(deviceA.hasSession(), false);

    for (const table of [
      'users', 'users_auth', 'sessions', 'worship_log', 'user_state', 'sync_cursors', 'idempotency_keys',
    ] as const) {
      assert.equal(await countForUser(table, userId), 0, `${table} must hold no rows of the deleted user`);
    }
    const credentials = await sql(`SELECT 1 FROM users_auth WHERE LOWER(email) = $1`, [MAIN_EMAIL]);
    assert.equal(credentials.length, 0);

    // The audit trail of the account is purged too. Only the failed login made
    // just above (after the deletion) is left, and it is no longer linked.
    const events = await sql<{ user_id: string | null; success: boolean; failure_reason: string | null }>(
      `SELECT user_id, success, failure_reason FROM login_events
       WHERE user_id = $1 OR LOWER(email_attempted) = $2`,
      [userId, MAIN_EMAIL]
    );
    assert.deepEqual(events, [{ user_id: null, success: false, failure_reason: 'user_not_found' }]);

    // Reports survive without the link to the user.
    if (reportIds.length > 0) {
      const reports = await sql<{ user_id: string | null }>(
        `SELECT user_id FROM reports WHERE id = ANY($1::uuid[])`,
        [reportIds]
      );
      assert.equal(reports.length, reportIds.length);
      assert.ok(reports.every((r) => r.user_id === null), 'reports.user_id is set to NULL');
    }
  });
});
