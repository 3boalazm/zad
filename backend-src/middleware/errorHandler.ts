import { Request, Response, NextFunction } from 'express';
import { config } from '../config/index.js';
import { isDbConnectionError } from '../db/index.js';
import { HttpError } from '../lib/httpError.js';

/** PG SQLSTATEs that mean 'the client sent a value the column cannot hold'. */
const PG_INVALID_INPUT = new Set([
  '22001', // string_data_right_truncation
  '22003', // numeric_value_out_of_range
  '22007', // invalid_datetime_format
  '22008', // datetime_field_overflow
  '22021', // character_not_in_repertoire
  '22P02', // invalid_text_representation
  '22P05', // untranslatable_character (NUL in jsonb/text)
]);

/**
 * Global error handler.
 * Must be registered LAST (4-argument signature required by Express).
 *
 * Mapping:
 *   HttpError                      -> its own status / code
 *   body-parser "entity.parse.failed"  -> 400 BAD_JSON
 *   body-parser "entity.too.large"     -> 413 PAYLOAD_TOO_LARGE
 *   database unreachable           -> 503 DB_UNAVAILABLE
 *   PG invalid date / text / json  -> 400 INVALID_INPUT
 *   PG undefined table / column    -> 503 DB_SCHEMA_OUTDATED (migrations not applied)
 *   anything else                  -> err.status / err.statusCode or 500 INTERNAL_ERROR
 *
 * Every 5xx is logged to stderr with the request id (Vercel runtime logs).
 * Stack traces are only returned outside production.
 */
export function errorHandler(
  err: Error,
  req: Request,
  res: Response,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  _next: NextFunction
): void {
  const anyErr = err as Error & {
    status?: unknown;
    statusCode?: unknown;
    type?: unknown;
    code?: unknown;
  };

  let status = 500;
  let code = 'INTERNAL_ERROR';
  let message = 'An unexpected error occurred';
  let extra: Record<string, unknown> | undefined;

  if (err instanceof HttpError) {
    status = err.status;
    code = err.code;
    message = err.message;
    extra = err.extra;
    if (err.headers) {
      for (const [k, v] of Object.entries(err.headers)) res.setHeader(k, v);
    }
  } else if (anyErr.type === 'entity.parse.failed') {
    status = 400;
    code = 'BAD_JSON';
    message = 'Request body is not valid JSON';
  } else if (anyErr.type === 'entity.too.large') {
    status = 413;
    code = 'PAYLOAD_TOO_LARGE';
    message = 'Request body is too large';
  } else if (isDbConnectionError(err)) {
    status = 503;
    code = 'DB_UNAVAILABLE';
    message = 'Database is temporarily unavailable';
  } else if (typeof anyErr.code === 'string' && PG_INVALID_INPUT.has(anyErr.code)) {
    status = 400;
    code = 'INVALID_INPUT';
    message = 'Invalid value in request';
  } else if (anyErr.code === '42P01' || anyErr.code === '42703') {
    status = 503;
    code = 'DB_SCHEMA_OUTDATED';
    message = 'Database schema is not up to date';
  } else {
    const explicit =
      typeof anyErr.status === 'number' ? anyErr.status
        : typeof anyErr.statusCode === 'number' ? anyErr.statusCode
          : null;
    if (explicit !== null && explicit >= 400 && explicit <= 599) {
      status = explicit;
      if (status === 400) { code = 'BAD_REQUEST'; message = 'Bad request'; }
    }
  }

  if (status >= 500) {
    process.stderr.write(
      JSON.stringify({
        ts: new Date().toISOString(),
        level: 'error',
        msg: 'request failed',
        reqId: req.requestId,
        method: req.method,
        path: req.originalUrl?.split('?')[0],
        status,
        code,
        error: err.message,
        pgCode: typeof anyErr.code === 'string' ? anyErr.code : undefined,
        stack: err.stack,
      }) + '\n'
    );
  }

  if (res.headersSent) return;

  // The AI assistant route has a legacy contract: the frontend renders
  // 'data.text || data.error', so its errors must be a plain string even when
  // the request is rejected before the router runs (bad JSON, body too large).
  if ((req.originalUrl ?? '').startsWith('/api/gemini')) {
    res.status(status).json({ error: status >= 500 ? 'تعذّر الاتصال بالمساعد الآن. حاول مرة أخرى بعد قليل.' : 'طلب غير صالح.' });
    return;
  }

  const isDev = !config.isProduction;
  res.status(status).json({
    error: {
      code,
      message: status === 500 && isDev ? err.message : message,
      ...(extra ?? {}),
      ...(isDev && status >= 500 ? { stack: err.stack } : {}),
      reqId: req.requestId,
    },
  });
}
