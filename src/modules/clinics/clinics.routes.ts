import { Router } from 'express';

import { requireAuth, requireRole, validate } from '../../middlewares/index.js';
import { asyncHandler } from '../../utils/index.js';
import {
  getClinicController,
  getClinicsController,
  getOwnClinicController,
  saveClinicController,
} from './clinics.controller.js';
import { clinicListQuerySchema, updateClinicSchema } from './clinics.schema.js';

export const clinicRoutes: Router = Router();

clinicRoutes.get('/', validate({ query: clinicListQuerySchema }), asyncHandler(getClinicsController));

// Caller-scoped routes come before `/:id` so they are not captured by it.
clinicRoutes.get(
  '/me/profile',
  requireAuth,
  requireRole('OPERATOR', 'ADMIN'),
  asyncHandler(getOwnClinicController),
);

clinicRoutes.put(
  '/me/profile',
  requireAuth,
  requireRole('OPERATOR'),
  validate({ body: updateClinicSchema }),
  asyncHandler(saveClinicController),
);

clinicRoutes.get('/:id', asyncHandler(getClinicController));
