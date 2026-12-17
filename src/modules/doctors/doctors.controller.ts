import type { Request, Response } from 'express';

import { authOf, validatedBody, validatedQuery } from '../../middlewares/index.js';
import { ApiError, sendSuccess } from '../../utils/index.js';
import {
  addCredential,
  getDoctorByUserId,
  getPublicDoctorBySlugOrId,
  searchDoctors,
  upsertDoctorProfile,
} from './doctors.service.js';
import type {
  DoctorProfileInput,
  DoctorSearchQuery,
  UpdateDoctorInput,
} from './doctors.schema.js';

/** `GET /api/doctors/search` — public compound search (CH-4). */
export async function searchDoctorsController(req: Request, res: Response): Promise<void> {
  const query = validatedQuery<DoctorSearchQuery>(res);
  const result = await searchDoctors(query);
  void req;
  sendSuccess(res, { statusCode: 200, message: 'Practitioners', data: result });
}

/** `GET /api/doctors/:key` — public profile by id. */
export async function getDoctorController(req: Request, res: Response): Promise<void> {
  const doctor = await getPublicDoctorBySlugOrId(String(req.params.key));
  if (!doctor) throw ApiError.notFound('Practitioner not found.');
  sendSuccess(res, { statusCode: 200, message: 'Practitioner', data: doctor });
}

/** `GET /api/doctors/me/profile` — the caller's own profile (pre-verification). */
export async function getOwnDoctorController(req: Request, res: Response): Promise<void> {
  const auth = authOf(req);
  const doctor = await getDoctorByUserId(auth.userId);
  sendSuccess(res, { statusCode: 200, message: 'Your practitioner profile', data: doctor });
}

/** `PUT /api/doctors/me/profile` — create or update the caller's profile. */
export async function saveDoctorController(req: Request, res: Response): Promise<void> {
  const auth = authOf(req);
  const body = validatedBody<DoctorProfileInput | UpdateDoctorInput>(res);

  const doctor = await upsertDoctorProfile(auth.userId, auth.name, body, { email: auth.email });
  sendSuccess(res, { statusCode: 200, message: 'Practitioner profile saved', data: doctor });
}

/** `POST /api/doctors/me/credentials` — attach a licence/certificate reference. */
export async function addCredentialController(req: Request, res: Response): Promise<void> {
  const auth = authOf(req);
  const body = validatedBody<{ label: string; url: string }>(res);
  const doctor = await addCredential(auth.userId, body);
  sendSuccess(res, { statusCode: 200, message: 'Credential added', data: doctor });
}