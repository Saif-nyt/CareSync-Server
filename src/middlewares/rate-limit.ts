/**
 * Simple in-memory fixed-window rate limiter.
 *
 * Good enough for a single API instance and for protecting the auth surface
 * from credential stuffing. A shared store (Redis) would be required to make
 * this correct across multiple instances — documented rather than pretended.
 */

import type { RequestHandler } from 'express';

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
    const key = `${options?.keyPrefix ?? 'global'}:${req.ip ?? 'unknown'}`;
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