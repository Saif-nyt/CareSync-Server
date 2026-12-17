import type { Request, Response } from 'express';

import { authOf, validatedBody, validatedQuery } from '../../middlewares/index.js';
import { ApiError, sendSuccess } from '../../utils/index.js';
import { listPublicDoctorsForClinic } from '../doctors/doctors.service.js';
import {
  getClinicByUserId,
  getPublicClinicById,
  listPublicClinics,
  upsertClinicProfile,
} from './clinics.service.js';
import type { ClinicListQuery, UpdateClinicInput } from './clinics.schema.js';

/** `GET /api/clinics` — public directory of verified clinics. */
export async function getClinicsController(_req: Request, res: Response): Promise<void> {
  const query = validatedQuery<ClinicListQuery>(res);
  const items = await listPublicClinics(query);
  sendSuccess(res, { statusCode: 200, message: 'Clinics', data: { items } });
}

/** `GET /api/clinics/:id` — public clinic profile with affiliated doctors. */
export async function getClinicController(req: Request, res: Response): Promise<void> {
  const clinic = await getPublicClinicById(String(req.params.id));
  if (!clinic) throw ApiError.notFound('Clinic not found.');

  const doctors = await listPublicDoctorsForClinic(clinic._id);
  sendSuccess(res, { statusCode: 200, message: 'Clinic', data: { ...clinic, doctors } });
}

/** `GET /api/clinics/me/profile` — the caller's own clinic profile. */
export async function getOwnClinicController(req: Request, res: Response): Promise<void> {
  const auth = authOf(req);
  const clinic = await getClinicByUserId(auth.userId);
  sendSuccess(res, { statusCode: 200, message: 'Your clinic profile', data: clinic });
}

/** `PUT /api/clinics/me/profile` — create or update the caller's clinic profile. */
export async function saveClinicController(req: Request, res: Response): Promise<void> {
  const auth = authOf(req);

  if (auth.providerType !== 'CLINIC') {
    throw ApiError.forbidden(
      'Only accounts registered as a clinic provider can manage a clinic profile.',
    );
  }

  const body = validatedBody<UpdateClinicInput>(res);
  const clinic = await upsertClinicProfile(auth.userId, auth.name, body);
  sendSuccess(res, { statusCode: 200, message: 'Clinic profile saved', data: clinic });
}
