/**
 * Wraps an async route handler so a rejected promise is forwarded to the
 * Express error pipeline instead of becoming an unhandled rejection.
 *
 * Express 5 forwards rejected promises automatically, but wrapping keeps the
 * behaviour explicit and works identically on any Express version.
 */

import type { NextFunction, Request, RequestHandler, Response } from 'express';

export type AsyncRequestHandler = (
  req: Request,
  res: Response,
  next: NextFunction,
) => Promise<unknown>;

export function asyncHandler(handler: AsyncRequestHandler): RequestHandler {
  return (req, res, next) => {
    handler(req, res, next).catch(next);
  };
}
