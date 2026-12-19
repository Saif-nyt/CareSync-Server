/**
 * Index provisioning.
 *
 * The two constraints that matter most for correctness:
 *
 *  1. `slots` — unique `(doctorId, startAt)` stops duplicate/overlapping slot
 *     creation at the database level.
 *  2. `appointments` — a **unique partial index on `slotId`** covering the
 *     active statuses. This is the authoritative double-booking guard: two
 *     simultaneous booking requests race, MongoDB accepts exactly one, and the
 *     loser receives a duplicate-key error that the API maps to `409`.
 *
 * Application-level checks are still performed for good error messages, but the
 * index is what makes the guarantee real under concurrency.
 */

import { COLLECTIONS } from './collections.js';
import { db } from './collections.js';
import { logger } from '../utils/index.js';

/** Appointment statuses that occupy a slot. */
export const ACTIVE_APPOINTMENT_STATUSES = ['PENDING', 'CONFIRMED', 'IN_PROGRESS'] as const;
export const TERMINAL_APPOINTMENT_STATUSES = ['COMPLETED', 'CANCELLED', 'NO_SHOW'] as const;

export async function ensureIndexes(): Promise<void> {
  const database = db();

  await Promise.all([
    database.collection(COLLECTIONS.departments).createIndex({ slug: 1 }, { unique: true }),
    database.collection(COLLECTIONS.departments).createIndex({ name: 1 }),

    database.collection(COLLECTIONS.doctors).createIndex({ userId: 1 }, { unique: true }),
    // One active real practitioner per medical registration number. Fixture
    // profiles are excluded from the constraint so E2E data can never collide
    // with (or hide) a real doctor's registration; rejected profiles release
    // the number for correction and resubmission.
    database.collection(COLLECTIONS.doctors).createIndex(
      { registrationNumber: 1 },
      {
        unique: true,
        partialFilterExpression: {
          isTestFixture: false,
          verificationStatus: { $in: ['PENDING', 'VERIFIED'] },
        },
      },
    ),
    database.collection(COLLECTIONS.doctors).createIndex({ verificationStatus: 1, ratingAvg: -1 }),
    database
      .collection(COLLECTIONS.doctors)
      .createIndex({ verificationStatus: 1, accountStatus: 1, isTestFixture: 1, ratingAvg: -1, ratingCount: -1, createdAt: -1 }),
    database
      .collection(COLLECTIONS.doctors)
      .createIndex({ departmentId: 1, consultationFee: 1, city: 1 }),
    database.collection(COLLECTIONS.doctors).createIndex({ name: 1 }),

    database.collection(COLLECTIONS.clinics).createIndex({ userId: 1 }, { unique: true }),
    database.collection(COLLECTIONS.clinics).createIndex({ city: 1 }),

    database.collection(COLLECTIONS.slots).createIndex({ doctorId: 1, startAt: 1 }, { unique: true }),
    database.collection(COLLECTIONS.slots).createIndex({ doctorId: 1, status: 1, startAt: 1 }),

    database.collection(COLLECTIONS.appointments).createIndex(
      { slotId: 1 },
      { unique: true, partialFilterExpression: { status: { $in: [...ACTIVE_APPOINTMENT_STATUSES] } } },
    ),
    database.collection(COLLECTIONS.appointments).createIndex({ patientId: 1, scheduledAt: -1 }),
    database.collection(COLLECTIONS.appointments).createIndex({ doctorId: 1, scheduledAt: -1 }),
    database.collection(COLLECTIONS.appointments).createIndex({ doctorId: 1, status: 1 }),
    database.collection(COLLECTIONS.appointments).createIndex({ status: 1, scheduledAt: -1 }),

    database.collection(COLLECTIONS.patientProfiles).createIndex({ userId: 1 }, { unique: true }),

    database.collection(COLLECTIONS.records).createIndex({ patientId: 1, createdAt: -1 }),
    database.collection(COLLECTIONS.records).createIndex({ appointmentId: 1 }),
    database.collection(COLLECTIONS.records).createIndex({ doctorId: 1, createdAt: -1 }),

    database.collection(COLLECTIONS.prescriptions).createIndex({ patientId: 1, createdAt: -1 }),
    database.collection(COLLECTIONS.prescriptions).createIndex({ appointmentId: 1 }),

    database.collection(COLLECTIONS.reviews).createIndex({ appointmentId: 1 }, { unique: true }),
    database.collection(COLLECTIONS.reviews).createIndex({ doctorId: 1, createdAt: -1 }),

    database.collection(COLLECTIONS.contactMessages).createIndex({ createdAt: -1 }),
    database.collection(COLLECTIONS.contactMessages).createIndex({ status: 1 }),

    database
      .collection(COLLECTIONS.savedSpecialists)
      .createIndex({ patientId: 1, doctorId: 1 }, { unique: true }),

    database.collection(COLLECTIONS.auditLogs).createIndex({ createdAt: -1 }),
    database.collection(COLLECTIONS.auditLogs).createIndex({ actorId: 1, createdAt: -1 }),

    // Payments — one open checkout session per appointment, enforced by the
    // database so two simultaneous requests cannot open duplicate sessions.
    // When a payment leaves PENDING the partial index releases the appointment
    // for a retry.
    database.collection(COLLECTIONS.payments).createIndex(
      { appointmentId: 1 },
      { unique: true, partialFilterExpression: { status: 'PENDING' } },
    ),
    database.collection(COLLECTIONS.payments).createIndex(
      { stripeSessionId: 1 },
      { unique: true, partialFilterExpression: { stripeSessionId: { $type: 'string' } } },
    ),
    database.collection(COLLECTIONS.payments).createIndex(
      { stripePaymentIntentId: 1 },
      { partialFilterExpression: { stripePaymentIntentId: { $type: 'string' } } },
    ),
    database.collection(COLLECTIONS.payments).createIndex({ patientId: 1, createdAt: -1 }),
    database.collection(COLLECTIONS.payments).createIndex({ doctorId: 1, createdAt: -1 }),
    database.collection(COLLECTIONS.payments).createIndex({ status: 1, createdAt: -1 }),

    // Webhook idempotency: the Stripe event id is the document `_id`.
    database.collection(COLLECTIONS.paymentWebhookEvents).createIndex({ status: 1, receivedAt: -1 }),

    // AI Health Assistant — conversations are private to their owner and are
    // removed automatically by MongoDB's TTL monitor after the retention window.
    database.collection(COLLECTIONS.assistantConversations).createIndex({ userId: 1, updatedAt: -1 }),
    database
      .collection(COLLECTIONS.assistantConversations)
      .createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    database.collection(COLLECTIONS.assistantMessages).createIndex({ conversationId: 1, createdAt: 1 }),
    database.collection(COLLECTIONS.assistantMessages).createIndex({ userId: 1, createdAt: -1 }),
    database
      .collection(COLLECTIONS.assistantMessages)
      .createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),

    // Shared fixed-window rate-limit buckets (used for per-user assistant
    // limits so the quota is atomic across serverless instances). TTL cleanup
    // is best-effort; logical window expiry is enforced by the bucket id.
    database
      .collection(COLLECTIONS.rateLimitBuckets)
      .createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
  ]);

  logger.info('Database indexes ensured.');
}