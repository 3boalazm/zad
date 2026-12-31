/**
 * ZAD API — HttpError
 *
 * Throw from any handler (or call next(new HttpError(...))) to produce a
 * JSON error response with a stable machine-readable code:
 *
 *   { "error": { "code": "INVALID_INPUT", "message": "...", "reqId": "..." } }
 *
 * The global errorHandler recognises this class.
 */
export class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  /** Optional extra fields merged into the `error` object of the response */
  readonly extra: Record<string, unknown> | undefined;
  /** Optional response headers (e.g. Retry-After) */
  readonly headers: Record<string, string> | undefined;

  constructor(
    status: number,
    code: string,
    message: string,
    options: { extra?: Record<string, unknown>; headers?: Record<string, string> } = {}
  ) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    this.extra = options.extra;
    this.headers = options.headers;
  }
}

export function dbUnavailable(message = 'Database not configured'): HttpError {
  return new HttpError(503, 'DB_UNAVAILABLE', message);
}
