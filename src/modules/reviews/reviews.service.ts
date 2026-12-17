import { COLLECTIONS, db } from '../../db/collections.js';
import { ApiError, newId } from '../../utils/index.js';
import { getDoctorByUserId, applyRating } from '../doctors/doctors.service.js';
import { getAppointmentById } from '../appointments/appointments.service.js';
import type { CreateReviewInput, ReviewDocument } from './reviews.schema.js';

const collection = () => db().collection<ReviewDocument>(COLLECTIONS.reviews);

async function recomputeDoctorRating(doctorId: string): Promise<void> {
  const rows = await collection()
    .aggregate<{ _id: null; avg: number; count: number }>([
      { $match: { doctorId, hidden: false } },
      { $group: { _id: null, avg: { $avg: '$rating' }, count: { $sum: 1 } } },
      { $project: { _id: 0, avg: 1, count: 1 } },
    ])
    .toArray();

  const row = rows[0];
  await applyRating(doctorId, row ? Math.round(row.avg * 10) / 10 : 0, row?.count ?? 0);
}

/**
 * A review requires the author's own `COMPLETED` appointment (BR-47), and only
 * one review may exist per appointment.
 */
export async function createReview(patientId: string, patientName: string, input: CreateReviewInput): Promise<ReviewDocument> {
  const appointment = await getAppointmentById(input.appointmentId);

  if (!appointment || appointment.patientId !== patientId) {
    throw ApiError.notFound('Appointment not found.');
  }

  if (appointment.status !== 'COMPLETED') {
    throw ApiError.forbidden('You can review a consultation once it has been completed.');
  }

  const now = new Date();
  const document: ReviewDocument = {
    _id: newId(),
    appointmentId: appointment._id,
    doctorId: appointment.doctorId,
    patientId,
    patientName,
    rating: input.rating,
    comment: input.comment,
    doctorReply: null,
    hidden: false,
    createdAt: now,
    updatedAt: now,
  };

  try {
    await collection().insertOne(document);
  } catch (error) {
    if (typeof error === 'object' && error !== null && (error as { code?: number }).code === 11000) {
      throw ApiError.conflict('You have already reviewed this consultation.');
    }
    throw error;
  }

  await recomputeDoctorRating(appointment.doctorId);
  return document;
}

export async function listDoctorReviews(doctorId: string): Promise<ReviewDocument[]> {
  return collection()
    .find({ doctorId, hidden: false })
    .sort({ createdAt: -1 })
    .limit(50)
    .toArray();
}

export async function listMyReviews(patientId: string): Promise<ReviewDocument[]> {
  return collection().find({ patientId }).sort({ createdAt: -1 }).toArray();
}

/** Admin moderation list — includes hidden reviews. */
export async function listAllReviews(limit = 100): Promise<ReviewDocument[]> {
  return collection().find().sort({ createdAt: -1 }).limit(limit).toArray();
}

/** Practitioner reply — never alters the rating (BR). */
export async function replyToReview(doctorUserId: string, reviewId: string, reply: string): Promise<ReviewDocument> {
  const doctor = await getDoctorByUserId(doctorUserId);
  if (!doctor) throw ApiError.badRequest('Create your practitioner profile first.');

  const updated = await collection().findOneAndUpdate(
    { _id: reviewId, doctorId: doctor._id },
    { $set: { doctorReply: reply, updatedAt: new Date() } },
    { returnDocument: 'after' },
  );

  if (!updated) throw ApiError.notFound('Review not found.');
  return updated;
}

/** Admin moderation: hiding a review recomputes the doctor's average. */
export async function setReviewHidden(reviewId: string, hidden: boolean): Promise<ReviewDocument> {
  const updated = await collection().findOneAndUpdate(
    { _id: reviewId },
    { $set: { hidden, updatedAt: new Date() } },
    { returnDocument: 'after' },
  );

  if (!updated) throw ApiError.notFound('Review not found.');
  await recomputeDoctorRating(updated.doctorId);
  return updated;
}