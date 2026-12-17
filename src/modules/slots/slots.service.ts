import type { Filter } from 'mongodb';

import { COLLECTIONS, db } from '../../db/collections.js';
import { ApiError, newId } from '../../utils/index.js';
import { getDoctorByUserId } from '../doctors/doctors.service.js';
import {
  combineDateTime,
  type CreateSlotInput,
  type SlotDocument,
  type SlotQuery,
  type UpdateSlotInput,
} from './slots.schema.js';

const collection = () => db().collection<SlotDocument>(COLLECTIONS.slots);

/** Owner-scoped: the doctor is resolved from the authenticated session. */
async function requireOwnDoctor(userId: string) {
  const doctor = await getDoctorByUserId(userId);
  if (!doctor) {
    throw ApiError.badRequest('Create your practitioner profile before adding availability.');
  }
  return doctor;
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

  const now = new Date();
  const document: SlotDocument = {
    _id: newId(),
    doctorId: doctor._id,
    doctorUserId: doctor.userId,
    doctorName: doctor.name,
    clinicId: input.clinicId ?? null,
    departmentSlug: doctor.departmentSlug,
    startAt,
    endAt,
    fee: input.fee,
    mode: input.mode,
    status: 'AVAILABLE',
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

  const startAt = input.date || input.startTime
    ? combineDateTime(
        input.date ?? toDateString(slot.startAt),
        input.startTime ?? toTimeString(slot.startAt),
      )
    : slot.startAt;

  const endAt = input.date || input.endTime
    ? combineDateTime(
        input.date ?? toDateString(slot.endAt),
        input.endTime ?? toTimeString(slot.endAt),
      )
    : slot.endAt;

  if (endAt <= startAt) throw ApiError.badRequest('The end time must be after the start time.');
  if (startAt.getTime() <= Date.now()) throw ApiError.badRequest('Availability must be in the future.');

  await assertNoOverlap(doctor._id, startAt, endAt, slot._id);

  const updated = await collection().findOneAndUpdate(
    { _id: slot._id },
    { $set: { startAt, endAt, fee: input.fee ?? slot.fee, mode: input.mode ?? slot.mode, clinicId: input.clinicId ?? slot.clinicId, updatedAt: new Date() } },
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

export async function listSlots(query: SlotQuery): Promise<SlotDocument[]> {
  const filter: Filter<SlotDocument> = {};

  if (query.doctorId) filter.doctorId = query.doctorId;
  if (query.availableOnly) filter.status = 'AVAILABLE';

  if (query.from || query.to) {
    filter.startAt = {};
    if (query.from) filter.startAt.$gte = new Date(`${query.from}T00:00:00`);
    if (query.to) filter.startAt.$lte = new Date(`${query.to}T23:59:59.999`);
  }

  return collection().find(filter).sort({ startAt: 1 }).limit(query.limit).toArray();
}

/** Public: bookable slots for one doctor. */
export async function listPublicSlots(doctorId: string, limit = 40): Promise<SlotDocument[]> {
  return collection()
    .find({ doctorId, status: 'AVAILABLE', startAt: { $gt: new Date() } })
    .sort({ startAt: 1 })
    .limit(limit)
    .toArray();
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

function toDateString(date: Date): string {
  const year = date.getFullYear();
  const month = `${date.getMonth() + 1}`.padStart(2, '0');
  const day = `${date.getDate()}`.padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function toTimeString(date: Date): string {
  return `${`${date.getHours()}`.padStart(2, '0')}:${`${date.getMinutes()}`.padStart(2, '0')}`;
}