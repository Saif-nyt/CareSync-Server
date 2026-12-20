import { Router } from 'express';
import type { Request, Response } from 'express';
import { z } from 'zod';

import { COLLECTIONS, db, userFilter, users } from '../../db/collections.js';
import { authOf, requireAdmin, requireAuth, validate, validatedBody } from '../../middlewares/index.js';
import { recordAudit, listAuditLogs } from '../../services/audit.service.js';
import { normalizeAccountStatus, normalizeRole, ROLES } from '../../types/auth.js';
import { ApiError, asyncHandler, sendSuccess } from '../../utils/index.js';
import {
  listDoctorsForAdmin,
  setDoctorBadgeVisibility,
  setDoctorClinicAffiliation,
  setDoctorFixtureFlag,
  setVerification,
  syncDoctorAccountStatus,
} from '../doctors/doctors.service.js';
import { listAllReviews, setReviewHidden } from '../reviews/reviews.service.js';
import {
  listClinicsForAdmin,
  setClinicVerification,
  syncClinicAccountStatus,
} from '../clinics/clinics.service.js';

/* -------------------------------------------------------------------------- */
/* Practitioner verification                                                  */
/* -------------------------------------------------------------------------- */

async function listPendingDoctors(_req: Request, res: Response): Promise<void> {
  const items = await listDoctorsForAdmin('PENDING');
  sendSuccess(res, { statusCode: 200, message: 'Pending applications', data: { items } });
}

async function listAllDoctors(req: Request, res: Response): Promise<void> {
  const status = typeof req.query.status === 'string' ? req.query.status : undefined;
  const items = await listDoctorsForAdmin(status);
  sendSuccess(res, { statusCode: 200, message: 'Practitioners', data: { items } });
}

const verifySchema = z.object({
  decision: z.enum(['VERIFIED', 'REJECTED']),
  notes: z.string().trim().max(500).optional(),
});

const fixtureSchema = z.object({
  isTestFixture: z.boolean(),
});

async function setDoctorFixtureController(req: Request, res: Response): Promise<void> {
  const auth = authOf(req);
  const body = validatedBody<{ isTestFixture: boolean }>(res);

  const doctor = await setDoctorFixtureFlag(String(req.params.id), body.isTestFixture);

  await recordAudit({
    actorId: auth.userId,
    actorEmail: auth.email,
    action: body.isTestFixture ? 'DOCTOR_FIXTURE_FLAGGED' : 'DOCTOR_FIXTURE_UNFLAGGED',
    targetType: 'DOCTOR',
    targetId: doctor._id,
    meta: { doctorUserId: doctor.userId, isTestFixture: body.isTestFixture },
  });

  sendSuccess(res, {
    statusCode: 200,
    message: body.isTestFixture
      ? 'Practitioner flagged as a test fixture'
      : 'Practitioner restored to the public catalogue',
    data: doctor,
  });
}

async function verifyDoctorController(req: Request, res: Response): Promise<void> {
  const auth = authOf(req);
  const body = validatedBody<{ decision: 'VERIFIED' | 'REJECTED'; notes?: string }>(res);

  const doctor = await setVerification(String(req.params.id), body.decision, body.notes);

  await recordAudit({
    actorId: auth.userId,
    actorEmail: auth.email,
    action: body.decision === 'VERIFIED' ? 'DOCTOR_VERIFIED' : 'DOCTOR_REJECTED',
    targetType: 'DOCTOR',
    targetId: doctor._id,
    reason: body.notes,
    meta: { doctorUserId: doctor.userId },
  });

  sendSuccess(res, { statusCode: 200, message: `Application ${body.decision.toLowerCase()}`, data: doctor });
}

const clinicAffiliationSchema = z.object({
  clinicId: z.string().trim().min(1).max(80).nullable(),
});

/**
 * Admin-only clinic affiliation assignment. Only a verified, active clinic can
 * be linked; the stored affiliation is what authorises a doctor to attach
 * slots to that clinic later.
 */
async function setDoctorClinicController(req: Request, res: Response): Promise<void> {
  const auth = authOf(req);
  const body = validatedBody<{ clinicId: string | null }>(res);
  const doctor = await setDoctorClinicAffiliation(String(req.params.id), body.clinicId);

  await recordAudit({
    actorId: auth.userId,
    actorEmail: auth.email,
    action: 'DOCTOR_CLINIC_AFFILIATION_CHANGED',
    targetType: 'DOCTOR',
    targetId: doctor._id,
    meta: { doctorUserId: doctor.userId, clinicId: doctor.clinicId ?? null, clinicName: doctor.clinicName ?? null },
  });

  sendSuccess(res, {
    statusCode: 200,
    message: body.clinicId ? 'Practitioner affiliated with clinic' : 'Clinic affiliation cleared',
    data: doctor,
  });
}

const badgeSchema = z.object({ visible: z.boolean() });

/**
 * Admin-only verification badge visibility toggle. Separate from verification:
 * the practitioner's `verificationStatus` is never changed here, and an
 * unverified practitioner can never be given a badge.
 */
async function setDoctorBadgeController(req: Request, res: Response): Promise<void> {
  const auth = authOf(req);
  const body = validatedBody<{ visible: boolean }>(res);

  const doctor = await setDoctorBadgeVisibility(String(req.params.id), body.visible);

  await recordAudit({
    actorId: auth.userId,
    actorEmail: auth.email,
    action: 'DOCTOR_BADGE_VISIBILITY_CHANGED',
    targetType: 'DOCTOR',
    targetId: doctor._id,
    meta: { doctorUserId: doctor.userId, visible: body.visible },
  });

  sendSuccess(res, {
    statusCode: 200,
    message: body.visible
      ? 'Verification badge is now visible on the public profile'
      : 'Verification badge is now hidden from the public profile',
    data: doctor,
  });
}

/* -------------------------------------------------------------------------- */
/* User management                                                            */
/* -------------------------------------------------------------------------- */

function parseLimit(raw: unknown, fallback: number, max: number): number {
  const value = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : Number.NaN;
  if (!Number.isInteger(value) || value < 1) return fallback;
  return Math.min(value, max);
}

async function listUsers(req: Request, res: Response): Promise<void> {
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const role = typeof req.query.role === 'string' ? req.query.role : '';
  const limit = parseLimit(req.query.limit, 50, 100);

  const filter: Record<string, unknown> = {};

  if (q) {
    filter.$or = [
      { name: { $regex: q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' } },
      { email: { $regex: q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' } },
    ];
  }
  if (role && (ROLES as readonly string[]).includes(role)) filter.role = role;

  const items = await users()
    .find(filter)
    .project({ _id: 1, name: 1, email: 1, role: 1, providerType: 1, verificationStatus: 1, status: 1, createdAt: 1 })
    .sort({ createdAt: -1 })
    .limit(limit)
    .toArray();

  sendSuccess(res, { statusCode: 200, message: 'Users', data: { items } });
}

const roleSchema = z.object({ role: z.enum(ROLES) });

async function changeUserRole(req: Request, res: Response): Promise<void> {
  const auth = authOf(req);
  const body = validatedBody<{ role: (typeof ROLES)[number] }>(res);
  const targetId = String(req.params.id);

  if (targetId === auth.userId) {
    throw ApiError.forbidden('You cannot change your own role.');
  }

  const target = await users().findOne(userFilter(targetId));
  if (!target) throw ApiError.notFound('User not found.');

  const updated = await users().findOneAndUpdate(
    userFilter(targetId),
    { $set: { role: body.role, updatedAt: new Date() } },
    { returnDocument: 'after' },
  );

  await recordAudit({
    actorId: auth.userId,
    actorEmail: auth.email,
    action: 'USER_ROLE_CHANGED',
    targetType: 'USER',
    targetId,
    reason: `Role changed from ${normalizeRole(target.role)} to ${body.role}`,
  });

  sendSuccess(res, { statusCode: 200, message: 'Role updated', data: { id: updated?._id, role: body.role } });
}

const suspendSchema = z.object({ reason: z.string().trim().min(3).max(300) });

async function suspendUser(req: Request, res: Response): Promise<void> {
  const auth = authOf(req);
  const targetId = String(req.params.id);
  const body = validatedBody<{ reason: string }>(res);

  if (targetId === auth.userId) throw ApiError.forbidden('You cannot suspend your own account.');

  const target = await users().findOne(userFilter(targetId));
  if (!target) throw ApiError.notFound('User not found.');
  if (normalizeRole(target.role) === 'ADMIN') {
    throw ApiError.forbidden('Administrator accounts cannot be suspended from here.');
  }

  await users().updateOne(
    userFilter(targetId),
    { $set: { status: 'SUSPENDED', suspendedReason: body.reason, suspendedAt: new Date(), updatedAt: new Date() } },
  );

  // Suspension must revoke capability immediately (BR-24), including listings.
  await syncDoctorAccountStatus(targetId, 'SUSPENDED');
  await syncClinicAccountStatus(targetId, 'SUSPENDED');

  await recordAudit({
    actorId: auth.userId,
    actorEmail: auth.email,
    action: 'USER_SUSPENDED',
    targetType: 'USER',
    targetId,
    reason: body.reason,
  });

  sendSuccess(res, { statusCode: 200, message: 'Account suspended', data: { id: targetId } });
}

async function reactivateUser(req: Request, res: Response): Promise<void> {
  const auth = authOf(req);
  const targetId = String(req.params.id);

  const target = await users().findOne(userFilter(targetId));
  if (!target) throw ApiError.notFound('User not found.');

  await users().updateOne(
    userFilter(targetId),
    { $set: { status: 'ACTIVE', suspendedReason: null, suspendedAt: null, updatedAt: new Date() } },
  );

  await syncDoctorAccountStatus(targetId, 'ACTIVE');
  await syncClinicAccountStatus(targetId, 'ACTIVE');

  await recordAudit({
    actorId: auth.userId,
    actorEmail: auth.email,
    action: 'USER_REACTIVATED',
    targetType: 'USER',
    targetId,
  });

  sendSuccess(res, { statusCode: 200, message: 'Account reactivated', data: { id: targetId } });
}

async function getUser(req: Request, res: Response): Promise<void> {
  const target = await users().findOne(
    userFilter(String(req.params.id)),
    { projection: { _id: 1, name: 1, email: 1, role: 1, providerType: 1, verificationStatus: 1, status: 1, phone: 1, bio: 1, createdAt: 1 } },
  );

  if (!target) throw ApiError.notFound('User not found.');

  const doctor = await db().collection(COLLECTIONS.doctors).findOne({ userId: target._id });

  sendSuccess(res, {
    statusCode: 200,
    message: 'User',
    data: { user: { ...target, status: normalizeAccountStatus(target.status) }, doctor },
  });
}

async function getAudit(req: Request, res: Response): Promise<void> {
  const limit = parseLimit(req.query.limit, 100, 200);
  const items = await listAuditLogs(limit);
  sendSuccess(res, { statusCode: 200, message: 'Audit log', data: { items } });
}

/* -------------------------------------------------------------------------- */
/* Review moderation                                                          */
/* -------------------------------------------------------------------------- */

async function listReviewsController(req: Request, res: Response): Promise<void> {
  const limit = parseLimit(req.query.limit, 100, 200);
  const items = await listAllReviews(limit);
  sendSuccess(res, { statusCode: 200, message: 'Reviews', data: { items } });
}

const reviewModerationSchema = z.object({ hidden: z.boolean() });

async function moderateReviewController(req: Request, res: Response): Promise<void> {
  const auth = authOf(req);
  const body = validatedBody<{ hidden: boolean }>(res);
  const review = await setReviewHidden(String(req.params.id), body.hidden);

  await recordAudit({
    actorId: auth.userId,
    actorEmail: auth.email,
    action: body.hidden ? 'REVIEW_HIDDEN' : 'REVIEW_RESTORED',
    targetType: 'REVIEW',
    targetId: review._id,
    meta: { doctorId: review.doctorId, appointmentId: review.appointmentId },
  });

  sendSuccess(res, {
    statusCode: 200,
    message: body.hidden ? 'Review hidden' : 'Review restored',
    data: review,
  });
}

/* -------------------------------------------------------------------------- */
/* Clinic verification                                                        */
/* -------------------------------------------------------------------------- */

async function listClinicsController(req: Request, res: Response): Promise<void> {
  const status = typeof req.query.status === 'string' ? req.query.status : undefined;
  const items = await listClinicsForAdmin(status);
  sendSuccess(res, { statusCode: 200, message: 'Clinics', data: { items } });
}

async function verifyClinicController(req: Request, res: Response): Promise<void> {
  const auth = authOf(req);
  const body = validatedBody<{ decision: 'VERIFIED' | 'REJECTED'; notes?: string }>(res);

  const clinic = await setClinicVerification(String(req.params.id), body.decision, body.notes);

  await recordAudit({
    actorId: auth.userId,
    actorEmail: auth.email,
    action: body.decision === 'VERIFIED' ? 'CLINIC_VERIFIED' : 'CLINIC_REJECTED',
    targetType: 'CLINIC',
    targetId: clinic._id,
    reason: body.notes,
    meta: { clinicUserId: clinic.userId },
  });

  sendSuccess(res, {
    statusCode: 200,
    message: `Clinic application ${body.decision.toLowerCase()}`,
    data: clinic,
  });
}

export const adminRoutes: Router = Router();

adminRoutes.use(requireAuth, requireAdmin);

adminRoutes.get('/doctors/pending', asyncHandler(listPendingDoctors));
adminRoutes.get('/doctors', asyncHandler(listAllDoctors));
adminRoutes.post('/doctors/:id/verify', validate({ body: verifySchema }), asyncHandler(verifyDoctorController));
adminRoutes.patch('/doctors/:id/badge', validate({ body: badgeSchema }), asyncHandler(setDoctorBadgeController));
adminRoutes.patch(
  '/doctors/:id/clinic',
  validate({ body: clinicAffiliationSchema }),
  asyncHandler(setDoctorClinicController),
);
adminRoutes.patch(
  '/doctors/:id/fixture',
  validate({ body: fixtureSchema }),
  asyncHandler(setDoctorFixtureController),
);

adminRoutes.get('/users', asyncHandler(listUsers));
adminRoutes.get('/users/:id', asyncHandler(getUser));
adminRoutes.patch('/users/:id/role', validate({ body: roleSchema }), asyncHandler(changeUserRole));
adminRoutes.post('/users/:id/suspend', validate({ body: suspendSchema }), asyncHandler(suspendUser));
adminRoutes.post('/users/:id/reactivate', asyncHandler(reactivateUser));

adminRoutes.get('/clinics', asyncHandler(listClinicsController));
adminRoutes.post('/clinics/:id/verify', validate({ body: verifySchema }), asyncHandler(verifyClinicController));

adminRoutes.get('/audit-logs', asyncHandler(getAudit));

adminRoutes.get('/reviews', asyncHandler(listReviewsController));
adminRoutes.patch(
  '/reviews/:id',
  validate({ body: reviewModerationSchema }),
  asyncHandler(moderateReviewController),
);