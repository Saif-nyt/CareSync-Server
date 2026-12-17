/**
 * Express `Request` augmentation.
 *
 * `req.auth` is populated only by `optionalAuth` / `requireAuth`, from a
 * credential Better Auth has verified and a user document read from MongoDB.
 */

import type { AuthContext } from '../middlewares/auth.middleware.js';

declare global {
  namespace Express {
    interface Request {
      auth?: AuthContext;
    }
  }
}

export {};