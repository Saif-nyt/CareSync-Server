import { z } from 'zod';

import { CONSULTATION_MODES, type ConsultationMode } from '../doctors/doctors.schema.js';

export const APPOINTMENT_STATUSES = [
  'PENDING',
  'CONFIRMED',
  'IN_PROGRESS',
  'COMPLETED',
  'CANCELLED',
  'NO_SHOW',
] as const;
export type AppointmentStatus = (typeof APPOINTMENT_STATUSES)[number];

/** Statuses that occupy a slot — these are what the unique index covers. */
export const OCCUPYING_STATUSES: AppointmentStatus[] = ['PENDING', 'CONFIRMED', 'IN_PROGRESS'];

export interface AppointmentDocument {
  _id: string;
  patientId: string;
  patientName: string;
  doctorId: string;
  doctorUserId: string;
  doctorName: string;
  doctorDepartmentSlug: string;
  clinicId?: string | null;
  slotId: string;
  scheduledAt: Date;
  endAt: Date;
  mode: ConsultationMode;
  fee: number;
  status: AppointmentStatus;
  reason?: string | null;
  cancelledBy?: 'PATIENT' | 'OPERATOR' | 'ADMIN' | null;
  cancellationReason?: string | null;
  /** Reserved for the deferred payment integration. Never `PAID` today. */
  paymentStatus: 'NOT_APPLICABLE';
  attendanceMarkedAt?: Date | null;
  completedAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export const bookAppointmentSchema = z.object({
  slotId: z.string().trim().min(1).max(80),
  mode: z.enum(CONSULTATION_MODES).optional(),
  reason: z.string().trim().max(500).optional(),
});

export type BookAppointmentInput = z.infer<typeof bookAppointmentSchema>;

export const cancelAppointmentSchema = z.object({
  reason: z.string().trim().min(3).max(500),
});

export const transitionSchema = z.object({
  status: z.enum(['CONFIRMED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED', 'NO_SHOW']),
  reason: z.string().trim().max(500).optional(),
});

export type TransitionInput = z.infer<typeof transitionSchema>;

export const appointmentListSchema = z.object({
  status: z.enum(APPOINTMENT_STATUSES).optional(),
  scope: z.enum(['upcoming', 'past', 'all']).default('all'),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export type AppointmentListQuery = z.infer<typeof appointmentListSchema>;

/**
 * Allowed status transitions, and who may perform them.
 * Anything not listed here is rejected with `409`.
 */
export const TRANSITIONS: Record<
  AppointmentStatus,
  Array<{ to: AppointmentStatus; by: Array<'OPERATOR' | 'PATIENT' | 'ADMIN'> }>
> = {
  PENDING: [
    { to: 'CONFIRMED', by: ['OPERATOR', 'ADMIN'] },
    { to: 'CANCELLED', by: ['PATIENT', 'OPERATOR', 'ADMIN'] },
  ],
  CONFIRMED: [
    { to: 'IN_PROGRESS', by: ['OPERATOR', 'ADMIN'] },
    { to: 'CANCELLED', by: ['PATIENT', 'OPERATOR', 'ADMIN'] },
    { to: 'NO_SHOW', by: ['OPERATOR', 'ADMIN'] },
  ],
  IN_PROGRESS: [
    { to: 'COMPLETED', by: ['OPERATOR', 'ADMIN'] },
    { to: 'CANCELLED', by: ['ADMIN'] },
  ],
  COMPLETED: [],
  CANCELLED: [],
  NO_SHOW: [],
};