/**
 * ZAD API — local env file loader (self-hosted / local development only).
 *
 * Import this module FIRST in server.ts, before anything that reads
 * process.env at import time (config/index.ts). On Vercel the environment is
 * injected by the platform and this module does nothing.
 *
 * Loads .env.local then .env from the working directory. Variables that are
 * already set in the real environment are never overridden.
 */
import { existsSync } from 'fs';
import path from 'path';

if (!process.env['VERCEL']) {
  for (const file of ['.env.local', '.env']) {
    const p = path.resolve(process.cwd(), file);
    if (!existsSync(p)) continue;
    try {
      process.loadEnvFile(p);
    } catch (err) {
      process.stderr.write(
        `Could not load ${file}: ${err instanceof Error ? err.message : String(err)}\n`
      );
    }
  }
}
