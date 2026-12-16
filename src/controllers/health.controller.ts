/**
 * Health controller.
 */

import type { Request, Response } from 'express';

import { sendSuccess } from '../utils/index.js';

/** `GET /api/health` */
export function getHealth(_req: Request, res: Response): void {
  sendSuccess(res, {
    statusCode: 200,
    message: 'CareSync API is running',
    data: {
      status: 'healthy',
    },
  });
}