/**
 * ZAD API — Library Router (proxy)
 *
 * The textual library is served by the public HadeethEnc API. Calling it
 * directly from the browser works only when that host is reachable and
 * sends permissive CORS headers; on restricted networks (and inside the
 * PWA's offline shell) it does not. This router is a thin, cached,
 * rate-friendly proxy on our own origin:
 *
 *   GET /api/v1/library/categories            → root categories (+ counts)
 *   GET /api/v1/library/hadiths?category_id&page&per_page
 *   GET /api/v1/library/hadiths/:id
 *
 * Design notes:
 *   • No authentication: the upstream data is public and identical for
 *     every visitor, so successful responses are marked cacheable for the
 *     CDN (s-maxage / stale-while-revalidate). That shared cache — not this
 *     process — is what really protects the upstream on serverless.
 *   • `hadiths` may omit category_id (or send a non-numeric one) — the
 *     upstream needs a category, so we fall back to the first root category
 *     rather than erroring.
 *   • Every parameter is validated / clamped and the upstream URL is built
 *     only from the normalised values: the client never controls the host,
 *     the path or any raw query text.
 *   • A small bounded in-memory cache (5 minutes, 200 entries, oldest
 *     dropped first) is a per-instance optimisation only; nothing depends on
 *     it surviving between requests.
 *   • Upstream timeout 8s; on failure we return 502 with a typed code so
 *     the client can fall back to its bundled seed without guessing.
 *     Errors are never cacheable (the app-wide `no-store` stays in place).
 */

import { Router, Request, Response } from 'express';
import { HttpError } from '../lib/httpError.js';
import { asyncHandler } from '../middleware/asyncHandler.js';

const router = Router();

const UPSTREAM = 'https://hadeethenc.com/api/v1';
const UPSTREAM_TIMEOUT_MS = 8000;
/** Largest upstream body we are willing to buffer and cache. */
const UPSTREAM_MAX_BYTES = 2 * 1024 * 1024;
const USER_AGENT = 'zad-api';

const CACHE_TTL_MS = 5 * 60 * 1000;
const CACHE_MAX = 200;

/** Browser: 5 min. CDN: 1 h, then serve stale for up to a day while refreshing. */
const CACHE_CONTROL_OK = 'public, max-age=300, s-maxage=3600, stale-while-revalidate=86400';

const UPSTREAM_ERROR_MESSAGE = 'تعذّر الوصول إلى مصدر المكتبة';

type FetchResponse = Awaited<ReturnType<typeof fetch>>;

// ── Bounded in-memory cache ──────────────────────────────────────────────────
// A Map iterates in insertion order and every write re-inserts its key, so
// the first key is always the oldest entry.

interface CacheEntry {
  at: number;
  body: object;
}

const cache = new Map<string, CacheEntry>();

function cacheGet(key: string): object | undefined {
  const hit = cache.get(key);
  if (hit === undefined) return undefined;
  if (Date.now() - hit.at > CACHE_TTL_MS) {
    cache.delete(key);
    return undefined;
  }
  return hit.body;
}

function cacheSet(key: string, body: object): void {
  cache.delete(key);
  while (cache.size >= CACHE_MAX) {
    const oldest = cache.keys().next();
    if (oldest.done) break;
    cache.delete(oldest.value);
  }
  cache.set(key, { at: Date.now(), body });
}

/** Introspection for unit tests and diagnostics. */
export const libraryCache = {
  maxEntries: CACHE_MAX,
  size: (): number => cache.size,
  clear: (): void => cache.clear(),
};

// ── Upstream ─────────────────────────────────────────────────────────────────

/** Reads the body as text, refusing anything larger than maxBytes. */
async function readBounded(res: FetchResponse, maxBytes: number): Promise<string> {
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new Error(`upstream body too large (${declared} bytes)`);
  }
  if (res.body === null) return '';

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new Error('upstream body too large');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * Fetches `${UPSTREAM}${path}` and returns its JSON document.
 * Any failure — network error, 8 s timeout, non-2xx status, oversized or
 * non-JSON body — becomes 502 UPSTREAM_UNAVAILABLE.
 */
async function fetchUpstream(req: Request, path: string): Promise<object> {
  try {
    const res = await fetch(`${UPSTREAM}${path}`, {
      // AbortSignal.timeout uses an unref'd timer: nothing is left running.
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      redirect: 'follow',
      headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw new Error(`upstream status ${res.status}`);
    }
    const parsed: unknown = JSON.parse(await readBounded(res, UPSTREAM_MAX_BYTES));
    if (typeof parsed !== 'object' || parsed === null) {
      throw new Error('upstream returned a non-object JSON document');
    }
    return parsed;
  } catch (err) {
    const name = err instanceof Error ? err.name : '';
    process.stderr.write(
      JSON.stringify({
        ts: new Date().toISOString(),
        level: 'warn',
        msg: 'library upstream failed',
        reqId: req.requestId,
        upstreamPath: path.split('?')[0],
        timeout: name === 'TimeoutError' || name === 'AbortError',
        error: err instanceof Error ? err.message : String(err),
      }) + '\n'
    );
    throw new HttpError(502, 'UPSTREAM_UNAVAILABLE', UPSTREAM_ERROR_MESSAGE);
  }
}

/**
 * Answers from the instance cache or the upstream. Successful responses —
 * cache hit or miss alike — carry the public Cache-Control so the CDN stores
 * them; it replaces the app-wide `no-store` default.
 */
async function serve(req: Request, res: Response, key: string, path: string): Promise<void> {
  let body = cacheGet(key);
  const cacheState = body === undefined ? 'miss' : 'hit';
  if (body === undefined) {
    body = await fetchUpstream(req, path);
    cacheSet(key, body);
  }
  res.setHeader('Cache-Control', CACHE_CONTROL_OK);
  res.setHeader('X-Zad-Cache', cacheState);
  res.json(body);
}

// ── Parameter normalisation ──────────────────────────────────────────────────

const LANGUAGE_RE = /^[a-z-]{2,7}$/;
const CATEGORY_ID_RE = /^\d{1,5}$/;
const HADITH_ID_RE = /^\d{1,7}$/;

function parseLanguage(raw: unknown): string {
  return typeof raw === 'string' && LANGUAGE_RE.test(raw) ? raw : 'ar';
}

/**
 * The reader may send category_id=all / undefined / a seed slug: anything
 * that is not a plain number maps to the first root category.
 */
function parseCategoryId(raw: unknown): string {
  return typeof raw === 'string' && CATEGORY_ID_RE.test(raw) ? String(Number(raw)) : '1';
}

/** Missing / non-numeric -> fallback; numeric -> floored and clamped to [min, max]. */
function clampInt(raw: unknown, fallback: number, min: number, max: number): number {
  if (typeof raw !== 'string' || raw.trim() === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(Math.floor(n), min), max);
}

// ── GET /library/categories ──────────────────────────────────────────────────
router.get(
  '/categories',
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const language = parseLanguage(req.query['language']);
    await serve(
      req,
      res,
      `categories:${language}`,
      `/categories/list/?language=${encodeURIComponent(language)}`
    );
  })
);

// ── GET /library/hadiths?category_id=..&page=..&per_page=.. ──────────────────
router.get(
  '/hadiths',
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const language = parseLanguage(req.query['language']);
    const categoryId = parseCategoryId(req.query['category_id']);
    const page = clampInt(req.query['page'], 1, 1, 500);
    const perPage = clampInt(req.query['per_page'], 20, 1, 50);

    await serve(
      req,
      res,
      `list:${language}:${categoryId}:${page}:${perPage}`,
      `/hadeeths/list/?language=${encodeURIComponent(language)}&category_id=${categoryId}&page=${page}&per_page=${perPage}`
    );
  })
);

// ── GET /library/hadiths/:id ─────────────────────────────────────────────────
router.get(
  '/hadiths/:id',
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const rawId = req.params['id'] ?? '';
    if (!HADITH_ID_RE.test(rawId)) {
      throw new HttpError(400, 'INVALID_ID', 'معرّف الحديث غير صالح');
    }
    const id = String(Number(rawId));
    const language = parseLanguage(req.query['language']);

    await serve(
      req,
      res,
      `one:${language}:${id}`,
      `/hadeeths/one/?language=${encodeURIComponent(language)}&id=${id}`
    );
  })
);

export { router as libraryRouter };
