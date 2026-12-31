#!/usr/bin/env node
/**
 * ZAD — smoke test for a DEPLOYED instance (Vercel or self-hosted).
 *
 *   node backend-scripts/smoke_vercel.mjs https://<deployment-url> [options]
 *
 * Exercises the live API over HTTPS with a throwaway account and prints a
 * PASS / FAIL table. Exit code: 0 = every step passed (or was skipped),
 * 1 = at least one step failed, 2 = bad usage.
 *
 * Steps
 *   health/live, health/ready (expects db "ok"), API index, auth guard,
 *   cron guard, register, me, worship write + read, sync push + pull,
 *   state put + get, report, AI route, logout + login, delete account,
 *   login after deletion.
 *
 *   "cron guard" calls GET /api/v1/maintenance/cleanup with no Authorization
 *   header and no cookies. 401 UNAUTHORIZED means CRON_SECRET is set and the
 *   endpoint is closed to strangers (PASS). 503 CRON_NOT_CONFIGURED means the
 *   secret is missing, so the daily cleanup would never run (FAIL: set
 *   CRON_SECRET and redeploy). The secret itself is never needed or sent, and
 *   the cleanup is never executed by this script.
 *
 * Options
 *   --no-ai-chat     Do not send a real chat message to the assistant. The AI
 *                    route is then only probed with an empty conversation
 *                    (400 = configured, 503 = no key), which costs nothing.
 *                    Without this flag ONE real request is sent to Groq when a
 *                    key is configured.
 *   --skip-report    Do not submit a problem report. Without this flag ONE
 *                    permanent row (kind "smoke-test") is written to reports.
 *   --allow-no-cron  Accept a deployment where CRON_SECRET is deliberately not
 *                    set: 503 CRON_NOT_CONFIGURED is then recorded as SKIP
 *                    instead of FAIL. Any other unexpected answer still fails.
 *   --timeout=<ms>   Per-request timeout, 1000..300000 (default 30000).
 *   --json           Print the results as JSON instead of a table.
 *   -h, --help       Show this text.
 *
 * Environment
 *   VERCEL_AUTOMATION_BYPASS_SECRET  Sent as `x-vercel-protection-bypass` so a
 *                    preview deployment behind Vercel Authentication can be
 *                    tested. Never printed.
 *
 * What it leaves behind
 *   - The account (e-mail smoke-<random>@zad-test.invalid, random password) is
 *     deleted through DELETE /api/v1/auth/account. If a step fails half-way the
 *     script still signs in again and deletes it before exiting; if even that
 *     fails, the e-mail is printed so it can be removed by hand.
 *   - The problem report cannot be deleted over HTTP. It is stored with
 *     kind "smoke-test" and a message that says so (use --skip-report to
 *     avoid it). Rate-limit counters expire on their own.
 *   - One failed row in login_events. Deleting the account purges its login
 *     history, but the final "login after deletion" check (and the sign-in
 *     that the clean-up path uses when a step failed) is itself a login
 *     attempt for an address that no longer exists, so the server records it:
 *     the throwaway e-mail, failure reason "user_not_found", and the IP
 *     address and user agent of the machine that ran this script. The daily
 *     cleanup removes it after 90 days (never, if the cron is not configured).
 *
 * No dependencies: Node 24 (global fetch, AbortSignal.timeout).
 */

import { randomBytes } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

// ── Arguments ─────────────────────────────────────────────────────────────────

const USAGE =
  'Usage: node backend-scripts/smoke_vercel.mjs https://<deployment-url> ' +
  '[--no-ai-chat] [--skip-report] [--allow-no-cron] [--timeout=<ms>] [--json]';

function usageError(message) {
  process.stderr.write(`${message}\n${USAGE}\n`);
  process.exit(2);
}

const argv = process.argv.slice(2);
if (argv.includes('-h') || argv.includes('--help')) {
  process.stdout.write(`${USAGE}\n`);
  process.exit(0);
}

const options = { aiChat: true, report: true, allowNoCron: false, timeoutMs: 30_000, json: false };
let baseArg = null;
for (const arg of argv) {
  if (arg === '--no-ai-chat') options.aiChat = false;
  else if (arg === '--skip-report') options.report = false;
  else if (arg === '--allow-no-cron') options.allowNoCron = true;
  else if (arg === '--json') options.json = true;
  else if (arg.startsWith('--timeout=')) {
    const ms = Number(arg.slice('--timeout='.length));
    if (!Number.isInteger(ms) || ms < 1000 || ms > 300_000) {
      usageError('--timeout must be an integer between 1000 and 300000 (milliseconds)');
    }
    options.timeoutMs = ms;
  } else if (arg.startsWith('-')) usageError(`Unknown option: ${arg}`);
  else if (baseArg === null) baseArg = arg;
  else usageError(`Unexpected argument: ${arg}`);
}
if (baseArg === null) usageError('Missing deployment URL.');

function parseBase(raw) {
  let url;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    usageError(`Not a valid URL: ${raw}`);
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.hostname.endsWith('.localhost');
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    usageError('The deployment URL must use https:// (plain http:// is only accepted for localhost).');
  }
  if (url.username !== '' || url.password !== '') usageError('The deployment URL must not contain credentials.');
  return url;
}

const baseUrl = parseBase(baseArg);
const ORIGIN = baseUrl.origin;
const IS_HTTPS = baseUrl.protocol === 'https:';
const BYPASS_SECRET = (process.env.VERCEL_AUTOMATION_BYPASS_SECRET ?? '').trim();

// ── Run data ──────────────────────────────────────────────────────────────────

const RUN_ID = randomBytes(6).toString('hex');
const SESSION_COOKIE = 'zad_sid';
const API = '/api/v1';

const account = {
  email: `smoke-${RUN_ID}@zad-test.invalid`,
  password: `Sm-${randomBytes(15).toString('base64url')}`, // never printed
  userId: null,
  /** A register request was sent: the account may exist even if the call failed */
  attempted: false,
  /** The server confirmed the account exists */
  created: false,
  /** The server confirmed the account is gone */
  deleted: false,
};

function utcDate(offsetDays) {
  return new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);
}
const TODAY = utcDate(0);
const YESTERDAY = utcDate(-1);

const WORSHIP_PAYLOAD = { smoke: true, run: RUN_ID, fajr: true, pages: 2.5, note: 'اختبار النشر' };
const STATE_ITEMS = [
  {
    key: 'smoke_object',
    value: { run: RUN_ID, nested: { list: [1, 'two', null, true], text: 'نص عربي' }, count: 3 },
    client_updated_at: new Date().toISOString(),
  },
  { key: 'smoke_string', value: 'plain "quoted" string \\ with a backslash' },
  { key: 'smoke_null', value: null },
];

// ── HTTP ──────────────────────────────────────────────────────────────────────

const jar = new Map();
/** HTTP status of the most recent response inside the running step */
let lastStatus = null;

function storeCookie(line) {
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
  if (expired) jar.delete(name);
  else jar.set(name, value);
}

/**
 * One request against the deployment. Never throws for an HTTP status; throws
 * only when the request itself fails (DNS, TLS, timeout).
 */
async function call(method, path, { body, cookies = true, timeoutMs = options.timeoutMs } = {}) {
  const headers = { accept: 'application/json', 'user-agent': 'zad-smoke/1.0' };
  if (BYPASS_SECRET !== '') headers['x-vercel-protection-bypass'] = BYPASS_SECRET;
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (cookies && jar.size > 0) {
    headers['cookie'] = [...jar].map(([name, value]) => `${name}=${value}`).join('; ');
  }

  let response;
  try {
    response = await fetch(new URL(path, ORIGIN), {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const name = err instanceof Error ? err.name : '';
    if (name === 'TimeoutError' || name === 'AbortError') {
      throw new CheckError(`${method} ${path}: no answer within ${timeoutMs} ms`);
    }
    const cause = err instanceof Error && err.cause instanceof Error ? ` (${err.cause.message})` : '';
    throw new CheckError(`${method} ${path}: request failed: ${err instanceof Error ? err.message : String(err)}${cause}`);
  }

  const text = await response.text();
  lastStatus = response.status;
  const setCookies = response.headers.getSetCookie();
  for (const line of setCookies) storeCookie(line);

  let json;
  try {
    json = text === '' ? undefined : JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { method, path, status: response.status, headers: response.headers, setCookies, text, json };
}

// ── Checks ────────────────────────────────────────────────────────────────────

class CheckError extends Error {}

function check(condition, message) {
  if (!condition) throw new CheckError(message);
}

function isObject(v) {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Short, single-line description of an unexpected response. */
function describeResponse(res) {
  if (res.status >= 300 && res.status < 400) {
    return `HTTP ${res.status} redirect to ${res.headers.get('location') ?? '?'} — pass the final URL`;
  }
  const type = res.headers.get('content-type') ?? '';
  if (res.status === 401 && type.includes('text/html')) {
    return 'HTTP 401 HTML page — the deployment is behind Vercel Authentication; ' +
      'set VERCEL_AUTOMATION_BYPASS_SECRET or test the production URL';
  }
  const code = isObject(res.json) && isObject(res.json.error) ? res.json.error.code : undefined;
  const plain = isObject(res.json) && typeof res.json.error === 'string' ? res.json.error : undefined;
  const hint = code ?? plain ?? res.text.replace(/\s+/g, ' ').slice(0, 120);
  return `HTTP ${res.status}${hint ? ` ${hint}` : ''}`;
}

function expectStatus(res, status) {
  check(res.status === status, `${res.method} ${res.path}: expected HTTP ${status}, got ${describeResponse(res)}`);
  check(isObject(res.json), `${res.method} ${res.path}: HTTP ${status} but the body is not a JSON object`);
  return res.json;
}

function expectError(res, status, code) {
  const body = expectStatus(res, status);
  check(
    isObject(body.error) && body.error.code === code,
    `${res.method} ${res.path}: expected error code ${code}, got ${describeResponse(res)}`
  );
}

function sessionCookieLine(res) {
  return res.setCookies.find((line) => line.startsWith(`${SESSION_COOKIE}=`));
}

function expectSessionCookie(res) {
  const line = sessionCookieLine(res);
  check(line !== undefined, `${res.method} ${res.path}: no ${SESSION_COOKIE} cookie was set`);
  check(/;\s*HttpOnly/i.test(line), 'the session cookie is not HttpOnly');
  check(/;\s*SameSite=Lax/i.test(line), 'the session cookie is not SameSite=Lax');
  if (IS_HTTPS) check(/;\s*Secure/i.test(line), 'the session cookie is not Secure on an HTTPS deployment');
  check(jar.has(SESSION_COOKIE), 'the session cookie could not be stored');
}

// ── Step runner ───────────────────────────────────────────────────────────────

/** @type {Array<{name: string, result: 'PASS'|'FAIL'|'SKIP', http: number|null, ms: number, detail: string}>} */
const results = [];

class Skip extends Error {}

/**
 * Runs one step. `fn` returns a short detail string, throws CheckError to
 * fail, or throws Skip to be recorded as skipped. Never rethrows.
 */
async function step(name, fn, { needsAccount = false } = {}) {
  if (needsAccount && !account.created) {
    results.push({ name, result: 'SKIP', http: null, ms: 0, detail: 'no account (register failed)' });
    return false;
  }
  if (needsAccount && account.deleted) {
    results.push({ name, result: 'SKIP', http: null, ms: 0, detail: 'account already deleted' });
    return false;
  }
  lastStatus = null;
  const started = performance.now();
  try {
    const detail = await fn();
    results.push({
      name, result: 'PASS', http: lastStatus, ms: Math.round(performance.now() - started), detail: detail ?? '',
    });
    return true;
  } catch (err) {
    const skipped = err instanceof Skip;
    const detail = err instanceof Error ? err.message : String(err);
    results.push({
      name,
      result: skipped ? 'SKIP' : 'FAIL',
      http: lastStatus,
      ms: Math.round(performance.now() - started),
      detail: err instanceof CheckError || skipped ? detail : `unexpected error: ${detail}`,
    });
    return false;
  }
}

// ── Steps ─────────────────────────────────────────────────────────────────────

async function runSteps() {
  await step('health/live', async () => {
    const body = expectStatus(await call('GET', '/health/live', { cookies: false }), 200);
    check(body.status === 'ok' && body.check === 'live', `unexpected body: ${JSON.stringify(body).slice(0, 120)}`);
    return `service ${body.service}`;
  });

  await step('health/ready', async () => {
    const res = await call('GET', '/health/ready', { cookies: false });
    const db = isObject(res.json) ? res.json.db : undefined;
    check(res.status === 200, `expected HTTP 200 with db "ok", got ${describeResponse(res)}${db ? ` (db: ${db})` : ''}`);
    check(isObject(res.json) && res.json.status === 'ok', 'status is not "ok"');
    check(db === 'ok', `db is "${db}", expected "ok" — is DATABASE_URL set for this environment?`);
    return 'db ok';
  });

  await step('api index', async () => {
    const res = await call('GET', API, { cookies: false });
    const body = expectStatus(res, 200);
    check(typeof body.version === 'string', 'version is missing');
    check(Array.isArray(body.endpoints) && body.endpoints.length > 0, 'endpoints list is missing');
    check(res.headers.get('cache-control') === 'no-store', 'API responses must be Cache-Control: no-store');
    return `version ${body.version}, ${body.endpoints.length} endpoints`;
  });

  await step('auth guard', async () => {
    expectError(await call('GET', `${API}/state`, { cookies: false }), 401, 'NO_SESSION');
    expectError(await call('GET', `${API}/auth/me`, { cookies: false }), 401, 'NO_SESSION');
    return 'unauthenticated requests are refused';
  });

  await step('cron guard', async () => {
    // Deliberately sent with no Authorization header and no cookies: the
    // endpoint must refuse the call, and HOW it refuses tells whether
    // CRON_SECRET is set (the router answers 503 before it looks at the token).
    const res = await call('GET', `${API}/maintenance/cleanup`, { cookies: false });
    const code = isObject(res.json) && isObject(res.json.error) ? res.json.error.code : undefined;
    if (res.status === 503 && code === 'CRON_NOT_CONFIGURED') {
      if (options.allowNoCron) {
        throw new Skip('CRON_SECRET is not set — accepted by --allow-no-cron; the daily cleanup will not run');
      }
      throw new CheckError(
        'CRON_SECRET is not set (503 CRON_NOT_CONFIGURED): the daily cleanup would never run — ' +
          'set CRON_SECRET and redeploy (or pass --allow-no-cron if that is intended)'
      );
    }
    check(res.status !== 200, 'the cleanup endpoint answered HTTP 200 to a request without credentials');
    expectError(res, 401, 'UNAUTHORIZED');
    return 'CRON_SECRET is set, call without credentials refused';
  });

  await step('register', async () => {
    account.attempted = true;
    const res = await call('POST', `${API}/auth/register`, {
      body: { email: account.email, password: account.password },
      cookies: false,
    });
    // A 4xx answer is definite: nothing was created, so there is nothing to
    // clean up. A 5xx or a lost answer stays "maybe created".
    if (res.status >= 400 && res.status < 500) account.attempted = false;
    if (res.status === 429) {
      throw new CheckError(
        `register is rate limited for this address (Retry-After ${res.headers.get('retry-after') ?? '?'} s)`
      );
    }
    const body = expectStatus(res, 201);
    account.created = true;
    check(body.status === 'ok', 'status is not "ok"');
    check(body.email === account.email, `email echoed as ${body.email}`);
    check(typeof body.userId === 'string' && body.userId !== '', 'userId is missing');
    account.userId = body.userId;
    expectSessionCookie(res);
    return account.email;
  });

  await step('me', async () => {
    const body = expectStatus(await call('GET', `${API}/auth/me`), 200);
    check(body.userId === account.userId, 'userId does not match the registered account');
    check(body.email === account.email, `email is ${body.email}`);
    check(body.isAnonymous === false, 'isAnonymous should be false');
    check(Number.isFinite(Date.parse(body.sessionExpiresAt)), 'sessionExpiresAt is not a date');
    return 'session cookie accepted';
  }, { needsAccount: true });

  await step('worship write', async () => {
    const res = await call('POST', `${API}/worship/logs`, {
      body: { log_date: TODAY, payload: WORSHIP_PAYLOAD, idempotency_key: `smoke-${RUN_ID}` },
    });
    const body = expectStatus(res, 200);
    check(isObject(body.data), 'data is missing');
    check(body.data.log_date === TODAY, `log_date echoed as ${body.data.log_date}, sent ${TODAY}`);
    check(Number(body.data.server_seq) === 1, `first write should get server_seq 1, got ${body.data.server_seq}`);
    check(isDeepStrictEqual(body.data.payload, WORSHIP_PAYLOAD), 'payload was not stored as sent');

    const replay = await call('POST', `${API}/worship/logs`, {
      body: { log_date: TODAY, payload: { changed: true }, idempotency_key: `smoke-${RUN_ID}` },
    });
    const replayBody = expectStatus(replay, 200);
    check(isDeepStrictEqual(replayBody, body), 'the idempotent retry did not replay the first response');
    check(replay.headers.get('idempotent-replay') === 'true', 'Idempotent-Replay header is missing on the retry');
    return `${TODAY} seq 1, retry replayed`;
  }, { needsAccount: true });

  await step('worship read', async () => {
    const res = await call('GET', `${API}/worship/logs?order=desc&limit=5`);
    const body = expectStatus(res, 200);
    check(Array.isArray(body.data) && body.data.length === 1, `expected 1 row, got ${body.data?.length}`);
    check(body.data[0].log_date === TODAY, `row date is ${body.data[0].log_date}`);
    check(isDeepStrictEqual(body.data[0].payload, WORSHIP_PAYLOAD), 'payload read back differs from what was sent');
    return '1 row read back';
  }, { needsAccount: true });

  await step('sync push + pull', async () => {
    const push = await call('POST', `${API}/sync/push`, {
      body: {
        changes: [
          { log_date: YESTERDAY, payload: { smoke: true, via: 'push' } },
          { log_date: '2026-02-30', payload: {} },
        ],
      },
    });
    const pushBody = expectStatus(push, 200);
    check(Array.isArray(pushBody.results) && pushBody.results.length === 2, 'expected 2 results');
    check(pushBody.results[0].status === 'accepted', `first change is ${pushBody.results[0].status}`);
    check(Number(pushBody.results[0].server_seq) === 2, `expected server_seq 2, got ${pushBody.results[0].server_seq}`);
    check(pushBody.results[1].status === 'failed', 'an impossible date must fail on its own');

    const pull = await call('POST', `${API}/sync/pull`, { body: { after_seq: 0, limit: 1 } });
    const pullBody = expectStatus(pull, 200);
    check(Array.isArray(pullBody.data) && pullBody.data.length === 1, 'expected a page of 1 row');
    check(pullBody.meta?.has_more === true, 'has_more should be true with limit 1');
    check(pullBody.meta.next_after_seq === 1, `next_after_seq is ${pullBody.meta.next_after_seq}`);

    const rest = await call('POST', `${API}/sync/pull`, { body: { after_seq: pullBody.meta.next_after_seq } });
    const restBody = expectStatus(rest, 200);
    check(restBody.data.length === 1 && restBody.data[0].log_date === YESTERDAY, 'second page is wrong');
    check(restBody.meta.has_more === false && restBody.meta.next_after_seq === 2, 'cursor after the last page is wrong');
    return 'accepted 1, failed 1, paged 2 rows';
  }, { needsAccount: true });

  await step('state put', async () => {
    const first = expectStatus(await call('PUT', `${API}/state`, { body: { items: STATE_ITEMS } }), 200);
    check(Array.isArray(first.results) && first.results.length === STATE_ITEMS.length, 'one result per item expected');
    first.results.forEach((r, i) => {
      check(r.key === STATE_ITEMS[i].key && r.status === 'saved' && r.server_seq === i + 1,
        `item ${STATE_ITEMS[i].key}: ${JSON.stringify(r)}`);
    });
    check(first.meta?.saved === STATE_ITEMS.length && first.meta.last_seq === STATE_ITEMS.length, 'meta is wrong');

    const second = expectStatus(await call('PUT', `${API}/state`, { body: { items: STATE_ITEMS } }), 200);
    check(second.results.every((r) => r.status === 'unchanged'), 'an identical PUT must be "unchanged"');
    check(second.meta.last_seq === STATE_ITEMS.length, 'an identical PUT must not bump the sequence');
    return `${STATE_ITEMS.length} saved, identical PUT unchanged`;
  }, { needsAccount: true });

  await step('state get', async () => {
    const keys = STATE_ITEMS.map((item) => item.key).join(',');
    const res = await call('GET', `${API}/state?after_seq=0&limit=50&keys=${encodeURIComponent(keys)}`);
    const body = expectStatus(res, 200);
    check(Array.isArray(body.data) && body.data.length === STATE_ITEMS.length, `expected ${STATE_ITEMS.length} rows`);
    body.data.forEach((row, i) => {
      check(row.key === STATE_ITEMS[i].key, `row ${i} is ${row.key}`);
      check(row.deleted === false, `${row.key} is marked deleted`);
      check(isDeepStrictEqual(row.value, STATE_ITEMS[i].value), `${row.key}: value did not round-trip`);
    });
    check(body.meta?.has_more === false && body.meta.next_after_seq === STATE_ITEMS.length, 'meta is wrong');

    const del = expectStatus(
      await call('PUT', `${API}/state`, { body: { items: [{ key: 'smoke_string', deleted: true }] } }),
      200
    );
    check(del.results[0].status === 'deleted', 'tombstone was not stored');
    return 'values round-trip, tombstone stored';
  }, { needsAccount: true });

  await step('report', async () => {
    if (!options.report) throw new Skip('--skip-report');
    const res = await call('POST', `${API}/reports`, {
      body: {
        message: `[smoke-test ${RUN_ID}] Automated deployment check — safe to delete.`,
        kind: 'smoke-test',
        page: '/backend-scripts/smoke_vercel.mjs',
        details: { run: RUN_ID, automated: true },
        appVersion: 'smoke',
      },
    });
    if (res.status === 429) throw new Skip('rate limited (5 reports per hour per address)');
    const body = expectStatus(res, 201);
    check(body.status === 'ok' && typeof body.id === 'string', 'expected { status: "ok", id }');
    return `stored as ${body.id} (kind smoke-test)`;
  });

  await step('ai route', async () => {
    if (!options.aiChat) {
      // An empty conversation is refused before any upstream call is made.
      const probe = await call('POST', '/api/gemini', { body: { messages: [] }, cookies: false });
      check(isObject(probe.json) && typeof probe.json.error === 'string',
        `errors must be { "error": "<string>" }, got ${describeResponse(probe)}`);
      check(probe.status === 400 || probe.status === 503, `expected 400 or 503, got ${describeResponse(probe)}`);
      return probe.status === 400 ? 'reachable, key configured (probe only)' : 'reachable, not configured (503)';
    }
    const res = await call('POST', '/api/gemini', {
      body: { messages: [{ role: 'user', content: 'السلام عليكم' }] },
      cookies: false,
      timeoutMs: Math.max(options.timeoutMs, 40_000),
    });
    if (res.status === 200) {
      check(isObject(res.json) && typeof res.json.text === 'string' && res.json.text.trim() !== '',
        'HTTP 200 but "text" is not a non-empty string');
      return `answered (${res.json.text.length} chars)`;
    }
    check(isObject(res.json) && typeof res.json.error === 'string',
      `errors must be { "error": "<string>" }, got ${describeResponse(res)}`);
    check(res.status === 503, `expected 200 or 503, got HTTP ${res.status}: ${res.json.error.slice(0, 100)}`);
    return 'reachable, not configured (503) — set GROQ_API_KEY';
  });

  await step('logout + login', async () => {
    const out = expectStatus(await call('POST', `${API}/auth/logout`), 200);
    check(out.status === 'ok', 'logout did not answer { status: "ok" }');
    check(!jar.has(SESSION_COOKIE), 'logout did not clear the session cookie');
    expectError(await call('GET', `${API}/auth/me`), 401, 'NO_SESSION');

    const res = await call('POST', `${API}/auth/login`, {
      body: { email: account.email, password: account.password },
    });
    const body = expectStatus(res, 200);
    check(body.status === 'ok' && body.userId === account.userId && body.email === account.email,
      'login did not return the account');
    expectSessionCookie(res);
    return 'password verified, new session';
  }, { needsAccount: true });

  await step('delete account', async () => {
    const res = await call('DELETE', `${API}/auth/account`, { body: { password: account.password } });
    const body = expectStatus(res, 200);
    account.deleted = true;
    check(body.status === 'ok', 'delete did not answer { status: "ok" }');
    return account.email;
  }, { needsAccount: true });

  await step('login after deletion', async () => {
    if (!account.deleted) throw new Skip('account was not deleted');
    const res = await call('POST', `${API}/auth/login`, {
      body: { email: account.email, password: account.password },
      cookies: false,
    });
    expectError(res, 401, 'INVALID_CREDENTIALS');
    return 'account is gone';
  });
}

/**
 * Removes the throwaway account when the normal delete step did not run or
 * did not succeed. Works without the session cookie by signing in again.
 */
async function cleanup() {
  if (!account.attempted || account.deleted) return;

  await step('cleanup: delete account', async () => {
    jar.clear();
    const login = await call('POST', `${API}/auth/login`, {
      body: { email: account.email, password: account.password },
      cookies: false,
    });
    if (login.status === 401 && isObject(login.json) && login.json.error?.code === 'INVALID_CREDENTIALS') {
      // Covers both "register never created it" and "it was deleted but the
      // answer got lost".
      account.deleted = true;
      return 'no account left on the server';
    }
    check(login.status === 200, `could not sign in to clean up: ${describeResponse(login)}`);
    const res = await call('DELETE', `${API}/auth/account`, { body: { password: account.password } });
    check(res.status === 200, `could not delete the account: ${describeResponse(res)}`);
    account.deleted = true;
    return `${account.email} deleted`;
  });
}

// ── Output ────────────────────────────────────────────────────────────────────

function printTable() {
  const rows = results.map((r, i) => [
    String(i + 1),
    r.name,
    r.result,
    r.http === null ? '-' : String(r.http),
    String(r.ms),
    r.detail,
  ]);
  const head = ['#', 'STEP', 'RESULT', 'HTTP', 'MS', 'DETAIL'];
  const widths = head.map((h, col) => Math.max(h.length, ...rows.map((row) => row[col].length)));
  const line = (cells) =>
    cells
      .map((cell, col) => (col === cells.length - 1 ? cell : col === 0 || col >= 3 ? cell.padStart(widths[col]) : cell.padEnd(widths[col])))
      .join('  ');
  const out = [line(head), widths.slice(0, 5).map((w) => '-'.repeat(w)).join('  ') + '  ------'];
  for (const row of rows) out.push(line(row));
  process.stdout.write(out.join('\n') + '\n');
}

async function main() {
  if (!options.json) {
    process.stdout.write(`ZAD smoke test -> ${ORIGIN}\n`);
    process.stdout.write(`run ${RUN_ID}, throwaway account ${account.email}\n\n`);
  }

  try {
    await runSteps();
  } finally {
    await cleanup();
  }

  const failed = results.filter((r) => r.result === 'FAIL').length;
  const skipped = results.filter((r) => r.result === 'SKIP').length;
  const passed = results.length - failed - skipped;
  const leftover = account.attempted && !account.deleted;

  if (options.json) {
    process.stdout.write(
      JSON.stringify({ target: ORIGIN, run: RUN_ID, passed, failed, skipped, accountLeftBehind: leftover ? account.email : null, results }, null, 2) + '\n'
    );
  } else {
    printTable();
    process.stdout.write(`\n${failed === 0 ? 'PASS' : 'FAIL'} — ${passed} passed, ${failed} failed, ${skipped} skipped\n`);
    if (leftover) {
      process.stdout.write(
        `\nWARNING: the throwaway account ${account.email} may still exist on the server.\n` +
          'Remove it by hand: node backend-scripts/cleanup_test_user.js <email> (with DATABASE_URL set).\n'
      );
    }
  }

  process.exitCode = failed === 0 && !leftover ? 0 : 1;
}

main().catch((err) => {
  process.stderr.write(`smoke test crashed: ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`);
  process.exitCode = 1;
});
