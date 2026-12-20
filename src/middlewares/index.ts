/**
 * Middlewares barrel.
 */

export {
  authOf,
  optionalAuth,
  requireAdmin,
  requireAuth,
  requireRole,
  requireVerifiedOperator,
  resolveAuthContext,
  type AuthContext,
} from './auth.middleware.js';
export { csrfProtection } from './csrf.js';
export { errorHandler, normalizeError } from './error-handler.js';
export { mongoRateLimit, type MongoRateLimitOptions } from './mongo-rate-limit.js';
export { notFoundHandler } from './not-found.js';
export { rateLimit } from './rate-limit.js';
export { validate, validatedBody, validatedQuery } from './validate.js';