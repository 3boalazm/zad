#!/usr/bin/env node
/**
 * ZAD — database migration runner
 *
 * Applies api/db/migrations/NNN_name.sql in order, each in its own
 * transaction, and records them in db_migrations (created by 001_init).
 * Safe to run repeatedly: applied versions are skipped, and every migration
 * file is itself idempotent.
 *
 * Usage:
 *   npm run migrate              apply pending migrations
 *   npm run migrate:status       show applied / pending, change nothing
 *   node backend-scripts/migrate.mjs --dry-run
 *   node backend-scripts/migrate.mjs --on-build   (used by `npm run build`)
 *
 * Connection string (first one that is set):
 *   MIGRATE_DATABASE_URL, DATABASE_URL_UNPOOLED, POSTGRES_URL_NON_POOLING,
 *   DATABASE_URL, POSTGRES_URL
 * Prefer the DIRECT (unpooled) URL for DDL. Locally the script also reads
 * .env.local then .env from the project root.
 *
 * --on-build is a no-op unless MIGRATE_ON_BUILD=1, and on Vercel it only runs
 * for production deployments, so previews never change the production schema.
 */
import { readdir, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const migrationsDir = path.join(root, 'api', 'db', 'migrations');

const args = new Set(process.argv.slice(2));
const statusOnly = args.has('--status');
const dryRun = args.has('--dry-run');
const onBuild = args.has('--on-build');

function log(msg) {
  process.stdout.write(`[migrate] ${msg}\n`);
}

for (const file of ['.env.local', '.env']) {
  const p = path.join(root, file);
  if (existsSync(p) && typeof process.loadEnvFile === 'function') {
    try {
      process.loadEnvFile(p);
    } catch (err) {
      log(`warning: could not read ${file}: ${err.message}`);
    }
  }
}

if (onBuild) {
  if (process.env.MIGRATE_ON_BUILD !== '1') {
    log('skipped (set MIGRATE_ON_BUILD=1 to apply migrations during build)');
    process.exit(0);
  }
  if (process.env.VERCEL === '1' && process.env.VERCEL_ENV !== 'production') {
    log(`skipped (VERCEL_ENV=${process.env.VERCEL_ENV}; build-time migrations run for production only)`);
    process.exit(0);
  }
}

const URL_VARS = [
  'MIGRATE_DATABASE_URL',
  'DATABASE_URL_UNPOOLED',
  'POSTGRES_URL_NON_POOLING',
  'DATABASE_URL',
  'POSTGRES_URL',
];
const urlVar = URL_VARS.find((name) => process.env[name]);
if (!urlVar) {
  log(`no database URL found. Set one of: ${URL_VARS.join(', ')}`);
  process.exit(onBuild ? 0 : 1);
}
// pg 8 already verifies the certificate fully for sslmode=require; say so
// explicitly (keeps the behaviour across pg 9 and silences the warning).
const connectionString = /[?&]uselibpqcompat=true(?:&|$)/.test(process.env[urlVar])
  ? process.env[urlVar]
  : process.env[urlVar].replace(/([?&]sslmode=)(?:require|prefer|verify-ca)(?=&|$)/, '$1verify-full');

function sslOption(url) {
  let host = '';
  let hasSslMode = false;
  try {
    const u = new URL(url);
    host = u.hostname.toLowerCase();
    hasSslMode = u.searchParams.has('sslmode') || u.searchParams.has('ssl');
  } catch {
    return undefined;
  }
  if (hasSslMode) return undefined; // pg honours the URL
  const mode = (process.env.DB_SSL ?? '').toLowerCase();
  if (mode === 'false' || mode === 'disable' || mode === '0') return false;
  if (mode === 'no-verify') return { rejectUnauthorized: false };
  if (mode === 'true' || mode === 'require' || mode === '1') return true;
  const local = host === 'localhost' || host === '127.0.0.1' || host === '::1' || host.endsWith('.localhost');
  return !local;
}

async function listMigrations() {
  const names = (await readdir(migrationsDir))
    .filter((n) => /^\d{3}_[A-Za-z0-9_]+\.sql$/.test(n))
    .sort();
  const seen = new Set();
  return names.map((file) => {
    const version = Number(file.slice(0, 3));
    if (seen.has(version)) throw new Error(`duplicate migration version ${version} (${file})`);
    seen.add(version);
    return { version, name: file.replace(/\.sql$/, ''), file };
  });
}

async function appliedVersions(client) {
  const reg = await client.query(`SELECT to_regclass('public.db_migrations') AS t`);
  if (reg.rows[0].t === null) return new Set();
  const rows = await client.query('SELECT version FROM db_migrations');
  return new Set(rows.rows.map((r) => Number(r.version)));
}

async function main() {
  const migrations = await listMigrations();
  if (migrations.length === 0) throw new Error(`no migration files in ${migrationsDir}`);

  const ssl = sslOption(connectionString);
  const client = new pg.Client({
    connectionString,
    connectionTimeoutMillis: 15_000,
    ...(ssl === undefined ? {} : { ssl }),
  });
  await client.connect();

  try {
    const host = (() => { try { return new URL(connectionString).hostname; } catch { return '?'; } })();
    log(`connected via ${urlVar} (host ${host})`);

    const applied = await appliedVersions(client);
    const pending = migrations.filter((m) => !applied.has(m.version));

    if (statusOnly || dryRun) {
      for (const m of migrations) {
        log(`${applied.has(m.version) ? 'applied ' : 'PENDING '} ${m.name}`);
      }
      log(`${applied.size} applied, ${pending.length} pending${dryRun ? ' (dry run, nothing changed)' : ''}`);
      return;
    }

    if (pending.length === 0) {
      log(`database is up to date (${applied.size} migrations applied)`);
      return;
    }

    for (const m of pending) {
      const sql = await readFile(path.join(migrationsDir, m.file), 'utf8');
      log(`applying ${m.name} ...`);
      await client.query('BEGIN');
      try {
        // Serialise concurrent runners (two deploys at once). Transaction-scoped
        // so it also works through a transaction-mode pooler.
        await client.query(`SELECT pg_advisory_xact_lock(hashtext('zad_db_migrations'))`);
        const again = await appliedVersions(client);
        if (again.has(m.version)) {
          await client.query('ROLLBACK');
          log(`  already applied by another runner — skipped`);
          continue;
        }
        await client.query(sql);
        await client.query(
          `INSERT INTO db_migrations (version, name) VALUES ($1, $2)
           ON CONFLICT (version) DO NOTHING`,
          [m.version, m.name]
        );
        await client.query('COMMIT');
        log(`  done`);
      } catch (err) {
        try { await client.query('ROLLBACK'); } catch { /* connection already gone */ }
        throw new Error(`migration ${m.name} failed: ${err.message}`);
      }
    }
    log(`applied ${pending.length} migration(s)`);
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  process.stderr.write(`[migrate] ERROR: ${err.message}\n`);
  process.exit(1);
});
