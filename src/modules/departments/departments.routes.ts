import { Router } from 'express';

import { requireAdmin, requireAuth, validate } from '../../middlewares/index.js';
import { asyncHandler } from '../../utils/index.js';
import {
  createDepartmentController,
  deleteDepartmentController,
  getDepartments,
  updateDepartmentController,
} from './departments.controller.js';
import { createDepartmentSchema, updateDepartmentSchema } from './departments.schema.js';

export const departmentRoutes: Router = Router();

departmentRoutes.get('/', asyncHandler(getDepartments));

departmentRoutes.post(
  '/',
  requireAuth,
  requireAdmin,
  validate({ body: createDepartmentSchema }),
  asyncHandler(createDepartmentController),
);

departmentRoutes.patch(
  '/:id',
  requireAuth,
  requireAdmin,
  validate({ body: updateDepartmentSchema }),
  asyncHandler(updateDepartmentController),
);

departmentRoutes.delete('/:id', requireAuth, requireAdmin, asyncHandler(deleteDepartmentController));