import { Router } from 'express';
import type { Request, Response } from 'express';
import { z } from 'zod';

import { env } from '../../config/index.js';
import { COLLECTIONS, db, idsFilter, userFilter, users } from '../../db/collections.js';
import { authOf, requireAuth, validate, validatedBody } from '../../middlewares/index.js';
import { ApiError, asyncHandler, newId, sendSuccess } from '../../utils/index.js';

/** Only absolute http(s) image URLs are accepted (no javascript:/data:/credentials). */
const httpImageUrlSchema = z
  .string()
  .trim()
  .max(500)
  .refine((value) => {
    try {
      const url = new URL(value);
      return (
        (url.protocol === 'https:' || url.protocol === 'http:') &&
        !url.username &&
        !url.password &&
        (url.hostname.includes('.') || url.hostname === 'localhost')
      );
    } catch {
      return false;
    }
  }, 'Image URL must be a valid http(s) link (max 500 characters).');

const updateProfileSchema = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  phone: z.string().trim().max(32).optional().nullable(),
  bio: z.string().trim().max(500).optional().nullable(),
  imageUrl: httpImageUrlSchema.optional().nullable(),
});

const avatarSchema = z.object({
  /** Base64 payload or data URL from the browser file input. */
  image: z.string().min(32).max(4_000_000),
});

type UpdateProfileInput = z.infer<typeof updateProfileSchema>;

/** `GET /api/profile/me` — the caller's full profile, including phone and bio. */
async function getMyProfile(req: Request, res: Response): Promise<void> {
  const auth = authOf(req);
  const user = await users().findOne(userFilter(auth.userId));

  if (!user) throw ApiError.notFound('Account not found.');

  sendSuccess(res, {
    statusCode: 200,
    message: 'Profile',
    data: {
      id: auth.userId,
      name: user.name,
      email: user.email,
      phone: user.phone ?? null,
      bio: user.bio ?? null,
      image: user.image ?? null,
      role: auth.role,
      providerType: auth.providerType,
      verificationStatus: auth.verificationStatus,
    },
  });
}

/** `PATCH /api/profile` — the caller's own profile fields. */
async function updateProfile(req: Request, res: Response): Promise<void> {
  const auth = authOf(req);
  const body = validatedBody<UpdateProfileInput>(res);

  const patch: Record<string, unknown> = { updatedAt: new Date() };
  if (body.name !== undefined) patch.name = body.name;
  if (body.phone !== undefined) patch.phone = body.phone;
  if (body.bio !== undefined) patch.bio = body.bio;
  if (body.imageUrl !== undefined) patch.image = body.imageUrl;

  await users().updateOne(userFilter(auth.userId), { $set: patch });

  // Keep the practitioner profile display name in step.
  if (body.name || body.imageUrl !== undefined) {
    await db()
      .collection(COLLECTIONS.doctors)
      .updateOne(
        { userId: auth.userId },
        { $set: { ...(body.name ? { name: body.name } : {}), ...(body.imageUrl !== undefined ? { imageUrl: body.imageUrl } : {}), updatedAt: new Date() } },
      );
  }

  const updated = await users().findOne(userFilter(auth.userId));

  sendSuccess(res, {
    statusCode: 200,
    message: 'Profile updated',
    data: {
      id: auth.userId,
      name: updated?.name,
      email: updated?.email,
      phone: updated?.phone ?? null,
      bio: updated?.bio ?? null,
      image: updated?.image ?? null,
    },
  });
}

/**
 * `POST /api/profile/avatar` — uploads to ImgBB.
 *
 * The API key stays server-side. When it is not configured the endpoint fails
 * with an actionable message instead of pretending the upload worked.
 */
async function uploadAvatar(req: Request, res: Response): Promise<void> {
  const auth = authOf(req);

  if (!env.imageUploadEnabled) {
    throw ApiError.unprocessable(
      'Image uploads are not configured on this deployment. Set IMGBB_API_KEY on the API to enable them.',
    );
  }

  const body = validatedBody<{ image: string }>(res);
  const base64 = body.image.includes(',') ? body.image.split(',')[1] : body.image;

  if (!base64 || base64.length < 32) {
    throw ApiError.badRequest('The image payload could not be read.');
  }

  const form = new URLSearchParams();
  form.set('image', base64);

  const response = await fetch(`https://api.imgbb.com/1/upload?key=${env.IMGBB_API_KEY}`, {
    method: 'POST',
    body: form,
  });

  if (!response.ok) {
    throw ApiError.internal(`Image host rejected the upload (HTTP ${response.status}).`);
  }

  const payload = (await response.json()) as { data?: { url?: string; display_url?: string } };
  const url = payload.data?.display_url ?? payload.data?.url;

  if (!url) throw ApiError.internal('Image host did not return a URL.');

  await users().updateOne(userFilter(auth.userId), { $set: { image: url, updatedAt: new Date() } });
  await db()
    .collection(COLLECTIONS.doctors)
    .updateOne({ userId: auth.userId }, { $set: { imageUrl: url, updatedAt: new Date() } });

  sendSuccess(res, { statusCode: 200, message: 'Avatar updated', data: { url } });
}

/* -------------------------------------------------------------------------- */
/* Saved specialists                                                          */
/* -------------------------------------------------------------------------- */

async function saveSpecialist(req: Request, res: Response): Promise<void> {
  const auth = authOf(req);
  const doctorId = String(req.params.doctorId);

  try {
    await db()
      .collection<{ _id: string; patientId: string; doctorId: string; createdAt: Date }>(
        COLLECTIONS.savedSpecialists,
      )
      .insertOne({
        _id: newId(),
        patientId: auth.userId,
        doctorId,
        createdAt: new Date(),
      });
  } catch (error) {
    if (typeof error === 'object' && error !== null && (error as { code?: number }).code === 11000) {
      sendSuccess(res, { statusCode: 200, message: 'Already saved', data: { doctorId, saved: true } });
      return;
    }
    throw error;
  }

  sendSuccess(res, { statusCode: 201, message: 'Saved', data: { doctorId, saved: true } });
}

async function unsaveSpecialist(req: Request, res: Response): Promise<void> {
  const auth = authOf(req);
  await db()
    .collection(COLLECTIONS.savedSpecialists)
    .deleteOne({ patientId: auth.userId, doctorId: String(req.params.doctorId) });

  sendSuccess(res, { statusCode: 200, message: 'Removed', data: { doctorId: req.params.doctorId, saved: false } });
}

async function listSaved(req: Request, res: Response): Promise<void> {
  const auth = authOf(req);

  const saved = await db()
    .collection(COLLECTIONS.savedSpecialists)
    .find({ patientId: auth.userId })
    .sort({ createdAt: -1 })
    .toArray();

  const ids = saved.map((row) => String(row.doctorId));
  const doctors = ids.length
    ? await db().collection(COLLECTIONS.doctors).find(idsFilter(ids)).toArray()
    : [];

  sendSuccess(res, { statusCode: 200, message: 'Saved specialists', data: { items: doctors } });
}

export const profileRoutes: Router = Router();

profileRoutes.use(requireAuth);

profileRoutes.get('/me', asyncHandler(getMyProfile));
profileRoutes.patch('/', validate({ body: updateProfileSchema }), asyncHandler(updateProfile));
profileRoutes.post('/avatar', validate({ body: avatarSchema }), asyncHandler(uploadAvatar));

profileRoutes.get('/saved', asyncHandler(listSaved));
profileRoutes.post('/saved/:doctorId', asyncHandler(saveSpecialist));
profileRoutes.delete('/saved/:doctorId', asyncHandler(unsaveSpecialist));