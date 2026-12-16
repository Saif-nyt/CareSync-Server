/**
 * Central error-handling middleware.
 *
 * Every error raised in the request pipeline — synchronous, asynchronous, from
 * a middleware, or explicitly forwarded with `next(error)` — ends up here and is
 * converted into the standard error envelope. It must be registered last.
 */

import type { ErrorRequestHandler } from 'express';
import { ZodError } from 'zod';

import { env } from '../config/index.js';
import type { ApiErrorDetails } from '../types/index.js';
import { ApiError, logger, sendError } from '../utils/index.js';

interface NormalizedError {
  statusCode: number;
  message: string;
  details?: ApiErrorDetails;
  /** Whether the raw error should be logged with a stack trace. */
  isOperational: boolean;
}

/** `express.json()` throws a SyntaxError carrying the unparsed `body`. */
function isBodyParserError(error: unknown): error is SyntaxError & { body: unknown } {
  return error instanceof SyntaxError && 'body' in error;
}

export function normalizeError(error: unknown): NormalizedError {
  if (error instanceof ApiError) {
    const normalized: NormalizedError = {
      statusCode: error.statusCode,
      message: error.message,
      isOperational: error.isOperational,
    };

    if (error.details !== undefined) {
      normalized.details = error.details;
    }

    return normalized;
  }

  if (error instanceof ZodError) {
    return {
      statusCode: 400,
      message: 'Validation failed',
      details: { issues: error.issues },
      isOperational: true,
    };
  }

  if (isBodyParserError(error)) {
    return {
      statusCode: 400,
      message: 'Invalid JSON payload',
      isOperational: true,
    };
  }

  return {
    statusCode: 500,
    message: error instanceof Error ? error.message : 'Internal server error',
    isOperational: false,
  };
}

export const errorHandler: ErrorRequestHandler = (error, req, res, next) => {
  // Response already started: nothing sensible left to do but delegate.
  if (res.headersSent) {
    next(error);
    return;
  }

  const normalized = normalizeError(error);
  const context = `${req.method} ${req.originalUrl} → ${normalized.statusCode}`;

  if (normalized.statusCode >= 500) {
    logger.error(`${context} ${normalized.message}`, error);
  } else {
    logger.warn(`${context} ${normalized.message}`);
  }

  // Never leak internal failure details in production.
  const message =
    env.isProduction && normalized.statusCode >= 500
      ? 'Internal server error'
      : normalized.message;

  sendError(res, normalized.statusCode, message, normalized.details);
};
