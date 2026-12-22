import type { Filter, Sort } from 'mongodb';

import { env } from '../../config/index.js';
import { COLLECTIONS, db } from '../../db/collections.js';
import { ApiError, newId, paginate, skipOf, type Paginated } from '../../utils/index.js';
import { getDoctorById, getDoctorByUserId, isDemoDoctorProfile } from '../doctors/doctors.service.js';
import { syncPaymentsOnAppointmentCancelled } from '../payments/payments.service.js';
import { claimSlot, getSlot, isDuplicateKey, releaseSlot } from '../slots/slots.service.js';
import {
  TRANSITIONS,
  type AppointmentDocument,
  type AppointmentListQuery,
  type BookAppointmentInput,
  type TransitionInput,
} from './appointments.schema.js';

const collection = () => db().collection<AppointmentDocument>(COLLECTIONS.appointments);

/**
 * Books a slot.
 *
 * Concurrency strategy (challenge CH-2):
 *   1. claim the slot with an atomic `findOneAndUpdate` on `status: AVAILABLE`;
 *   2. insert the appointment, protected by a unique partial index on `slotId`
 *      covering the occupying statuses.
 *
 * If either step loses the race the caller receives `409` and the slot is put
 * back, so no two confirmed appointments can share a slot.
 */
export async function bookAppointment(
  patientId: string,
  patientName: string,
  input: BookAppointmentInput,
): Promise<AppointmentDocument> {
  const slot = await getSlot(input.slotId);

  if (!slot) throw ApiError.notFound('That slot no longer exists.');
  if (slot.status !== 'AVAILABLE') {
    throw ApiError.conflict('That slot has just been booked. Please choose another time.');
  }
  if (slot.startAt.getTime() <= Date.now()) {
    throw ApiError.badRequest('That slot is in the past. Please choose an upcoming time.');
  }

  const doctor = await getDoctorById(slot.doctorId);
  if (doctor && isDemoDoctorProfile(doctor) && env.stripeLiveMode) {
    throw ApiError.forbidden(
      'Demo practitioner booking is disabled while live payments are configured.',
    );
  }

  // Reject a second active appointment for the same patient at the same time.
  const clash = await collection().findOne({
    patientId,
    status: { $in: ['PENDING', 'CONFIRMED', 'IN_PROGRESS'] },
    scheduledAt: slot.startAt,
  });

  if (clash) {
    throw ApiError.conflict('You already have an appointment at that time.');
  }

  const claimed = await claimSlot(slot._id);

  if (!claimed) {
    throw ApiError.conflict('That slot has just been booked. Please choose another time.');
  }

  const now = new Date();
  const document: AppointmentDocument = {
    _id: newId(),
    patientId,
    patientName,
    doctorId: slot.doctorId,
    doctorUserId: slot.doctorUserId,
    doctorName: slot.doctorName,
    doctorDepartmentSlug: slot.departmentSlug,
    clinicId: slot.clinicId ?? null,
    slotId: slot._id,
    scheduledAt: slot.startAt,
    endAt: slot.endAt,
    mode: input.mode ?? slot.mode,
    fee: slot.fee,
    status: 'PENDING',
    reason: input.reason ?? null,
    cancelledBy: null,
    cancellationReason: null,
    bookingRef: `CS-${newId().slice(0, 8).toUpperCase()}`,
    paymentStatus: 'UNPAID',
    amountPaid: null,
    paymentId: null,
    paymentReference: null,
    paidAt: null,
    attendanceMarkedAt: null,
    completedAt: null,
    createdAt: now,
    updatedAt: now,
  };

  try {
    await collection().insertOne(document);
  } catch (error) {
    await releaseSlot(slot._id);

    if (isDuplicateKey(error)) {
      throw ApiError.conflict('That slot has just been booked. Please choose another time.');
    }
    throw error;
  }

  return document;
}

export async function listForPatient(
  patientId: string,
  query: AppointmentListQuery,
): Promise<Paginated<AppointmentDocument>> {
  return list({ patientId }, query);
}

export async function listForDoctor(
  doctorUserId: string,
  query: AppointmentListQuery,
): Promise<Paginated<AppointmentDocument>> {
  const doctor = await getDoctorByUserId(doctorUserId);
  if (!doctor) throw ApiError.badRequest('Create your practitioner profile first.');
  return list({ doctorId: doctor._id }, query, { closestFirst: true });
}

export async function listAll(query: AppointmentListQuery): Promise<Paginated<AppointmentDocument>> {
  // Admin oversight must surface the latest bookings first; ordering by
  // scheduledAt descending would bury newly booked near-term appointments
  // behind appointments scheduled months in the future.
  return list({}, query, { newestFirst: true });
}

async function list(
  base: Filter<AppointmentDocument>,
  query: AppointmentListQuery,
  options?: { closestFirst?: boolean; newestFirst?: boolean },
): Promise<Paginated<AppointmentDocument>> {
  const filter: Filter<AppointmentDocument> = { ...base };

  if (query.status) filter.status = query.status;

  if (query.scope === 'upcoming') {
    filter.scheduledAt = { $gte: new Date() };
    filter.status = query.status ?? { $in: ['PENDING', 'CONFIRMED', 'IN_PROGRESS'] };
  } else if (query.scope === 'past') {
    filter.$or = [
      { scheduledAt: { $lt: new Date() } },
      { status: { $in: ['COMPLETED', 'CANCELLED', 'NO_SHOW'] } },
    ];
  }

  const sort: Sort = options?.closestFirst
    ? { scheduledAt: 1, _id: 1 }
    : options?.newestFirst
      ? { createdAt: -1, _id: 1 }
      : { scheduledAt: -1, _id: 1 };

  const [items, total] = await Promise.all([
    collection()
      .find(filter)
      .sort(sort)
      .skip(skipOf(query.page, query.limit))
      .limit(query.limit)
      .toArray(),
    collection().countDocuments(filter),
  ]);

  return paginate(items, query.page, query.limit, total);
}

export async function getAppointmentById(id: string): Promise<AppointmentDocument | null> {
  return collection().findOne({ _id: id });
}

export interface Actor {
  userId: string;
  role: 'USER' | 'OPERATOR' | 'ADMIN';
}

/** Row-level authorisation: patient owns it, operator treats it, admin oversees. */
export async function assertCanView(appointment: AppointmentDocument, actor: Actor): Promise<void> {
  if (actor.role === 'ADMIN') return;
  if (appointment.patientId === actor.userId) return;

  if (actor.role === 'OPERATOR') {
    const doctor = await getDoctorByUserId(actor.userId);
    if (doctor && doctor._id === appointment.doctorId) return;
  }

  // Do not leak existence of other patients' appointments.
  throw ApiError.notFound('Appointment not found.');
}

export async function cancelAppointment(
  appointment: AppointmentDocument,
  actor: Actor,
  reason: string,
): Promise<AppointmentDocument> {
  const isPatient = appointment.patientId === actor.userId;
  const doctor = actor.role === 'OPERATOR' ? await getDoctorByUserId(actor.userId) : null;
  const isDoctor = Boolean(doctor && doctor._id === appointment.doctorId);
  const isAdmin = actor.role === 'ADMIN';

  if (!isPatient && !isDoctor && !isAdmin) {
    throw ApiError.notFound('Appointment not found.');
  }

  if (appointment.status === 'CANCELLED') {
    throw ApiError.conflict('This appointment is already cancelled.');
  }
  if (appointment.status === 'COMPLETED' || appointment.status === 'NO_SHOW') {
    throw ApiError.conflict('A finished appointment cannot be cancelled.');
  }

  if (isPatient && appointment.status === 'IN_PROGRESS') {
    throw ApiError.conflict('This consultation has started. Contact support to resolve it.');
  }

  const cancelledBy = isPatient ? 'PATIENT' : isDoctor ? 'OPERATOR' : 'ADMIN';

  const updated = await collection().findOneAndUpdate(
    { _id: appointment._id, status: { $in: ['PENDING', 'CONFIRMED', 'IN_PROGRESS'] } },
    { $set: { status: 'CANCELLED', cancelledBy, cancellationReason: reason, updatedAt: new Date() } },
    { returnDocument: 'after' },
  );

  if (!updated) throw ApiError.conflict('This appointment changed while you were cancelling it.');

  // Cancelling frees the slot for someone else (BR-45).
  await releaseSlot(appointment.slotId);

  // Cancel any open Stripe Checkout Session so a cancelled appointment cannot
  // be paid afterwards. A payment that still completes is auto-refunded by the
  // webhook handler, keeping appointment and payment state consistent.
  await syncPaymentsOnAppointmentCancelled(updated);

  const fresh = await collection().findOne({ _id: appointment._id });
  return fresh ?? updated;
}

export async function transitionStatus(
  appointment: AppointmentDocument,
  actor: Actor,
  input: TransitionInput,
): Promise<AppointmentDocument> {
  const doctor = actor.role === 'OPERATOR' ? await getDoctorByUserId(actor.userId) : null;
  const isDoctor = Boolean(doctor && doctor._id === appointment.doctorId);
  const isAdmin = actor.role === 'ADMIN';

  if (!isDoctor && !isAdmin) {
    throw ApiError.forbidden('Only the treating practitioner can change this appointment.');
  }

  if (input.status === 'CANCELLED') {
    return cancelAppointment(appointment, actor, input.reason ?? 'Cancelled by practitioner.');
  }

  const allowed = TRANSITIONS[appointment.status].find((transition) => transition.to === input.status);
  const actorKind = isAdmin ? 'ADMIN' : 'OPERATOR';

  if (!allowed || !allowed.by.includes(actorKind)) {
    throw ApiError.conflict(
      `An appointment in "${appointment.status}" cannot move to "${input.status}".`,
    );
  }

  const patch: Partial<AppointmentDocument> = { status: input.status, updatedAt: new Date() };

  // Preserve an attendance timestamp already recorded by the explicit
  // check-in action; only fill it in when the doctor starts the consultation
  // without having marked attendance first.
  if (input.status === 'IN_PROGRESS' && !appointment.attendanceMarkedAt) {
    patch.attendanceMarkedAt = new Date();
  }
  if (input.status === 'COMPLETED') patch.completedAt = new Date();

  const updated = await collection().findOneAndUpdate(
    { _id: appointment._id, status: appointment.status },
    { $set: patch },
    { returnDocument: 'after' },
  );

  if (!updated) throw ApiError.conflict('This appointment changed while you were updating it.');

  return updated;
}

/**
 * Explicit attendance check-in for the treating practitioner.
 *
 * Idempotent: repeating the request returns the existing appointment and its
 * original timestamp, never a new one. Only the doctor assigned to the
 * appointment (resolved from the session user, never a client-supplied id)
 * may call it, and only while the appointment is `CONFIRMED` or `IN_PROGRESS`.
 * Marking attendance does not change the appointment status, so the existing
 * `CONFIRMED → IN_PROGRESS → COMPLETED` workflow is preserved.
 */
export async function markAttendance(
  appointment: AppointmentDocument,
  actor: Actor,
): Promise<{ appointment: AppointmentDocument; markedNow: boolean }> {
  const doctor = actor.role === 'OPERATOR' ? await getDoctorByUserId(actor.userId) : null;
  const isTreatingDoctor = Boolean(
    doctor &&
      doctor._id === appointment.doctorId &&
      appointment.doctorUserId === actor.userId,
  );

  if (!isTreatingDoctor) {
    throw ApiError.forbidden('Only the treating practitioner can mark attendance.');
  }

  if (appointment.attendanceMarkedAt) {
    return { appointment, markedNow: false };
  }

  if (appointment.status !== 'CONFIRMED' && appointment.status !== 'IN_PROGRESS') {
    throw ApiError.conflict(
      'Attendance can only be marked for confirmed or in-progress appointments.',
    );
  }

  const now = new Date();
  const updated = await collection().findOneAndUpdate(
    {
      _id: appointment._id,
      doctorUserId: actor.userId,
      status: { $in: ['CONFIRMED', 'IN_PROGRESS'] },
      attendanceMarkedAt: null,
    },
    { $set: { attendanceMarkedAt: now, updatedAt: now } },
    { returnDocument: 'after' },
  );

  if (!updated) {
    // A concurrent request may have marked attendance first — stay idempotent.
    const fresh = await getAppointmentById(appointment._id);
    if (fresh?.attendanceMarkedAt) return { appointment: fresh, markedNow: false };
    throw ApiError.conflict('This appointment changed while attendance was being marked.');
  }

  return { appointment: updated, markedNow: true };
}

/** Aggregation inputs for analytics (CH-1) — kept here so the shape stays owned. */
export function appointmentsCollection() {
  return collection();
}