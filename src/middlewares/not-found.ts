/**
 * 404 handler for unmatched routes.
 *
 * Registered after all routers and before the error handler, so any unknown
 * URL is turned into a `404` that flows through the same error pipeline and
 * produces the standard JSON error envelope.
 */

import type { RequestHandler } from 'express';

import { ApiError } from '../utils/index.js';

export const notFoundHandler: RequestHandler = (req, _res, next) => {
  next(ApiError.notFound(`Route ${req.method} ${req.originalUrl} not found`));
};
