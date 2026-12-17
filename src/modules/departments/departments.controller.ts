import type { Request, Response } from 'express';

import { authOf, validatedBody } from '../../middlewares/index.js';
import { recordAudit } from '../../services/audit.service.js';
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
export async function createDepartmentController(req: Request, res: Response): Promise<void> {
  const auth = authOf(req);
  const body = validatedBody<CreateDepartmentInput>(res);
  const department = await createDepartment(body);

  await recordAudit({
    actorId: auth.userId,
    actorEmail: auth.email,
    action: 'DEPARTMENT_CREATED',
    targetType: 'DEPARTMENT',
    targetId: department._id,
    meta: { name: department.name, slug: department.slug },
  });

  sendSuccess(res, { statusCode: 201, message: 'Department created', data: department });
}

/** `PATCH /api/departments/:id` — admin only. */
export async function updateDepartmentController(req: Request, res: Response): Promise<void> {
  const auth = authOf(req);
  const body = validatedBody<UpdateDepartmentInput>(res);
  const department = await updateDepartment(String(req.params.id), body);

  await recordAudit({
    actorId: auth.userId,
    actorEmail: auth.email,
    action: 'DEPARTMENT_UPDATED',
    targetType: 'DEPARTMENT',
    targetId: department._id,
    meta: { fields: Object.keys(body), name: department.name, slug: department.slug },
  });

  sendSuccess(res, { statusCode: 200, message: 'Department updated', data: department });
}

/** `DELETE /api/departments/:id` — admin only. */
export async function deleteDepartmentController(req: Request, res: Response): Promise<void> {
  const auth = authOf(req);
  const id = String(req.params.id);
  await deleteDepartment(id);

  await recordAudit({
    actorId: auth.userId,
    actorEmail: auth.email,
    action: 'DEPARTMENT_DELETED',
    targetType: 'DEPARTMENT',
    targetId: id,
  });

  sendSuccess(res, { statusCode: 200, message: 'Department deleted', data: { id } });
}