/**
 * Simple in-memory fixed-window rate limiter.
 *
 * Good for single-instance limits such as protecting the auth surface from
 * credential stuffing. It is NOT reliable across serverless instances — the
 * AI assistant's per-user chat limit uses the MongoDB-backed `mongoRateLimit`
 * middleware instead so instances share one atomic quota. Booking/payment
 * limits are unaffected and continue using their existing logic.
 */

import type { Request, RequestHandler } from 'express';

import { env } from '../config/index.js';
import { ApiError } from '../utils/index.js';

interface Bucket {
  count: number;
  resetAt: number;
}

export function rateLimit(options?: {
  windowMs?: number;
  max?: number;
  keyPrefix?: string;
  /**
   * Optional bucket key resolver. Defaults to the client IP. Authenticated
   * per-user buckets (for example the AI assistant) pass `req.auth.userId`.
   */
  key?: (req: Request) => string;
}): RequestHandler {
  const windowMs = options?.windowMs ?? env.RATE_LIMIT_WINDOW_MS;
  const max = options?.max ?? env.RATE_LIMIT_MAX;
  const buckets = new Map<string, Bucket>();

  // Periodically drop expired buckets so the map cannot grow without bound.
  const sweep = setInterval(
    () => {
      const now = Date.now();
      for (const [key, bucket] of buckets) {
        if (bucket.resetAt <= now) buckets.delete(key);
      }
    },
    Math.max(windowMs, 30_000),
  );
  sweep.unref();

  return (req, _res, next) => {
    const identity = options?.key ? options.key(req) : (req.ip ?? 'unknown');
    const key = `${options?.keyPrefix ?? 'global'}:${identity}`;
    const now = Date.now();
    const bucket = buckets.get(key);

    if (!bucket || bucket.resetAt <= now) {
      buckets.set(key, { count: 1, resetAt: now + windowMs });
      next();
      return;
    }

    bucket.count += 1;

    if (bucket.count > max) {
      next(ApiError.tooManyRequests('Too many requests. Please slow down and try again shortly.'));
      return;
    }

    next();
  };
}