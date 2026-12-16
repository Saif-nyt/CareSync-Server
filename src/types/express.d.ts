/**
 * Express `Request` augmentation.
 *
 * `req.auth` is populated only by `optionalAuth` / `requireAuth`, i.e. from a
 * session that Better Auth has validated against the database.
 */

import type { AuthSession } from '../config/auth.js';

declare global {
  namespace Express {
    interface Request {
      auth?: AuthSession;
    }
  }
}

export {};