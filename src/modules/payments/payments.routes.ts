import { Router } from 'express';

import { requireAdmin, requireAuth, requireRole, validate } from '../../middlewares/index.js';
import { asyncHandler } from '../../utils/index.js';
import {
  createCheckoutController,
  getAppointmentPaymentsController,
  getPaymentController,
  listAdminPaymentsController,
  listMyPaymentsController,
} from './payments.controller.js';
import {
  adminPaymentListQuerySchema,
  paymentCheckoutSchema,
  paymentListQuerySchema,
} from './payments.schema.js';

/**
 * Patient & admin payment endpoints. Every route requires authentication
 * (session cookie or Bearer JWT); role and row-level authorization are
 * enforced server-side.
 */
export const paymentRoutes: Router = Router();

paymentRoutes.use(requireAuth);

paymentRoutes.post(
  '/checkout',
  requireRole('USER'),
  validate({ body: paymentCheckoutSchema }),
  asyncHandler(createCheckoutController),
);

paymentRoutes.get(
  '/me',
  validate({ query: paymentListQuerySchema }),
  asyncHandler(listMyPaymentsController),
);

paymentRoutes.get(
  '/admin',
  requireAdmin,
  validate({ query: adminPaymentListQuerySchema }),
  asyncHandler(listAdminPaymentsController),
);

paymentRoutes.get(
  '/appointment/:appointmentId',
  asyncHandler(getAppointmentPaymentsController),
);

paymentRoutes.get('/:id', asyncHandler(getPaymentController));
