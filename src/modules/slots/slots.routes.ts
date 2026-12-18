import { Router } from 'express';

import { optionalAuth, requireAuth, requireRole, validate } from '../../middlewares/index.js';
import { asyncHandler } from '../../utils/index.js';
import {
  createSlotController,
  deleteSlotController,
  getSlots,
  updateSlotController,
} from './slots.controller.js';
import { createSlotSchema, slotQuerySchema, updateSlotSchema } from './slots.schema.js';

export const slotRoutes: Router = Router();

slotRoutes.get('/', optionalAuth, validate({ query: slotQuerySchema }), asyncHandler(getSlots));
slotRoutes.get('/doctor/:doctorId', validate({ query: slotQuerySchema }), asyncHandler(getSlots));

slotRoutes.post(
  '/',
  requireAuth,
  requireRole('OPERATOR', 'ADMIN'),
  validate({ body: createSlotSchema }),
  asyncHandler(createSlotController),
);

slotRoutes.patch(
  '/:id',
  requireAuth,
  requireRole('OPERATOR', 'ADMIN'),
  validate({ body: updateSlotSchema }),
  asyncHandler(updateSlotController),
);

slotRoutes.delete('/:id', requireAuth, requireRole('OPERATOR', 'ADMIN'), asyncHandler(deleteSlotController));