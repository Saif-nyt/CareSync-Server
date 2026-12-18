import express, { Router } from 'express';

import { asyncHandler } from '../../utils/index.js';
import { stripeWebhookController } from './payments.controller.js';

/**
 * Stripe webhook receiver.
 *
 * Uses `express.raw()` so Stripe's signature is verified against the unmodified
 * request body. This router MUST be mounted before the global `express.json()`
 * body parser in `index.ts`.
 */
export const stripeWebhookRoutes: Router = Router();

stripeWebhookRoutes.post(
  '/',
  express.raw({ type: 'application/json', limit: '1mb' }),
  asyncHandler(stripeWebhookController),
);
