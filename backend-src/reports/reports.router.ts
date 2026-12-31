/**
 * ZAD API — Reports Router (problem reports / feedback)
 *
 * POST /api/v1/reports
 *   { message, kind?, page?, contact?, details?, appVersion? }
 *   -> 201 { status: 'ok', id }
 *
 * Table: reports (migration 008).
 *
 * Pipeline: validate -> rate limit (5 / hour / IP) -> store.
 *   Validation runs first so a rejected form does not consume the sender's
 *   hourly allowance, and so a malformed report is answered 422 even when
 *   the database is down.
 *
 * Session is optional: a valid session cookie attaches user_id, anything
 * else (no cookie, expired, lookup failure) stores an anonymous report.
 *
 * Privacy: the raw IP is never stored — only hashKey(ip). The stored report
 * is never echoed back.
 */

import { NextFunction, Request, Response, Router } from 'express';
import { Pool } from 'pg';
import { SESSION_COOKIE, getSession } from '../auth/session.js';
import { getPool } from '../db/index.js';
import { getClientIp, getUserAgent, hashKey } from '../lib/clientIp.js';
import { HttpError, dbUnavailable } from '../lib/httpError.js';
import { rateLimit } from '../lib/rateLimit.js';
import { asyncHandler } from '../middleware/asyncHandler.js';

const router = Router();

export const REPORT_LIMITS = {
  message: 5000,
  kind: 32,
  page: 300,
  contact: 200,
  appVersion: 32,
  detailsBytes: 8 * 1024,
} as const;

const DEFAULT_KIND = 'problem';

export interface ValidatedReport {
  message: string;
  kind: string;
  page: string | null;
  contact: string | null;
  appVersion: string | null;
  /** JSON text of the details object, ready for a ::jsonb cast */
  detailsJson: string;
}

// ── Validation ────────────────────────────────────────────────────────────────

function invalid(field: string, message: string): HttpError {
  return new HttpError(422, 'VALIDATION_ERROR', message, { extra: { field } });
}

/** Length in Unicode code points — what PostgreSQL char_length() counts. */
function codePointLength(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      const d = s.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) i++;
    }
    n++;
  }
  return n;
}

/** Multi-line text: keeps \n and \t, drops every other C0 / C1 control char. */
function cleanMultiline(s: string): string {
  return s
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g, '')
    .trim();
}

/** Single-line text: any run of control chars (incl. newlines) becomes a space. */
function cleanLine(s: string): string {
  return s.replace(/[\u0000-\u001F\u007F-\u009F]+/g, ' ').trim();
}

function optionalLine(body: Record<string, unknown>, field: string, max: number): string | null {
  const raw = body[field];
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') throw invalid(field, `${field} must be a string`);
  const value = cleanLine(raw);
  if (value === '') return null;
  if (codePointLength(value) > max) {
    throw invalid(field, `${field} must be at most ${max} characters`);
  }
  return value;
}

/**
 * jsonb cannot hold NUL or unpaired surrogates. JSON.stringify writes both as
 * \uXXXX escapes; replace them with U+FFFD so the insert cannot fail on them.
 */
function toStorableJsonText(text: string): string {
  if (text.indexOf('\\u') === -1) return text;
  return text.replace(/\\(?:u([0-9a-fA-F]{4})|[^u])/g, (match: string, hex: string | undefined) => {
    if (hex === undefined) return match;
    const code = parseInt(hex, 16);
    return code === 0 || (code >= 0xd800 && code <= 0xdfff) ? '\\ufffd' : match;
  });
}

/** Validates the request body. Throws 422 VALIDATION_ERROR on the first problem. */
export function validateReport(body: unknown): ValidatedReport {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw invalid('body', 'Request body must be a JSON object');
  }
  const input = body as Record<string, unknown>;

  const rawMessage = input['message'];
  if (typeof rawMessage !== 'string') throw invalid('message', 'message is required');
  const message = cleanMultiline(rawMessage);
  if (message === '') throw invalid('message', 'message must not be empty');
  if (codePointLength(message) > REPORT_LIMITS.message) {
    throw invalid('message', `message must be at most ${REPORT_LIMITS.message} characters`);
  }

  const kind = optionalLine(input, 'kind', REPORT_LIMITS.kind) ?? DEFAULT_KIND;
  const page = optionalLine(input, 'page', REPORT_LIMITS.page);
  const contact = optionalLine(input, 'contact', REPORT_LIMITS.contact);
  const appVersion = optionalLine(input, 'appVersion', REPORT_LIMITS.appVersion);

  let detailsJson = '{}';
  const rawDetails = input['details'];
  if (rawDetails !== undefined && rawDetails !== null) {
    if (typeof rawDetails !== 'object' || Array.isArray(rawDetails)) {
      throw invalid('details', 'details must be an object');
    }
    let serialised: string | undefined;
    try {
      serialised = JSON.stringify(rawDetails);
    } catch {
      serialised = undefined;
    }
    if (serialised === undefined) throw invalid('details', 'details must be an object');
    detailsJson = toStorableJsonText(serialised);
    if (Buffer.byteLength(detailsJson, 'utf8') > REPORT_LIMITS.detailsBytes) {
      throw invalid('details', 'details must be at most 8 KB of JSON');
    }
  }

  return { message, kind, page, contact, appVersion, detailsJson };
}

function validateBody(req: Request, res: Response, next: NextFunction): void {
  try {
    res.locals['report'] = validateReport(req.body);
    next();
  } catch (err) {
    next(err);
  }
}

// ── Optional session ──────────────────────────────────────────────────────────

/** user_id of the caller's session, or null. Never throws. */
async function resolveOptionalUserId(pool: Pool, req: Request): Promise<string | null> {
  const raw: unknown = (req.cookies as Record<string, unknown> | undefined)?.[SESSION_COOKIE];
  if (typeof raw !== 'string' || raw === '' || raw.length > 256) return null;
  try {
    const session = await getSession(pool, raw);
    return session?.user_id ?? null;
  } catch {
    return null; // a report must never fail because of the session lookup
  }
}

// ── POST /reports ─────────────────────────────────────────────────────────────

const INSERT_REPORT_SQL =
  `INSERT INTO reports
     (user_id, kind, message, page, contact, details, user_agent, app_version, ip_hash)
   VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9)
   RETURNING id`;

router.post(
  '/',
  validateBody,
  rateLimit({ name: 'reports', limit: 5, windowSec: 3600 }),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const report = res.locals['report'] as ValidatedReport;

    const pool = getPool();
    if (pool === null) throw dbUnavailable();

    const userId = await resolveOptionalUserId(pool, req);
    const ip = getClientIp(req);
    const params = (uid: string | null): unknown[] => [
      uid,
      report.kind,
      report.message,
      report.page,
      report.contact,
      report.detailsJson,
      getUserAgent(req),
      report.appVersion,
      ip !== null ? hashKey(ip) : null,
    ];

    let result;
    try {
      result = await pool.query<{ id: string }>(INSERT_REPORT_SQL, params(userId));
    } catch (err) {
      // The account was deleted between the session lookup and the insert
      // (foreign_key_violation): keep the report, drop the link.
      if (userId === null || (err as { code?: string } | null)?.code !== '23503') throw err;
      result = await pool.query<{ id: string }>(INSERT_REPORT_SQL, params(null));
    }

    const id = result.rows[0]?.id;
    if (id === undefined) throw new Error('report insert returned no row');

    res.status(201).json({ status: 'ok', id });
  })
);

export { router as reportsRouter };
