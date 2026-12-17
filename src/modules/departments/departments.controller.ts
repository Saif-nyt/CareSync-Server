import type { Request, Response } from 'express';

import { validatedBody } from '../../middlewares/index.js';
import { sendSuccess } from '../../utils/index.js';
import {
  createDepartment,
  deleteDepartment,
  listDepartments,
  updateDepartment,
} from './departments.service.js';
import type { CreateDepartmentInput, UpdateDepartmentInput } from './departments.schema.js';

/** `GET /api/departments` — public reference data. */
export async function getDepartments(_req: Request, res: Response): Promise<void> {
  const items = await listDepartments();
  sendSuccess(res, { statusCode: 200, message: 'Departments', data: { items } });
}

/** `POST /api/departments` — admin only (validated upstream). */
export async function createDepartmentController(_req: Request, res: Response): Promise<void> {
  const body = validatedBody<CreateDepartmentInput>(res);
  const department = await createDepartment(body);
  sendSuccess(res, { statusCode: 201, message: 'Department created', data: department });
}

/** `PATCH /api/departments/:id` — admin only. */
export async function updateDepartmentController(req: Request, res: Response): Promise<void> {
  const body = validatedBody<UpdateDepartmentInput>(res);
  const department = await updateDepartment(String(req.params.id), body);
  sendSuccess(res, { statusCode: 200, message: 'Department updated', data: department });
}

/** `DELETE /api/departments/:id` — admin only. */
export async function deleteDepartmentController(req: Request, res: Response): Promise<void> {
  await deleteDepartment(String(req.params.id));
  sendSuccess(res, { statusCode: 200, message: 'Department deleted', data: { id: req.params.id } });
}