/**
 * Shared fixed-window rate limiter backed by MongoDB.
 *
 * Vercel/serverless deployments can run several independent API instances, so
 * an in-memory limiter would let a user multiply their quota by hitting
 * different instances. This limiter stores each window bucket in MongoDB and
 * increments it with one atomic `findOneAndUpdate` (`$inc` + upsert), so
 * concurrent requests — even across instances — cannot bypass the limit.
 *
 * Expiration is logical and exact: `_id` includes the fixed window start, so a
 * new window always starts with a fresh bucket regardless of when MongoDB's
 * TTL monitor removes old documents. A TTL index on `expiresAt` (with a grace
 * period) eventually cleans up inactive buckets.
 */

import type { Request, RequestHandler } from 'express';

import { COLLECTIONS, db } from '../db/collections.js';
import { ApiError, logger } from '../utils/index.js';

interface RateLimitBucketDocument {
  _id: string;
  count: number;
  createdAt: Date;
  expiresAt: Date;
}

export interface MongoRateLimitOptions {
  windowMs: number;
  max: number;
  keyPrefix: string;
  /** Bucket identity resolver, e.g. the authenticated user id. */
  key: (req: Request) => string;
}

const MIN_TTL_GRACE_MS = 60_000;

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 11000
  );
}

export function mongoRateLimit(options: MongoRateLimitOptions): RequestHandler {
  const windowMs = Math.max(1, Math.floor(options.windowMs));
  const max = Math.max(1, Math.floor(options.max));
  const buckets = () =>
    db().collection<RateLimitBucketDocument>(COLLECTIONS.rateLimitBuckets);

  return (req, res, next) => {
    void (async () => {
      try {
        const now = Date.now();
        const windowStart = Math.floor(now / windowMs) * windowMs;
        const identity = options.key(req) || req.ip || 'unknown';
        const bucketId = `${options.keyPrefix}:${identity}:${windowStart}`;
        const windowEnd = windowStart + windowMs;
        const expiresAt = new Date(windowEnd + Math.max(MIN_TTL_GRACE_MS, windowMs));

        let document: RateLimitBucketDocument | null = null;

        // Concurrent first requests in a new window can race on the upsert;
        // MongoDB lets one insert win and rejects the loser with E11000, which
        // is immediately retried as an atomic increment on the existing bucket.
        for (let attempt = 0; attempt < 2; attempt += 1) {
          try {
            document = await buckets().findOneAndUpdate(
              { _id: bucketId },
              {
                $inc: { count: 1 },
                $setOnInsert: { createdAt: new Date(now), expiresAt },
              },
              { upsert: true, returnDocument: 'after' },
            );
            break;
          } catch (error) {
            if (attempt === 0 && isDuplicateKeyError(error)) continue;
            throw error;
          }
        }

        if (!document) {
          throw new Error('Rate-limit bucket update did not return a document.');
        }

        if (document.count > max) {
          const retryAfterSeconds = Math.max(1, Math.ceil((windowEnd - now) / 1000));
          res.setHeader('Retry-After', String(retryAfterSeconds));
          next(
            ApiError.tooManyRequests('Too many requests. Please slow down and try again shortly.', {
              retryAfterSeconds,
            }),
          );
          return;
        }

        next();
      } catch (error) {
        // Fail closed: if the shared limiter store is unavailable, do not let
        // provider-backed requests through without quota enforcement.
        logger.error(
          'Shared rate limiter unavailable.',
          error instanceof Error ? error.name : 'unknown error',
        );
        next(
          new ApiError('The service is temporarily unavailable. Please try again shortly.', {
            statusCode: 503,
            details: { code: 'RATE_LIMIT_UNAVAILABLE' },
          }),
        );
      }
    })();
  };
}
