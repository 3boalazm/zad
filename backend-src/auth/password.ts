/**
 * ZAD API — Password hashing utilities (argon2id)
 *
 * Parameters (OWASP recommended minimums):
 *   memory:      65536 KiB (64 MiB)
 *   passes:      3
 *   parallelism: 4
 *   salt:        16 random bytes
 *   tag:         32 bytes
 *
 * Two interchangeable backends produce and verify the SAME PHC string:
 *
 *   $argon2id$v=19$m=65536,t=3,p=4$<salt b64, no padding>$<hash b64, no padding>
 *
 *   'native'  — the "argon2" npm package (native addon). Loaded lazily inside
 *               a try/catch: a prebuilt binary that fails to load on the
 *               deployment target must not crash every route at import time.
 *   'builtin' — node:crypto argon2 (Node >= 24.7). No dependency, used when
 *               the native addon is unavailable.
 *
 * hashPassword() prefers native, then builtin. verifyPassword() accepts a hash
 * produced by either backend, so accounts survive a backend switch.
 *
 * Never store raw passwords. Never log passwords or hashes.
 */

import nodeCrypto, { randomBytes, timingSafeEqual } from 'crypto';

export type PasswordBackend = 'native' | 'builtin';

const MEMORY_KIB = 65536;
const PASSES = 3;
const PARALLELISM = 4;
const SALT_BYTES = 16;
const TAG_BYTES = 32;
const ARGON2_VERSION = 19; // 0x13 — the only version node:crypto implements

// Upper bounds accepted from a stored hash. They only guard the built-in
// verifier against a corrupted row asking for absurd resources.
const MAX_MEMORY_KIB = 1_048_576; // 1 GiB
const MAX_PASSES = 64;
const MAX_PARALLELISM = 64;
const MIN_SALT_BYTES = 8;
const MAX_SALT_BYTES = 64;
const MIN_TAG_BYTES = 16;
const MAX_TAG_BYTES = 128;

// ── Native backend ("argon2" package) ────────────────────────────────────────

type NativeArgon2 = typeof import('argon2');

/** undefined = not attempted yet, null = failed to load */
let nativeModule: NativeArgon2 | null | undefined;

function loadNative(): NativeArgon2 | null {
  if (nativeModule !== undefined) return nativeModule;
  try {
    // A literal specifier keeps the package traceable by the Vercel bundler.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('argon2') as NativeArgon2;
    nativeModule =
      typeof mod.hash === 'function' && typeof mod.verify === 'function' ? mod : null;
    if (nativeModule === null) {
      logBackendWarning('argon2 package loaded but has an unexpected shape');
    }
  } catch (err) {
    nativeModule = null;
    logBackendWarning('native argon2 addon unavailable', err);
  }
  return nativeModule;
}

function logBackendWarning(msg: string, err?: unknown): void {
  process.stderr.write(
    JSON.stringify({
      ts: new Date().toISOString(),
      level: 'warn',
      msg,
      fallback: getBuiltin() !== null ? 'builtin' : 'none',
      error: err === undefined ? undefined : err instanceof Error ? err.message : String(err),
    }) + '\n'
  );
}

// ── Built-in backend (node:crypto argon2) ────────────────────────────────────

type Argon2Variant = 'argon2id' | 'argon2i' | 'argon2d';

/** The subset of node:crypto's Argon2 parameters this module uses. */
interface BuiltinArgon2Parameters {
  message: Buffer;
  nonce: Buffer;
  parallelism: number;
  tagLength: number;
  memory: number;
  passes: number;
}

type BuiltinArgon2 = (
  algorithm: Argon2Variant,
  parameters: BuiltinArgon2Parameters,
  callback: (err: Error | null, derivedKey: Buffer) => void
) => void;

/**
 * crypto.argon2 exists from Node 24.7. It is looked up at runtime through a
 * narrow local type so this file compiles against any @types/node version.
 */
function getBuiltin(): BuiltinArgon2 | null {
  const candidate = (nodeCrypto as unknown as { argon2?: unknown }).argon2;
  return typeof candidate === 'function' ? (candidate as BuiltinArgon2) : null;
}

function builtinDerive(
  fn: BuiltinArgon2,
  variant: Argon2Variant,
  parameters: BuiltinArgon2Parameters
): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    try {
      fn(variant, parameters, (err, derivedKey) => {
        if (err) reject(err);
        else resolve(derivedKey);
      });
    } catch (err) {
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

function toPhcBase64(buf: Buffer): string {
  return buf.toString('base64').replace(/=+$/, '');
}

const PHC_B64_RE = /^[A-Za-z0-9+/]+$/;

function fromPhcBase64(text: string): Buffer | null {
  // A length of 4n+1 cannot be produced by base64 encoding.
  if (!PHC_B64_RE.test(text) || text.length % 4 === 1) return null;
  return Buffer.from(text, 'base64');
}

interface ParsedHash {
  variant: Argon2Variant;
  memory: number;
  passes: number;
  parallelism: number;
  salt: Buffer;
  tag: Buffer;
}

const DECIMAL_RE = /^[1-9][0-9]{0,9}$/;

/**
 * Parses `$argon2id$v=19$m=65536,t=3,p=4$<salt>$<hash>`.
 * Returns null for anything the built-in backend cannot verify (other
 * version, extra parameters such as keyid/data, out-of-range costs).
 */
function parsePhc(encoded: string): ParsedHash | null {
  if (typeof encoded !== 'string' || encoded.length > 512) return null;
  const parts = encoded.split('$');
  if (parts.length !== 6 || parts[0] !== '') return null;

  const variant = parts[1];
  if (variant !== 'argon2id' && variant !== 'argon2i' && variant !== 'argon2d') return null;
  if (parts[2] !== `v=${ARGON2_VERSION}`) return null;

  const params = new Map<string, number>();
  for (const pair of (parts[3] ?? '').split(',')) {
    const eq = pair.indexOf('=');
    if (eq <= 0) return null;
    const name = pair.substring(0, eq);
    const value = pair.substring(eq + 1);
    if (params.has(name) || !DECIMAL_RE.test(value)) return null;
    params.set(name, Number(value));
  }
  const memory = params.get('m');
  const passes = params.get('t');
  const parallelism = params.get('p');
  if (params.size !== 3 || memory === undefined || passes === undefined || parallelism === undefined) {
    return null;
  }
  if (parallelism > MAX_PARALLELISM || passes > MAX_PASSES) return null;
  if (memory > MAX_MEMORY_KIB || memory < 8 * parallelism) return null;

  const salt = fromPhcBase64(parts[4] ?? '');
  const tag = fromPhcBase64(parts[5] ?? '');
  if (salt === null || tag === null) return null;
  if (salt.length < MIN_SALT_BYTES || salt.length > MAX_SALT_BYTES) return null;
  if (tag.length < MIN_TAG_BYTES || tag.length > MAX_TAG_BYTES) return null;

  return { variant, memory, passes, parallelism, salt, tag };
}

async function builtinHash(fn: BuiltinArgon2, raw: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const tag = await builtinDerive(fn, 'argon2id', {
    message: Buffer.from(raw, 'utf8'),
    nonce: salt,
    parallelism: PARALLELISM,
    tagLength: TAG_BYTES,
    memory: MEMORY_KIB,
    passes: PASSES,
  });
  return (
    `$argon2id$v=${ARGON2_VERSION}$m=${MEMORY_KIB},t=${PASSES},p=${PARALLELISM}` +
    `$${toPhcBase64(salt)}$${toPhcBase64(tag)}`
  );
}

async function builtinVerify(fn: BuiltinArgon2, encoded: string, raw: string): Promise<boolean> {
  const parsed = parsePhc(encoded);
  if (parsed === null) return false;
  const computed = await builtinDerive(fn, parsed.variant, {
    message: Buffer.from(raw, 'utf8'),
    nonce: parsed.salt,
    parallelism: parsed.parallelism,
    tagLength: parsed.tag.length,
    memory: parsed.memory,
    passes: parsed.passes,
  });
  return computed.length === parsed.tag.length && timingSafeEqual(computed, parsed.tag);
}

function nativeHash(mod: NativeArgon2, raw: string): Promise<string> {
  return mod.hash(raw, {
    type: mod.argon2id,
    memoryCost: MEMORY_KIB,
    timeCost: PASSES,
    parallelism: PARALLELISM,
    hashLength: TAG_BYTES,
  });
}

// ── Public API ───────────────────────────────────────────────────────────────

/** Backends usable in this process, in order of preference. */
export function availablePasswordBackends(): PasswordBackend[] {
  const out: PasswordBackend[] = [];
  if (loadNative() !== null) out.push('native');
  if (getBuiltin() !== null) out.push('builtin');
  return out;
}

/** The backend hashPassword() will use. 'none' = passwords cannot be hashed here. */
export function passwordBackend(): PasswordBackend | 'none' {
  return availablePasswordBackends()[0] ?? 'none';
}

/**
 * Hashes with one specific backend. Throws when that backend is unavailable.
 * Exposed for diagnostics and the cross-compatibility tests.
 */
export async function hashPasswordWith(backend: PasswordBackend, raw: string): Promise<string> {
  if (backend === 'native') {
    const mod = loadNative();
    if (mod === null) throw new Error('Password hashing backend "native" is not available');
    return nativeHash(mod, raw);
  }
  const fn = getBuiltin();
  if (fn === null) throw new Error('Password hashing backend "builtin" is not available');
  return builtinHash(fn, raw);
}

/**
 * Verifies with one specific backend. Returns false on mismatch, malformed
 * hash, unavailable backend or internal error — never throws.
 */
export async function verifyPasswordWith(
  backend: PasswordBackend,
  hash: string,
  raw: string
): Promise<boolean> {
  if (typeof hash !== 'string' || typeof raw !== 'string') return false;
  try {
    if (backend === 'native') {
      const mod = loadNative();
      return mod !== null && (await mod.verify(hash, raw)) === true;
    }
    const fn = getBuiltin();
    return fn !== null && (await builtinVerify(fn, hash, raw));
  } catch {
    return false;
  }
}

/**
 * Hashes a raw password with argon2id.
 * Returns a self-contained PHC string (salt + parameters included).
 * Throws when no argon2 implementation is available in this runtime.
 */
export async function hashPassword(raw: string): Promise<string> {
  const mod = loadNative();
  const fn = getBuiltin();
  if (mod !== null) {
    try {
      return await nativeHash(mod, raw);
    } catch (err) {
      if (fn === null) throw err;
      // Fall through to the built-in implementation.
    }
  }
  if (fn !== null) return builtinHash(fn, raw);
  throw new Error('No argon2 implementation available: cannot hash passwords');
}

/**
 * Verifies a raw password against a stored argon2 hash produced by either
 * backend. Returns true on match, false otherwise (wrong password, malformed
 * hash, no backend available). Never throws.
 */
export async function verifyPassword(hash: string, raw: string): Promise<boolean> {
  if (typeof hash !== 'string' || typeof raw !== 'string') return false;

  const mod = loadNative();
  if (mod !== null) {
    try {
      return (await mod.verify(hash, raw)) === true;
    } catch {
      // Malformed hash or an addon failure: let the built-in verifier decide.
    }
  }

  const fn = getBuiltin();
  if (fn === null) return false;
  try {
    return await builtinVerify(fn, hash, raw);
  } catch {
    return false;
  }
}

/**
 * Spends the same work as a real verification without a stored hash.
 * Login calls this when the e-mail is unknown so the response time does not
 * reveal whether an account exists. Never throws.
 */
export async function burnPasswordWork(raw: string): Promise<void> {
  try {
    await hashPassword(raw);
  } catch {
    // Nothing to equalise against when no backend is available.
  }
}
