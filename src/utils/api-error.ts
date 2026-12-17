/**
 * Operational error type thrown by application code and translated into an
 * HTTP response by the central error-handling middleware.
 */

import type { ApiErrorDetails } from '../types/index.js';

interface ApiErrorOptions {
  statusCode?: number;
  details?: ApiErrorDetails;
  /** `true` for expected failures (404, validation, ...), `false` for bugs. */
  isOperational?: boolean;
  cause?: unknown;
}

export class ApiError extends Error {
  public readonly statusCode: number;
  public readonly details?: ApiErrorDetails;
  public readonly isOperational: boolean;

  constructor(message: string, options: ApiErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });

    this.name = 'ApiError';
    this.statusCode = options.statusCode ?? 500;
    this.isOperational = options.isOperational ?? true;

    if (options.details !== undefined) {
      this.details = options.details;
    }

    Error.captureStackTrace(this, ApiError);
  }

  static badRequest(message = 'Bad request', details?: ApiErrorDetails): ApiError {
    return new ApiError(message, { statusCode: 400, details });
  }

  static unauthorized(message = 'Unauthorized', details?: ApiErrorDetails): ApiError {
    return new ApiError(message, { statusCode: 401, details });
  }

  static forbidden(message = 'Forbidden', details?: ApiErrorDetails): ApiError {
    return new ApiError(message, { statusCode: 403, details });
  }

  static notFound(message = 'Resource not found', details?: ApiErrorDetails): ApiError {
    return new ApiError(message, { statusCode: 404, details });
  }

  static conflict(message = 'Conflict', details?: ApiErrorDetails): ApiError {
    return new ApiError(message, { statusCode: 409, details });
  }

  static internal(message = 'Internal server error', cause?: unknown): ApiError {
    return new ApiError(message, { statusCode: 500, isOperational: false, cause });
  }

  static tooManyRequests(message = 'Too many requests', details?: ApiErrorDetails): ApiError {
    return new ApiError(message, { statusCode: 429, details });
  }

  static unprocessable(message = 'Unprocessable entity', details?: ApiErrorDetails): ApiError {
    return new ApiError(message, { statusCode: 422, details });
  }
}
