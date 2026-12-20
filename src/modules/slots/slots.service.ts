import type { Filter } from 'mongodb';

import { COLLECTIONS, db } from '../../db/collections.js';
import { ApiError, newId } from '../../utils/index.js';
import {
  getDoctorByUserId,
  getPublicDoctorBySlugOrId,
  listPublicDoctorIds,
} from '../doctors/doctors.service.js';
import { getClinicById } from '../clinics/clinics.service.js';
import type { ClinicDocument } from '../clinics/clinics.schema.js';
import {
  combineDateTime,
  formatPracticeDate,
  formatPracticeTime,
  type CreateSlotInput,
  type SlotDocument,
  type SlotQuery,
  type UpdateSlotInput,
} from './slots.schema.js';

const collection = () => db().collection<SlotDocument>(COLLECTIONS.slots);

export type PublicSlot = Omit<
  SlotDocument,
  'doctorUserId' | 'fixtureSource' | 'createdAt' | 'updatedAt'
>;

export interface SlotViewer {
  userId: string;
  role: 'USER' | 'OPERATOR' | 'ADMIN';
}

/** Strips internal provider/account metadata from public availability rows. */
function toPublicSlot(doc: SlotDocument): PublicSlot {
  const {
    doctorUserId: _doctorUserId,
    fixtureSource: _fixtureSource,
    createdAt: _createdAt,
    updatedAt: _updatedAt,
    ...rest
  } = doc;
  return rest;
}

/** Owner-scoped: the doctor is resolved from the authenticated session. */
async function requireOwnDoctor(userId: string) {
  const doctor = await getDoctorByUserId(userId);
  if (!doctor) {
    throw ApiError.badRequest('Create your practitioner profile before adding availability.');
  }
  return doctor;
}

async function resolveAuthorizedClinicId(
  doctor: { _id: string; userId: string; clinicId?: string | null },
  clinicId: string | null | undefined,
): Promise<string | null> {
  const trimmed = typeof clinicId === 'string' ? clinicId.trim() : '';
  if (!trimmed) return null;

  const clinic = await getClinicById(trimmed);
  if (!clinic) {
    throw ApiError.badRequest('The selected clinic does not exist.');
  }

  // Authorised only when the clinic is the practitioner's admin-assigned
  // affiliation (trusted stored value) or is owned by the same operator
  // account. A clinicId supplied by a client in the slot request is never
  // treated as proof of affiliation.
  const authorised = clinic.userId === doctor.userId || doctor.clinicId === trimmed;
  if (!authorised) {
    throw ApiError.forbidden('You can only assign availability to a clinic you are authorised to use.');
  }
  if (clinic.accountStatus !== 'ACTIVE' || clinic.verificationStatus !== 'VERIFIED') {
    throw ApiError.badRequest('Only approved, active clinics can be selected for availability.');
  }
  return clinic._id;
}

/** Clinics the calling doctor may attach to availability (verified + active only). */
export async function listClinicAffiliations(userId: string): Promise<
  Array<{ _id: string; name: string; city: string; area?: string | null }>
> {
  const doctor = await getDoctorByUserId(userId);
  if (!doctor) return [];

  const filter: Filter<ClinicDocument> = {
    $or: [{ userId: doctor.userId }, ...(doctor.clinicId ? [{ _id: doctor.clinicId }] : [])],
    verificationStatus: 'VERIFIED',
    accountStatus: 'ACTIVE',
  };

  const clinics = await db()
    .collection<ClinicDocument>(COLLECTIONS.clinics)
    .find(filter)
    .sort({ name: 1 })
    .toArray();

  return clinics.map((clinic) => ({
    _id: clinic._id,
    name: clinic.name,
    city: clinic.city,
    area: clinic.area ?? null,
  }));
}

async function assertNoOverlap(
  doctorId: string,
  startAt: Date,
  endAt: Date,
  excludeId?: string,
): Promise<void> {
  const filter: Filter<SlotDocument> = {
    doctorId,
    status: { $ne: 'CANCELLED' },
    startAt: { $lt: endAt },
    endAt: { $gt: startAt },
  };

  if (excludeId) filter._id = { $ne: excludeId };

  const clash = await collection().findOne(filter);

  if (clash) {
    throw ApiError.conflict(
      `This overlaps an existing slot (${clash.startAt.toISOString()} – ${clash.endAt.toISOString()}).`,
    );
  }
}

/** `POST /api/slots` — create availability. Identity comes from the session. */
export async function createSlot(userId: string, input: CreateSlotInput): Promise<SlotDocument> {
  const doctor = await requireOwnDoctor(userId);

  const startAt = combineDateTime(input.date, input.startTime);
  const endAt = combineDateTime(input.date, input.endTime);

  if (endAt <= startAt) throw ApiError.badRequest('The end time must be after the start time.');

  const minutes = (endAt.getTime() - startAt.getTime()) / 60_000;
  if (minutes < 10) throw ApiError.badRequest('A slot must be at least 10 minutes long.');
  if (minutes > 480) throw ApiError.badRequest('A slot cannot be longer than 8 hours.');

  if (startAt.getTime() <= Date.now()) {
    throw ApiError.badRequest('Availability must be in the future.');
  }

  await assertNoOverlap(doctor._id, startAt, endAt);

  // Clinic affiliation is optional (independent practitioners) and is only
  // accepted for a verified, active clinic the operator is authorised to use.
  const clinicId = await resolveAuthorizedClinicId(doctor, input.clinicId);

  const now = new Date();
  const document: SlotDocument = {
    _id: newId(),
    doctorId: doctor._id,
    doctorUserId: doctor.userId,
    doctorName: doctor.name,
    clinicId,
    departmentSlug: doctor.departmentSlug,
    startAt,
    endAt,
    fee: input.fee,
    mode: input.mode,
    status: 'AVAILABLE',
    fixtureSource: null,
    createdAt: now,
    updatedAt: now,
  };

  try {
    await collection().insertOne(document);
  } catch (error) {
    // Unique (doctorId, startAt) index caught a simultaneous insert.
    if (isDuplicateKey(error)) {
      throw ApiError.conflict('You already have a slot starting at this time.');
    }
    throw error;
  }

  return document;
}

/** `PATCH /api/slots/:id` — only the owning doctor may edit, and only while free. */
export async function updateSlot(userId: string, slotId: string, input: UpdateSlotInput): Promise<SlotDocument> {
  const doctor = await requireOwnDoctor(userId);
  const slot = await collection().findOne({ _id: slotId, doctorId: doctor._id });

  if (!slot) throw ApiError.notFound('Slot not found.');
  if (slot.status === 'BOOKED') {
    throw ApiError.conflict('This slot is booked. Cancel the appointment before editing it.');
  }
  if (slot.status === 'CANCELLED') {
    throw ApiError.conflict('This slot has been cancelled.');
  }

  const startAt =
    input.date || input.startTime
      ? combineDateTime(
          input.date ?? formatPracticeDate(slot.startAt),
          input.startTime ?? formatPracticeTime(slot.startAt),
        )
      : slot.startAt;

  const endAt =
    input.date || input.endTime
      ? combineDateTime(
          input.date ?? formatPracticeDate(slot.endAt),
          input.endTime ?? formatPracticeTime(slot.endAt),
        )
      : slot.endAt;

  if (endAt <= startAt) throw ApiError.badRequest('The end time must be after the start time.');
  if (startAt.getTime() <= Date.now()) throw ApiError.badRequest('Availability must be in the future.');

  await assertNoOverlap(doctor._id, startAt, endAt, slot._id);

  // `clinicId` is re-validated only when the caller supplies it; null clears it.
  const nextClinicId =
    input.clinicId === undefined
      ? slot.clinicId ?? null
      : await resolveAuthorizedClinicId(doctor, input.clinicId);

  const updated = await collection().findOneAndUpdate(
    { _id: slot._id },
    {
      $set: {
        startAt,
        endAt,
        fee: input.fee ?? slot.fee,
        mode: input.mode ?? slot.mode,
        clinicId: nextClinicId,
        updatedAt: new Date(),
      },
    },
    { returnDocument: 'after' },
  );

  if (!updated) throw ApiError.notFound('Slot not found.');
  return updated;
}

/** `DELETE /api/slots/:id` — refused once booked (BR-50). */
export async function deleteSlot(userId: string, slotId: string): Promise<void> {
  const doctor = await requireOwnDoctor(userId);
  const slot = await collection().findOne({ _id: slotId, doctorId: doctor._id });

  if (!slot) throw ApiError.notFound('Slot not found.');
  if (slot.status === 'BOOKED') {
    throw ApiError.conflict('This slot has an appointment. Cancel the appointment first.');
  }

  await collection().deleteOne({ _id: slot._id });
}

async function canViewPrivateSlots(
  viewer: SlotViewer | undefined,
  doctorId: string,
): Promise<boolean> {
  if (!viewer) return false;
  if (viewer.role === 'ADMIN') return true;
  if (viewer.role !== 'OPERATOR') return false;
  const doctor = await getDoctorByUserId(viewer.userId);
  return Boolean(doctor && doctor._id === doctorId);
}

/**
 * Availability listing. Public callers only see slots belonging to publicly
 * eligible doctors (and, for a single doctor, only upcoming AVAILABLE slots).
 * The owning practitioner and admins can see the full schedule for management.
 */
export async function listSlots(
  query: SlotQuery,
  viewer?: SlotViewer,
): Promise<PublicSlot[]> {
  const filter: Filter<SlotDocument> = {};
  const startAt: Record<string, Date> = {};
  const now = new Date();

  if (query.doctorId) {
    const privileged = await canViewPrivateSlots(viewer, query.doctorId);
    if (privileged) {
      filter.doctorId = query.doctorId;
    } else {
      const publicDoctor = await getPublicDoctorBySlugOrId(query.doctorId);
      if (!publicDoctor) return [];
      filter.doctorId = publicDoctor._id;
      filter.status = 'AVAILABLE';
      startAt.$gt = now;
    }
  } else if (viewer?.role !== 'ADMIN') {
    const publicIds = await listPublicDoctorIds();
    if (publicIds.length === 0) return [];
    filter.doctorId = { $in: publicIds };
  }

  if (query.availableOnly) filter.status = 'AVAILABLE';

  if (query.from) startAt.$gte = combineDateTime(query.from, '00:00');
  if (query.to) {
    startAt.$lte = new Date(combineDateTime(query.to, '23:59').getTime() + 59_999);
  }
  if (Object.keys(startAt).length > 0) filter.startAt = startAt;

  const rows = await collection()
    .find(filter)
    .sort({ startAt: 1 })
    .limit(query.limit)
    .toArray();
  return rows.map(toPublicSlot);
}

/** Public: bookable upcoming slots for one publicly eligible doctor. */
export async function listPublicSlots(doctorId: string, limit = 40): Promise<PublicSlot[]> {
  const doctor = await getPublicDoctorBySlugOrId(doctorId);
  if (!doctor) return [];

  const rows = await collection()
    .find({ doctorId: doctor._id, status: 'AVAILABLE', startAt: { $gt: new Date() } })
    .sort({ startAt: 1 })
    .limit(limit)
    .toArray();
  return rows.map(toPublicSlot);
}

export async function getSlot(slotId: string): Promise<SlotDocument | null> {
  return collection().findOne({ _id: slotId });
}

export async function releaseSlot(slotId: string): Promise<void> {
  await collection().updateOne(
    { _id: slotId, status: 'BOOKED' },
    { $set: { status: 'AVAILABLE', updatedAt: new Date() } },
  );
}

export async function markSlotCancelled(slotId: string): Promise<void> {
  await collection().updateOne(
    { _id: slotId },
    { $set: { status: 'CANCELLED', updatedAt: new Date() } },
  );
}

/**
 * Atomically claims a slot.
 *
 * `findOneAndUpdate` on `status: 'AVAILABLE'` is the race-safe gate: of two
 * simultaneous bookings exactly one transitions the document, the other gets
 * `null` and is rejected.
 */
export async function claimSlot(slotId: string): Promise<SlotDocument | null> {
  return collection().findOneAndUpdate(
    { _id: slotId, status: 'AVAILABLE' },
    { $set: { status: 'BOOKED', updatedAt: new Date() } },
    { returnDocument: 'after' },
  );
}

export function isDuplicateKey(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && (error as { code?: number }).code === 11000;
}
