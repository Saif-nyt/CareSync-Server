/**
 * Middlewares barrel.
 */

export { optionalAuth, requireAuth, requireRole, resolveSession } from './auth.middleware.js';
export { errorHandler, normalizeError } from './error-handler.js';
export { notFoundHandler } from './not-found.js';