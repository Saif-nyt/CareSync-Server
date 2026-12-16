/**
 * Account routes.
 *
 * Mounted at `/api/account` from `index.ts`. Kept out of `/api/auth/*` so the
 * Better Auth catch-all handler stays the only thing that owns that prefix.
 */

import { Router } from 'express';

import { getAuthOptions, getCurrentAccount, requestOperatorAccess } from '../controllers/account.controller.js';
import { requireAuth } from '../middlewares/auth.middleware.js';
import { asyncHandler } from '../utils/index.js';

export const accountRoutes: Router = Router();

accountRoutes.get('/auth-options', getAuthOptions);

// Every route below requires a valid session cookie.
accountRoutes.get('/me', requireAuth, getCurrentAccount);
accountRoutes.post('/operator-request', requireAuth, asyncHandler(requestOperatorAccess));