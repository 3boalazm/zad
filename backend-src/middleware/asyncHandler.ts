/**
 * ZAD API — asyncHandler
 *
 * Express 4 does not forward a rejected promise from an async handler to the
 * error middleware: the request hangs and the rejection is unhandled (on a
 * serverless instance that kills the function). Wrap EVERY async route
 * handler / middleware with this helper:
 *
 *   router.post('/x', asyncHandler(async (req, res) => { ... }));
 */
import { NextFunction, Request, RequestHandler, Response } from 'express';

type AsyncRequestHandler = (
  req: Request,
  res: Response,
  next: NextFunction
) => Promise<unknown>;

export function asyncHandler(fn: AsyncRequestHandler): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    Promise.resolve()
      .then(() => fn(req, res, next))
      .catch(next);
  };
}
