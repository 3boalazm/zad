/**
 * ZAD API — Configuration
 *
 * Read once at import. On Vercel the values come from Project → Settings →
 * Environment Variables; self-hosted they come from the process environment
 * (server.ts loads .env.local / .env first).
 */

export interface AppConfig {
  port: number;
  nodeEnv: string;
  apiPrefix: string;
  /** Null when no database URL is set — pool is not created, DB routes answer 503 */
  databaseUrl: string | null;
  serviceName: string;
  /** True on Vercel (any environment) */
  isVercel: boolean;
  /** True when responses must be production-safe (no stacks, Secure cookies) */
  isProduction: boolean;
  /** Groq key for the AI assistant proxy. Null = AI route answers 503 */
  groqApiKey: string | null;
  /** Shared secret Vercel Cron sends as `Authorization: Bearer <secret>` */
  cronSecret: string | null;
}

function getEnv(key: string, fallback?: string): string {
  const value = process.env[key];
  if (value !== undefined && value !== '') return value;
  if (fallback !== undefined) return fallback;
  throw new Error(`Missing required environment variable: ${key}`);
}

function getOptionalEnv(key: string): string | null {
  const value = process.env[key];
  return value !== undefined && value !== '' ? value : null;
}

function parsePort(raw: string): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 65535) {
    throw new Error(`Invalid PORT "${raw}": must be an integer between 1 and 65535`);
  }
  return n;
}

function parseApiPrefix(raw: string): string {
  if (!raw.startsWith('/')) {
    throw new Error(`Invalid API_PREFIX "${raw}": must start with "/"`);
  }
  return raw.length > 1 ? raw.replace(/\/+$/, '') : raw;
}

/**
 * Validates the database URL format if provided.
 * Accepts postgresql:// and postgres:// schemes.
 * Does NOT test connectivity — that happens on first query.
 * Returns null if not set (pool will not be created).
 */
function parseDatabaseUrl(raw: string | null): string | null {
  if (raw === null) return null;
  if (!raw.startsWith('postgresql://') && !raw.startsWith('postgres://')) {
    throw new Error(
      'Invalid DATABASE_URL: must start with postgresql:// or postgres://'
    );
  }
  return raw;
}

/**
 * Runtime database URL.
 * DATABASE_URL is canonical. POSTGRES_URL is accepted as a fallback because
 * the Vercel Marketplace Postgres integrations (Neon) inject both names; the
 * pooled URL is the right one for request handling.
 */
function resolveDatabaseUrl(): string | null {
  return getOptionalEnv('DATABASE_URL') ?? getOptionalEnv('POSTGRES_URL');
}

export function loadConfig(): AppConfig {
  const nodeEnv = getEnv('NODE_ENV', 'development');
  const isVercel = process.env['VERCEL'] === '1';
  const vercelEnv = process.env['VERCEL_ENV'] ?? '';
  return {
    port: parsePort(getEnv('PORT', '4010')),
    nodeEnv,
    apiPrefix: parseApiPrefix(getEnv('API_PREFIX', '/api/v1')),
    databaseUrl: parseDatabaseUrl(resolveDatabaseUrl()),
    serviceName: 'zad-api',
    isVercel,
    // Deployed Vercel environments are always HTTPS and public, whatever
    // NODE_ENV says. `vercel dev` reports VERCEL_ENV=development.
    isProduction: nodeEnv === 'production' || (isVercel && vercelEnv !== 'development'),
    groqApiKey: getOptionalEnv('GROQ_API_KEY'),
    cronSecret: getOptionalEnv('CRON_SECRET'),
  };
}

export const config = loadConfig();
