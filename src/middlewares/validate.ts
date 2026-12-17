/**
 * Request validation middleware.
 *
 * Controllers receive already-parsed, type-narrowed input. Validation failures
 * become a `400` through the central error handler with field-level detail.
 */

import type { RequestHandler } from 'express';
import type { ZodType } from 'zod';

import { ApiError } from '../utils/index.js';

interface ValidationTarget {
  body?: unknown;
  query?: unknown;
  params?: unknown;
}

/**
 * Attaches the parsed result to `res.locals.validated` so handlers stay typed
 * without mutating Express internals.
 */
export function validate<TBody = unknown, TQuery = unknown>(
  schemas: { body?: ZodType<TBody>; query?: ZodType<TQuery> },
): RequestHandler {
  return (req, res, next) => {
    const target: ValidationTarget = {};

    if (schemas.body) {
      const parsed = schemas.body.safeParse(req.body);
      if (!parsed.success) {
        next(ApiError.badRequest('Validation failed', { issues: parsed.error.issues }));
        return;
      }
      target.body = parsed.data;
    }

    if (schemas.query) {
      const parsed = schemas.query.safeParse(req.query);
      if (!parsed.success) {
        next(ApiError.badRequest('Invalid query parameters', { issues: parsed.error.issues }));
        return;
      }
      target.query = parsed.data;
    }

    res.locals.validated = target;
    next();
  };
}

/** Typed accessors for validated input. */
export function validatedBody<T>(res: { locals: Record<string, unknown> }): T {
  const bag = res.locals.validated as { body?: unknown } | undefined;
  return bag?.body as T;
}

export function validatedQuery<T>(res: { locals: Record<string, unknown> }): T {
  const bag = res.locals.validated as { query?: unknown } | undefined;
  return bag?.query as T;
}