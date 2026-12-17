import { Router } from 'express';

import { requireAuth, requireRole, validate } from '../../middlewares/index.js';
import { asyncHandler } from '../../utils/index.js';
import {
  addCredentialController,
  getDoctorController,
  getOwnDoctorController,
  saveDoctorController,
  searchDoctorsController,
} from './doctors.controller.js';
import {
  credentialSchema,
  doctorSearchSchema,
  updateDoctorSchema,
} from './doctors.schema.js';

export const doctorRoutes: Router = Router();

doctorRoutes.get('/search', validate({ query: doctorSearchSchema }), asyncHandler(searchDoctorsController));

// Caller-scoped routes come before `/:key` so they are not captured by it.
doctorRoutes.get(
  '/me/profile',
  requireAuth,
  requireRole('OPERATOR', 'ADMIN'),
  asyncHandler(getOwnDoctorController),
);

doctorRoutes.put(
  '/me/profile',
  requireAuth,
  requireRole('OPERATOR', 'ADMIN'),
  validate({ body: updateDoctorSchema }),
  asyncHandler(saveDoctorController),
);

doctorRoutes.post(
  '/me/credentials',
  requireAuth,
  requireRole('OPERATOR', 'ADMIN'),
  validate({ body: credentialSchema }),
  asyncHandler(addCredentialController),
);

doctorRoutes.get('/:key', asyncHandler(getDoctorController));