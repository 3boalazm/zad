/**
 * Tests for /api/v1/library — the HadeethEnc proxy.
 *
 * The upstream is never contacted: `globalThis.fetch` is replaced by a
 * deterministic stub before every test and restored after every test, so the
 * suite runs offline and fast and never leaks the stub into other suites.
 */
import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

const realFetch = globalThis.fetch;

const CACHEABLE = 'public, max-age=300, s-maxage=3600, stale-while-revalidate=86400';

interface StubCall { url: string; init: RequestInit | undefined }

type Mode = 'ok' | 'fail' | 'timeout' | 'http-500' | 'not-json' | 'json-scalar' | 'too-large';

let calls: StubCall[] = [];
let mode: Mode = 'ok';

function stubFetch(url: string | URL | Request, init?: RequestInit): Promise<Response> {
  const href = String(url);
  calls.push({ url: href, init });

  if (!href.startsWith('https://hadeethenc.com/api/v1/')) {
    return Promise.reject(new Error(`unexpected upstream: ${href}`));
  }
  if (mode === 'fail') return Promise.reject(new Error('network down'));
  if (mode === 'timeout') {
    return Promise.reject(new DOMException('The operation was aborted due to timeout', 'TimeoutError'));
  }
  if (mode === 'http-500') {
    return Promise.resolve(new Response('{"message":"Server Error"}', { status: 500 }));
  }
  if (mode === 'not-json') {
    return Promise.resolve(new Response('<html>maintenance</html>', { status: 200 }));
  }
  if (mode === 'json-scalar') {
    return Promise.resolve(new Response('null', { status: 200 }));
  }
  if (mode === 'too-large') {
    return Promise.resolve(new Response(JSON.stringify({ blob: 'x'.repeat(2 * 1024 * 1024 + 1) }), { status: 200 }));
  }

  let payload: unknown;
  if (href.includes('/categories/list/')) {
    payload = [{ id: 1, title: 'القرآن', hadeeths_count: 197 }];
  } else if (href.includes('/hadeeths/one/')) {
    const id = Number(new URL(href).searchParams.get('id'));
    payload = { id, title: 'الإخلاص', hadeeth: 'إنما الأعمال بالنيات', grade: 'صحيح' };
  } else if (href.includes('/hadeeths/list/')) {
    payload = { data: [{ id: 7, title: 'النية' }], meta: { current_page: 1, last_page: 3 } };
  } else {
    payload = {};
  }
  return Promise.resolve(
    new Response(JSON.stringify(payload), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }),
  );
}

async function getJson(
  server: http.Server,
  path: string,
): Promise<{ status: number; body: unknown; headers: http.IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const addr = server.address() as { port: number };
    http
      .get({ host: '127.0.0.1', port: addr.port, path }, (res) => {
        let data = '';
        res.on('data', (chunk: string) => { data += chunk; });
        res.on('end', () => {
          let body: unknown = data;
          try { body = JSON.parse(data); } catch { /* keep raw */ }
          resolve({ status: res.statusCode ?? 0, body, headers: res.headers });
        });
      })
      .on('error', reject);
  });
}

function errorCode(body: unknown): string {
  return (body as { error: { code: string } }).error.code;
}

describe('Library proxy', () => {
  let server: http.Server;
  let libraryCache: typeof import('../library/library.router.js').libraryCache;

  before(async () => {
    delete process.env['DATABASE_URL'];
    /* eslint-disable @typescript-eslint/no-require-imports */
    const { createApp } = require('../app.js') as typeof import('../app.js');
    ({ libraryCache } = require('../library/library.router.js') as typeof import('../library/library.router.js'));
    /* eslint-enable @typescript-eslint/no-require-imports */
    const app = createApp();
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', resolve);
    });
  });

  after(async () => {
    globalThis.fetch = realFetch;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    calls = [];
    mode = 'ok';
    libraryCache.clear();
    globalThis.fetch = stubFetch as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it('proxies categories and normalises the language param', async () => {
    const res = await getJson(server, '/api/v1/library/categories');
    assert.equal(res.status, 200);
    assert.ok(Array.isArray(res.body));
    assert.match(calls[0]!.url, /\/categories\/list\/\?language=ar$/);
    assert.equal(res.headers['cache-control'], CACHEABLE);
    assert.equal(res.headers['x-zad-cache'], 'miss');
  });

  it('falls back to Arabic when the language param is malformed', async () => {
    await getJson(server, '/api/v1/library/hadiths?category_id=77&language=<script>');
    assert.match(calls[0]!.url, /language=ar&category_id=77/);
  });

  it('passes a well-formed language through', async () => {
    await getJson(server, '/api/v1/library/categories?language=en');
    assert.match(calls[0]!.url, /\/categories\/list\/\?language=en$/);
    await getJson(server, '/api/v1/library/categories?language=EN&language=fr');
    assert.match(calls[1]!.url, /\/categories\/list\/\?language=ar$/);
  });

  it('serves category lists with pagination passthrough', async () => {
    const res = await getJson(server, '/api/v1/library/hadiths?category_id=4&page=2&per_page=15');
    assert.equal(res.status, 200);
    assert.match(calls[0]!.url, /category_id=4&page=2&per_page=15$/);
    assert.deepEqual((res.body as { meta: { last_page: number } }).meta, { current_page: 1, last_page: 3 });
  });

  it('clamps out-of-range pagination instead of trusting the client', async () => {
    await getJson(server, '/api/v1/library/hadiths?category_id=4&page=-3&per_page=9999');
    assert.match(calls[0]!.url, /page=1&per_page=50$/);
  });

  it('clamps page to 1..500 and per_page to 1..50, flooring fractions', async () => {
    await getJson(server, '/api/v1/library/hadiths?category_id=4&page=99999&per_page=0');
    assert.match(calls[0]!.url, /page=500&per_page=1$/);
    await getJson(server, '/api/v1/library/hadiths?category_id=4&page=3.9&per_page=12.5');
    assert.match(calls[1]!.url, /page=3&per_page=12$/);
  });

  it('uses the defaults when pagination is missing, empty, repeated or not numeric', async () => {
    const paths = [
      '/api/v1/library/hadiths?category_id=5',
      '/api/v1/library/hadiths?category_id=5&page=&per_page=',
      '/api/v1/library/hadiths?category_id=5&page=abc&per_page=NaN',
      '/api/v1/library/hadiths?category_id=5&page=2&page=3&per_page[x]=9',
      '/api/v1/library/hadiths?category_id=5&page=Infinity&per_page=-Infinity',
    ];
    for (const path of paths) {
      libraryCache.clear();
      calls = [];
      const res = await getJson(server, path);
      assert.equal(res.status, 200, path);
      assert.match(calls[0]!.url, /category_id=5&page=1&per_page=20$/, path);
    }
  });

  it('uses category 1 when the client omits category_id', async () => {
    await getJson(server, '/api/v1/library/hadiths');
    assert.match(calls[0]!.url, /category_id=1&/);
  });

  it('coerces a non-numeric category_id to category 1 instead of failing', async () => {
    for (const raw of ['all', 'undefined', '-4', '4;drop', '123456', '1&category_id=2']) {
      libraryCache.clear();
      calls = [];
      const res = await getJson(server, `/api/v1/library/hadiths?category_id=${raw}`);
      assert.equal(res.status, 200, raw);
      assert.match(calls[0]!.url, /\?language=ar&category_id=1&page=1&per_page=20$/, raw);
    }
  });

  it('builds the upstream URL only from normalised values', async () => {
    await getJson(server, '/api/v1/library/hadiths?category_id=007&page=2&per_page=10&evil=1&id=9');
    assert.equal(
      calls[0]!.url,
      'https://hadeethenc.com/api/v1/hadeeths/list/?language=ar&category_id=7&page=2&per_page=10',
    );
  });

  it('serves a single hadith', async () => {
    const res = await getJson(server, '/api/v1/library/hadiths/42');
    assert.equal(res.status, 200);
    assert.match(calls[0]!.url, /\/hadeeths\/one\/\?language=ar&id=42$/);
    assert.equal((res.body as { id: number }).id, 42);
    assert.equal(res.headers['cache-control'], CACHEABLE);
  });

  it('rejects a non-numeric hadith id without hitting the upstream', async () => {
    const res = await getJson(server, '/api/v1/library/hadiths/abc%20def');
    assert.equal(res.status, 400);
    assert.equal((res.body as { error: { code: string } }).error.code, 'INVALID_ID');
    assert.equal(calls.length, 0);
  });

  it('rejects signed, fractional and over-long ids; normalises leading zeros', async () => {
    for (const id of ['-1', '1.5', '12345678', '1e3', '0x10', '%20']) {
      const res = await getJson(server, `/api/v1/library/hadiths/${id}`);
      assert.equal(res.status, 400, id);
      assert.equal(errorCode(res.body), 'INVALID_ID');
      assert.equal(res.headers['cache-control'], 'no-store');
    }
    assert.equal(calls.length, 0);

    await getJson(server, '/api/v1/library/hadiths/0042');
    assert.match(calls[0]!.url, /&id=42$/);
  });

  it('returns a typed 502 when the upstream is unreachable', async () => {
    mode = 'fail';
    const res = await getJson(server, '/api/v1/library/hadiths?category_id=9');
    assert.equal(res.status, 502);
    assert.equal((res.body as { error: { code: string } }).error.code, 'UPSTREAM_UNAVAILABLE');
  });

  it('maps timeouts, upstream errors and unusable bodies to an uncacheable 502', async () => {
    const failing: Mode[] = ['timeout', 'http-500', 'not-json', 'json-scalar', 'too-large'];
    for (const m of failing) {
      mode = m;
      const res = await getJson(server, '/api/v1/library/hadiths/500');
      assert.equal(res.status, 502, m);
      assert.equal(errorCode(res.body), 'UPSTREAM_UNAVAILABLE', m);
      assert.equal(res.headers['cache-control'], 'no-store', m);
      assert.equal(res.headers['x-zad-cache'], undefined, m);
    }
    // Failures are never cached: the next request goes upstream again and succeeds.
    mode = 'ok';
    const ok = await getJson(server, '/api/v1/library/hadiths/500');
    assert.equal(ok.status, 200);
    assert.equal(ok.headers['x-zad-cache'], 'miss');
    assert.equal(calls.length, failing.length + 1);
  });

  it('calls the upstream with a timeout signal and a neutral User-Agent', async () => {
    await getJson(server, '/api/v1/library/categories');
    const init = calls[0]!.init;
    assert.ok(init?.signal instanceof AbortSignal);
    assert.equal(init.signal.aborted, false);
    const headers = new Headers(init.headers);
    assert.equal(headers.get('user-agent'), 'zad-api');
    assert.equal(headers.get('accept'), 'application/json');
  });

  it('caches repeat reads so upstream is called once', async () => {
    await getJson(server, '/api/v1/library/hadiths/99');
    const second = await getJson(server, '/api/v1/library/hadiths/99');
    assert.equal(calls.length, 1);
    assert.equal(second.headers['x-zad-cache'], 'hit');
  });

  it('sends the CDN cache header on cache hits as well as misses', async () => {
    for (const path of [
      '/api/v1/library/categories',
      '/api/v1/library/hadiths?category_id=3',
      '/api/v1/library/hadiths/12',
    ]) {
      const miss = await getJson(server, path);
      const hit = await getJson(server, path);
      assert.equal(miss.headers['x-zad-cache'], 'miss', path);
      assert.equal(hit.headers['x-zad-cache'], 'hit', path);
      assert.equal(miss.headers['cache-control'], CACHEABLE, path);
      assert.equal(hit.headers['cache-control'], CACHEABLE, path);
      assert.deepEqual(hit.body, miss.body);
    }
    assert.equal(calls.length, 3);
  });

  it('shares one cache entry between equivalent requests', async () => {
    await getJson(server, '/api/v1/library/hadiths?category_id=4&page=1&per_page=20');
    const same = await getJson(server, '/api/v1/library/hadiths?per_page=20.0&page=01&category_id=04&language=ar');
    assert.equal(same.headers['x-zad-cache'], 'hit');
    assert.equal(calls.length, 1);
  });

  it('bounds the in-memory cache and evicts the oldest entry first', async () => {
    const max = libraryCache.maxEntries;
    assert.equal(max, 200);

    for (let id = 1; id <= max + 5; id++) {
      const res = await getJson(server, `/api/v1/library/hadiths/${id}`);
      assert.equal(res.status, 200);
    }
    assert.equal(libraryCache.size(), max);
    assert.equal(calls.length, max + 5);

    // The newest entry is still cached …
    const newest = await getJson(server, `/api/v1/library/hadiths/${max + 5}`);
    assert.equal(newest.headers['x-zad-cache'], 'hit');
    // … the oldest ones were dropped and are fetched again.
    const oldest = await getJson(server, '/api/v1/library/hadiths/1');
    assert.equal(oldest.headers['x-zad-cache'], 'miss');
    assert.equal(libraryCache.size(), max);
  });
});
