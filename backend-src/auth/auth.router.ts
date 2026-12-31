/**
 * ZAD API — Auth Router
 *
 * POST   /api/v1/auth/register         — create account + session, set cookie
 * POST   /api/v1/auth/login            — verify email+password, create session, set cookie
 * GET    /api/v1/auth/me               — current user from the active session
 * POST   /api/v1/auth/logout           — revoke this session, clear the cookie it presented
 * POST   /api/v1/auth/logout-all       — revoke every session of the user
 * POST   /api/v1/auth/change-password  — verify current password, set a new one
 * DELETE /api/v1/auth/account          — verify password, delete the account
 *
 * Ordering rule for the public endpoints: input validation runs first (so a
 * malformed request is answered without touching the database and does not
 * consume rate-limit budget), then rate limiting, then the handler.
 *
 * Passwords, hashes, cookies and tokens are never logged.
 */

import { CookieOptions, NextFunction, Request, Response, Router } from 'express';
import { randomUUID } from 'crypto';
import { config } from '../config/index.js';
import { getPool, withTransaction } from '../db/index.js';
import { getClientIp, getUserAgent } from '../lib/clientIp.js';
import { HttpError, dbUnavailable } from '../lib/httpError.js';
import { rateLimit } from '../lib/rateLimit.js';
import { asyncHandler } from '../middleware/asyncHandler.js';
import { requireAuth } from '../middleware/requireAuth.js';
import { burnPasswordWork, hashPassword, verifyPassword } from './password.js';
import {
  Queryable,
  SESSION_COOKIE,
  SESSION_DURATION_MS,
  createSession,
  getSession,
  revokeAllSessions,
  revokeSession,
} from './session.js';

const router = Router();

const EMAIL_MIN = 5;
const EMAIL_MAX = 254; // users_auth.email / login_events.email_attempted are VARCHAR(254)
const PASSWORD_MIN = 8;
const PASSWORD_MAX = 256;

const FIFTEEN_MINUTES = 15 * 60;
const ONE_HOUR = 60 * 60;

// ── Cookie helpers ───────────────────────────────────────────────────────────

/** Attributes shared by set and clear — a clear only matches with the same ones. */
function sessionCookieBase(): CookieOptions {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.isProduction,
    path: '/',
  };
}

function setSessionCookie(res: Response, rawToken: string): void {
  res.cookie(SESSION_COOKIE, rawToken, { ...sessionCookieBase(), maxAge: SESSION_DURATION_MS });
}

function clearSessionCookie(res: Response): void {
  res.clearCookie(SESSION_COOKIE, sessionCookieBase());
}

/** The raw session cookie, or null when absent / empty / not a plain string. */
function readSessionCookie(req: Request): string | null {
  const raw: unknown = req.cookies?.[SESSION_COOKIE];
  return typeof raw === 'string' && raw !== '' ? raw : null;
}

/**
 * True when the request carried the session cookie at all — including an empty
 * value or one cookie-parser turned into an object ("j:{...}"), for which
 * readSessionCookie returns null.
 */
function sessionCookiePresented(req: Request): boolean {
  const cookies: unknown = req.cookies;
  return (
    cookies !== null &&
    typeof cookies === 'object' &&
    Object.prototype.hasOwnProperty.call(cookies, SESSION_COOKIE)
  );
}

// ── Error helpers ────────────────────────────────────────────────────────────

/**
 * 422 with the historical body shape: the register page reads the top-level
 * `detail` string, which HttpError cannot produce.
 */
function sendValidationError(req: Request, res: Response, message: string): void {
  res.status(422).json({
    error: { code: 'VALIDATION_ERROR', message, reqId: req.requestId },
    detail: message,
  });
}

function invalidCredentials(message = 'Invalid email or password'): HttpError {
  return new HttpError(401, 'INVALID_CREDENTIALS', message);
}

function isUniqueViolation(err: unknown): boolean {
  return err !== null && typeof err === 'object' && (err as { code?: unknown }).code === '23505';
}

function logWarn(req: Request, msg: string, err: unknown): void {
  process.stderr.write(
    JSON.stringify({
      ts: new Date().toISOString(),
      level: 'warn',
      msg,
      reqId: req.requestId,
      error: err instanceof Error ? err.message : String(err),
      pgCode: (err as { code?: unknown } | null)?.code,
    }) + '\n'
  );
}

// ── Input parsing ────────────────────────────────────────────────────────────

function bodyOf(req: Request): Record<string, unknown> {
  const body: unknown = req.body;
  return body !== null && typeof body === 'object' && !Array.isArray(body)
    ? (body as Record<string, unknown>)
    : {};
}

function normalizeEmail(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

type RegisterInput =
  | { ok: true; email: string; password: string }
  | { ok: false; message: string };

function parseRegisterInput(req: Request): RegisterInput {
  const body = bodyOf(req);
  const email = normalizeEmail(body['email']);
  const password = typeof body['password'] === 'string' ? body['password'] : '';

  if (!email || !password) {
    return { ok: false, message: 'email and password are required' };
  }
  if (
    email.length < EMAIL_MIN ||
    email.length > EMAIL_MAX ||
    !email.includes('@') ||
    !email.includes('.') ||
    /\s/.test(email)
  ) {
    return { ok: false, message: 'invalid email format' };
  }
  if (password.length < PASSWORD_MIN) {
    return { ok: false, message: `password must be at least ${PASSWORD_MIN} characters` };
  }
  if (password.length > PASSWORD_MAX) {
    return { ok: false, message: `password must be at most ${PASSWORD_MAX} characters` };
  }
  return { ok: true, email, password };
}

/** Null when email / password are missing, empty or not strings. */
function parseLoginInput(req: Request): { email: string; password: string } | null {
  const body = bodyOf(req);
  const email = normalizeEmail(body['email']);
  const password = body['password'];
  if (!email || typeof password !== 'string' || password === '') return null;
  return { email, password };
}

// ── Shared queries ───────────────────────────────────────────────────────────

interface CredentialsRow {
  user_id: string;
  email: string;
  password_hash: string;
}

/** Password credentials of a live (not soft-deleted) user, by user id. */
async function findCredentialsByUserId(db: Queryable, userId: string): Promise<CredentialsRow | null> {
  const result = await db.query<CredentialsRow>(
    `SELECT ua.user_id, ua.email, ua.password_hash
     FROM users_auth ua
     JOIN users u ON u.id = ua.user_id
     WHERE ua.user_id = $1
       AND u.deleted_at IS NULL
     LIMIT 1`,
    [userId]
  );
  return result.rows[0] ?? null;
}

interface LoginEvent {
  userId: string | null;
  email: string;
  success: boolean;
  ip: string | null;
  userAgent: string | null;
  failureReason: string | null;
}

async function recordLoginEvent(db: Queryable, event: LoginEvent): Promise<void> {
  await db.query(
    `INSERT INTO login_events (user_id, email_attempted, success, ip_address, user_agent, failure_reason)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [
      event.userId,
      event.email.substring(0, EMAIL_MAX),
      event.success,
      event.ip,
      event.userAgent,
      event.failureReason,
    ]
  );
}

/** The session-authenticated user id; requireAuth guarantees it is set. */
function sessionUserId(req: Request): string {
  const userId = req.sessionUserId;
  if (!userId) throw new HttpError(401, 'NO_SESSION', 'Not authenticated');
  return userId;
}

const authenticated = asyncHandler(requireAuth);

// ── POST /auth/register ──────────────────────────────────────────────────────
router.post(
  '/register',
  (req: Request, res: Response, next: NextFunction): void => {
    const input = parseRegisterInput(req);
    if (!input.ok) {
      sendValidationError(req, res, input.message);
      return;
    }
    next();
  },
  rateLimit({ name: 'auth:register', limit: 10, windowSec: ONE_HOUR }),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const input = parseRegisterInput(req);
    if (!input.ok) {
      sendValidationError(req, res, input.message);
      return;
    }
    const { email, password } = input;

    const pool = getPool();
    if (pool === null) throw dbUnavailable();

    // Cheap pre-check: skip the 64 MiB hash for an address that is already
    // taken. The unique index below remains the authority under concurrency.
    const existing = await pool.query<{ taken: boolean }>(
      `SELECT EXISTS(SELECT 1 FROM users_auth WHERE LOWER(email) = $1) AS taken`,
      [email]
    );
    if (existing.rows[0]?.taken) {
      throw new HttpError(409, 'EMAIL_EXISTS', 'Email already registered');
    }

    // Hash BEFORE opening the transaction: no connection is held during the
    // slow part, and the whole account is then created on ONE client.
    const passwordHash = await hashPassword(password);
    const userId = randomUUID();
    const meta = { ip: getClientIp(req), userAgent: getUserAgent(req) };

    let rawToken: string;
    try {
      rawToken = await withTransaction(pool, async (client) => {
        await client.query(`INSERT INTO users (id, is_anonymous) VALUES ($1, false)`, [userId]);
        await client.query(
          `INSERT INTO users_auth (user_id, email, password_hash) VALUES ($1, $2, $3)`,
          [userId, email, passwordHash]
        );
        return createSession(client, userId, meta);
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new HttpError(409, 'EMAIL_EXISTS', 'Email already registered');
      }
      throw err;
    }

    setSessionCookie(res, rawToken);
    res.status(201).json({ status: 'ok', userId, email });
  })
);

// ── POST /auth/login ─────────────────────────────────────────────────────────
router.post(
  '/login',
  (req: Request, _res: Response, next: NextFunction): void => {
    if (parseLoginInput(req) === null) {
      next(new HttpError(400, 'INVALID_INPUT', 'email and password are required'));
      return;
    }
    next();
  },
  rateLimit({ name: 'auth:login-ip', limit: 60, windowSec: FIFTEEN_MINUTES }),
  rateLimit({
    name: 'auth:login',
    limit: 10,
    windowSec: FIFTEEN_MINUTES,
    key: (req) => parseLoginInput(req)?.email ?? null,
  }),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const input = parseLoginInput(req);
    if (input === null) {
      throw new HttpError(400, 'INVALID_INPUT', 'email and password are required');
    }
    const { email, password } = input;

    const pool = getPool();
    if (pool === null) throw dbUnavailable();

    const ip = getClientIp(req);
    const userAgent = getUserAgent(req);

    // Over-long input cannot belong to any account: answer without hashing.
    if (email.length > EMAIL_MAX || password.length > PASSWORD_MAX) {
      await recordLoginEvent(pool, {
        userId: null, email, success: false, ip, userAgent, failureReason: 'input_too_long',
      });
      throw invalidCredentials();
    }

    const lookup = await pool.query<CredentialsRow>(
      `SELECT ua.user_id, ua.email, ua.password_hash
       FROM users_auth ua
       JOIN users u ON u.id = ua.user_id
       WHERE LOWER(ua.email) = $1
         AND u.deleted_at IS NULL
       LIMIT 1`,
      [email]
    );
    const credentials = lookup.rows[0] ?? null;

    let success = false;
    if (credentials !== null) {
      success = await verifyPassword(credentials.password_hash, password);
    } else {
      // Same work as a real verification: timing must not reveal the account.
      await burnPasswordWork(password);
    }

    await recordLoginEvent(pool, {
      userId: credentials?.user_id ?? null,
      email,
      success,
      ip,
      userAgent,
      failureReason: success ? null : credentials !== null ? 'invalid_password' : 'user_not_found',
    });

    if (credentials === null || !success) {
      // Generic message — never reveal whether the e-mail exists.
      throw invalidCredentials();
    }

    const rawToken = await createSession(pool, credentials.user_id, { ip, userAgent });

    setSessionCookie(res, rawToken);
    res.status(200).json({ status: 'ok', userId: credentials.user_id, email: credentials.email });
  })
);

// ── GET /auth/me ─────────────────────────────────────────────────────────────
router.get(
  '/me',
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const raw = readSessionCookie(req);
    if (raw === null) throw new HttpError(401, 'NO_SESSION', 'Not authenticated');

    const pool = getPool();
    if (pool === null) throw dbUnavailable();

    const session = await getSession(pool, raw);
    if (session === null) {
      clearSessionCookie(res);
      throw new HttpError(401, 'SESSION_INVALID', 'Session expired or revoked');
    }

    const result = await pool.query<{
      id: string;
      is_anonymous: boolean;
      display_name: string | null;
      email: string | null;
      email_verified: boolean | null;
    }>(
      `SELECT u.id, u.is_anonymous, u.display_name, ua.email, ua.email_verified
       FROM users u
       LEFT JOIN users_auth ua ON ua.user_id = u.id
       WHERE u.id = $1
         AND u.deleted_at IS NULL
       LIMIT 1`,
      [session.user_id]
    );

    const user = result.rows[0];
    if (!user) {
      clearSessionCookie(res);
      throw new HttpError(401, 'USER_NOT_FOUND', 'User not found');
    }

    res.status(200).json({
      userId: user.id,
      email: user.email ?? null,
      emailVerified: user.email_verified === true,
      displayName: user.display_name ?? null,
      isAnonymous: user.is_anonymous,
      sessionExpiresAt: session.expires_at,
    });
  })
);

// ── POST /auth/logout ────────────────────────────────────────────────────────
router.post(
  '/logout',
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const raw = readSessionCookie(req);
    const pool = getPool();

    // The cookie is cleared whenever the request presented it — in any form,
    // even one that does not parse as a session token — and whatever happens
    // next: signing out of this device must work even when the database is
    // unreachable.
    //
    // A request WITHOUT the cookie gets no Set-Cookie at all. The cookie is
    // SameSite=Lax, so a cross-site form POST arrives without it; answering
    // that with a clearing Set-Cookie would let any website sign the visitor
    // out (the browser applies Set-Cookie from a top-level navigation).
    if (sessionCookiePresented(req)) clearSessionCookie(res);

    if (raw !== null && pool !== null) {
      try {
        await revokeSession(pool, raw);
      } catch (err) {
        logWarn(req, 'logout: session revocation failed', err);
      }
    }

    res.status(200).json({ status: 'ok' });
  })
);

// ── POST /auth/logout-all ────────────────────────────────────────────────────
router.post(
  '/logout-all',
  authenticated,
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const userId = sessionUserId(req);
    const pool = getPool();
    if (pool === null) throw dbUnavailable();

    const revoked = await revokeAllSessions(pool, userId);

    clearSessionCookie(res);
    res.status(200).json({ status: 'ok', revoked });
  })
);

// ── POST /auth/change-password ───────────────────────────────────────────────
router.post(
  '/change-password',
  authenticated,
  rateLimit({
    name: 'auth:change-password',
    limit: 10,
    windowSec: ONE_HOUR,
    key: (req) => req.sessionUserId ?? null,
    ignoreIp: true,
  }),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const userId = sessionUserId(req);
    const body = bodyOf(req);
    const currentPassword = body['currentPassword'];
    const newPassword = body['newPassword'];

    if (
      typeof currentPassword !== 'string' || currentPassword === '' ||
      typeof newPassword !== 'string' || newPassword === ''
    ) {
      sendValidationError(req, res, 'currentPassword and newPassword are required');
      return;
    }
    if (newPassword.length < PASSWORD_MIN) {
      sendValidationError(req, res, `new password must be at least ${PASSWORD_MIN} characters`);
      return;
    }
    if (newPassword.length > PASSWORD_MAX) {
      sendValidationError(req, res, `new password must be at most ${PASSWORD_MAX} characters`);
      return;
    }
    if (newPassword === currentPassword) {
      sendValidationError(req, res, 'new password must be different from the current password');
      return;
    }

    const pool = getPool();
    if (pool === null) throw dbUnavailable();

    const credentials = await findCredentialsByUserId(pool, userId);
    const verified =
      credentials !== null &&
      currentPassword.length <= PASSWORD_MAX &&
      (await verifyPassword(credentials.password_hash, currentPassword));
    if (!verified) throw invalidCredentials('Current password is incorrect');

    const newHash = await hashPassword(newPassword);
    const keepSessionId = req.sessionId ?? null;

    // New hash + revocation of every OTHER session succeed or fail together:
    // a stolen session must not outlive the password it was created with.
    await withTransaction(pool, async (client) => {
      await client.query(`UPDATE users_auth SET password_hash = $2 WHERE user_id = $1`, [
        userId,
        newHash,
      ]);
      await revokeAllSessions(client, userId, keepSessionId);
    });

    res.status(200).json({ status: 'ok' });
  })
);

// ── DELETE /auth/account ─────────────────────────────────────────────────────
router.delete(
  '/account',
  authenticated,
  rateLimit({
    name: 'auth:delete-account',
    limit: 10,
    windowSec: ONE_HOUR,
    key: (req) => req.sessionUserId ?? null,
    ignoreIp: true,
  }),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const userId = sessionUserId(req);
    const password = bodyOf(req)['password'];

    const pool = getPool();
    if (pool === null) throw dbUnavailable();

    const credentials = await findCredentialsByUserId(pool, userId);
    const verified =
      credentials !== null &&
      typeof password === 'string' &&
      password !== '' &&
      password.length <= PASSWORD_MAX &&
      (await verifyPassword(credentials.password_hash, password));
    if (credentials === null || !verified) throw invalidCredentials('Password is incorrect');

    const email = credentials.email.toLowerCase();

    // login_events keeps the attempted e-mail and is only SET NULL by the FK,
    // so it is purged explicitly. Everything else that belongs to the user
    // (users_auth, sessions, worship_log, sync_cursors, idempotency_keys,
    // user_state) goes with the ON DELETE CASCADE; reports.user_id becomes NULL.
    await withTransaction(pool, async (client) => {
      await client.query(`DELETE FROM login_events WHERE user_id = $1`, [userId]);
      await client.query(`DELETE FROM login_events WHERE LOWER(email_attempted) = $1`, [email]);
      await client.query(`DELETE FROM users WHERE id = $1`, [userId]);
    });

    clearSessionCookie(res);
    res.status(200).json({ status: 'ok' });
  })
);

export { router as authRouter };
