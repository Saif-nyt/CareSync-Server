import { Router } from 'express';
import type { Request, Response } from 'express';

import { asyncHandler, sendSuccess } from '../../utils/index.js';
import { getPublicTrustOverview } from './public.service.js';

async function trustOverview(_req: Request, res: Response): Promise<void> {
  const overview = await getPublicTrustOverview();
  sendSuccess(res, { statusCode: 200, message: 'Platform trust overview', data: overview });
}

/** Public, read-only platform trust metrics and approved patient testimonials. */
export const publicRoutes: Router = Router();

publicRoutes.get('/trust', asyncHandler(trustOverview));
