import { Router } from 'express';
import type { Request, Response } from 'express';

import { authOf, requireAdmin, requireAuth, requireVerifiedOperator } from '../../middlewares/index.js';
import { asyncHandler, sendSuccess } from '../../utils/index.js';
import { getOperatorAnalytics, getPlatformAnalytics } from './analytics.service.js';

/** `GET /api/analytics/operator` — challenge CH-1. */
async function operatorAnalytics(_req: Request, res: Response): Promise<void> {
  const auth = authOf(_req);
  const analytics = await getOperatorAnalytics(auth.userId);
  sendSuccess(res, { statusCode: 200, message: 'Operator analytics', data: analytics });
}

/** `GET /api/analytics/platform` — admin overview. */
async function platformAnalytics(_req: Request, res: Response): Promise<void> {
  const analytics = await getPlatformAnalytics();
  sendSuccess(res, { statusCode: 200, message: 'Platform analytics', data: analytics });
}

export const analyticsRoutes: Router = Router();

analyticsRoutes.get(
  '/operator',
  requireAuth,
  requireVerifiedOperator,
  asyncHandler(operatorAnalytics),
);

analyticsRoutes.get(
  '/platform',
  requireAuth,
  requireAdmin,
  asyncHandler(platformAnalytics),
);