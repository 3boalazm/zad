/**
 * ZAD API — self-hosted / local entry point.
 *
 * NOT used on Vercel (there api/index.ts exports the app and the platform
 * owns the HTTP listener). Run with `npm run dev` (compiles backend-src to
 * dist/ with tsc, then starts dist/server.js — no file watching) or with
 * `npm start` (starts an existing dist/ build).
 *
 * Startup sequence:
 *   1. Load .env.local / .env (config/loadEnv)
 *   2. Load config
 *   3. If a database URL is present → create pool → ping it
 *   4. Create Express app and bind PORT
 *   5. On SIGTERM/SIGINT → close HTTP server → close pool → exit 0
 */

import './config/loadEnv.js';
import { createApp, API_VERSION } from './app.js';
import { config } from './config/index.js';
import { getPool, getDbStatus, closePool } from './db/index.js';

async function main(): Promise<void> {
  // ── DB initialisation (optional) ─────────────────────────────────────────
  if (config.databaseUrl !== null) {
    getPool();

    const dbStatus = await getDbStatus();
    process.stdout.write(
      JSON.stringify({
        ts: new Date().toISOString(),
        level: dbStatus === 'ok' ? 'info' : 'warn',
        msg: 'DB pool initialised',
        db: dbStatus,
      }) + '\n'
    );
    // We do NOT crash on 'error' — the API starts and /health/ready returns 503.
    // This allows the process to stay alive while DB recovers.
  }

  // ── HTTP server ───────────────────────────────────────────────────────────
  const app = createApp();

  const server = app.listen(config.port, () => {
    process.stdout.write(
      JSON.stringify({
        ts: new Date().toISOString(),
        level: 'info',
        msg: 'ZAD API started',
        port: config.port,
        env: config.nodeEnv,
        apiPrefix: config.apiPrefix,
        db: config.databaseUrl ? 'pool_created' : 'not_configured',
        version: API_VERSION,
      }) + '\n'
    );
  });

  // ── Graceful shutdown ─────────────────────────────────────────────────────
  function shutdown(signal: string): void {
    process.stdout.write(
      JSON.stringify({
        ts: new Date().toISOString(),
        level: 'info',
        msg: `Received ${signal} — shutting down gracefully`,
      }) + '\n'
    );

    server.close(async () => {
      await closePool();
      process.stdout.write(
        JSON.stringify({
          ts: new Date().toISOString(),
          level: 'info',
          msg: 'HTTP server and DB pool closed',
        }) + '\n'
      );
      process.exit(0);
    });

    // Force-kill after 10 seconds if graceful shutdown hangs
    setTimeout(() => {
      process.stderr.write('Graceful shutdown timeout — forcing exit\n');
      process.exit(1);
    }, 10_000).unref();
  }

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT',  () => shutdown('SIGINT'));
}

main().catch((err: unknown) => {
  process.stderr.write(
    JSON.stringify({
      ts: new Date().toISOString(),
      level: 'fatal',
      msg: 'Failed to start server',
      error: err instanceof Error ? err.message : String(err),
    }) + '\n'
  );
  process.exit(1);
});
