/**
 * ZAD API — client IP helpers
 *
 * On Vercel the socket peer is the platform proxy; app.ts enables
 * `trust proxy` there so req.ip is the real client address taken from
 * X-Forwarded-For. Self-hosted behind nginx set TRUST_PROXY=1.
 */
import { createHash } from 'crypto';
import { Request } from 'express';

/** Best-effort client IP, truncated so it always fits the TEXT audit columns. */
export function getClientIp(req: Request): string | null {
  const ip = req.ip ?? req.socket?.remoteAddress ?? null;
  if (!ip) return null;
  return ip.length > 64 ? ip.substring(0, 64) : ip;
}

/** Truncated User-Agent for audit columns. */
export function getUserAgent(req: Request): string | null {
  const ua = req.get('user-agent');
  return ua ? ua.substring(0, 256) : null;
}

/**
 * Stable, non-reversible key for rate-limit buckets and report de-duplication.
 * We never store raw IPs / emails in rate_limits.
 */
export function hashKey(...parts: Array<string | null | undefined>): string {
  return createHash('sha256')
    .update(parts.map((p) => p ?? '').join('|'), 'utf8')
    .digest('hex')
    .substring(0, 32);
}
