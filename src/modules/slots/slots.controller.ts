import type { Request, Response } from 'express';

import { authOf, validatedBody, validatedQuery } from '../../middlewares/index.js';
import { sendSuccess } from '../../utils/index.js';
import {
  createSlot,
  deleteSlot,
  listClinicAffiliations,
  listPublicSlots,
  listSlots,
  updateSlot,
} from './slots.service.js';
import type { CreateSlotInput, SlotQuery, UpdateSlotInput } from './slots.schema.js';

/** `GET /api/slots` — availability listing (public, filters optional). */
export async function getSlots(req: Request, res: Response): Promise<void> {
  const query = validatedQuery<SlotQuery>(res);

  if (req.params.doctorId) {
    const items = await listPublicSlots(String(req.params.doctorId), query.limit);
    sendSuccess(res, { statusCode: 200, message: 'Availability', data: { items } });
    return;
  }

  const items = await listSlots(query, req.auth);
  sendSuccess(res, { statusCode: 200, message: 'Availability', data: { items } });
}

/** `GET /api/slots/me/affiliations` — clinics the calling doctor may assign to slots. */
export async function getClinicAffiliationsController(req: Request, res: Response): Promise<void> {
  const auth = authOf(req);
  const items = await listClinicAffiliations(auth.userId);
  sendSuccess(res, { statusCode: 200, message: 'Clinic affiliations', data: { items } });
}

/** `POST /api/slots` — operator only; doctor identity comes from the session. */
export async function createSlotController(_req: Request, res: Response): Promise<void> {
  const auth = authOf(_req);
  const body = validatedBody<CreateSlotInput>(res);
  const slot = await createSlot(auth.userId, body);
  sendSuccess(res, { statusCode: 201, message: 'Availability added', data: slot });
}

/** `PATCH /api/slots/:id` — owning operator only. */
export async function updateSlotController(req: Request, res: Response): Promise<void> {
  const auth = authOf(req);
  const body = validatedBody<UpdateSlotInput>(res);
  const slot = await updateSlot(auth.userId, String(req.params.id), body);
  sendSuccess(res, { statusCode: 200, message: 'Availability updated', data: slot });
}

/** `DELETE /api/slots/:id` — owning operator only. */
export async function deleteSlotController(req: Request, res: Response): Promise<void> {
  const auth = authOf(req);
  await deleteSlot(auth.userId, String(req.params.id));
  sendSuccess(res, { statusCode: 200, message: 'Availability removed', data: { id: req.params.id } });
}