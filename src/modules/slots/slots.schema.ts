import { z } from 'zod';

import { CONSULTATION_MODES, type ConsultationMode } from '../doctors/doctors.schema.js';

export const SLOT_STATUSES = ['AVAILABLE', 'BOOKED', 'CANCELLED'] as const;
export type SlotStatus = (typeof SLOT_STATUSES)[number];

export interface SlotDocument {
  _id: string;
  doctorId: string;
  doctorUserId: string;
  doctorName: string;
  clinicId?: string | null;
  departmentSlug: string;
  startAt: Date;
  endAt: Date;
  fee: number;
  mode: ConsultationMode;
  status: SlotStatus;
  createdAt: Date;
  updatedAt: Date;
}

const timePattern = /^([01]\d|2[0-3]):[0-5]\d$/;

const slotBase = {
  /** `YYYY-MM-DD`. */
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD'),
  startTime: z.string().regex(timePattern, 'Use HH:mm (24-hour)'),
  endTime: z.string().regex(timePattern, 'Use HH:mm (24-hour)'),
  fee: z.coerce.number().min(0).max(100_000),
  mode: z.enum(CONSULTATION_MODES),
  clinicId: z.string().trim().max(80).optional().nullable(),
};

export const createSlotSchema = z.object(slotBase);
export const updateSlotSchema = z.object(slotBase).partial();

export type CreateSlotInput = z.infer<typeof createSlotSchema>;
export type UpdateSlotInput = z.infer<typeof updateSlotSchema>;

export const slotQuerySchema = z.object({
  doctorId: z.string().trim().max(80).optional(),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  availableOnly: z
    .union([z.boolean(), z.enum(['true', 'false'])])
    .transform((value) => value === true || value === 'true')
    .optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});

export type SlotQuery = z.infer<typeof slotQuerySchema>;

/** Combines `date` + `HH:mm` into an absolute instant. */
export function combineDateTime(date: string, time: string): Date {
  const [year = 1970, month = 1, day = 1] = date.split('-').map(Number);
  const [hour = 0, minute = 0] = time.split(':').map(Number);
  return new Date(year, month - 1, day, hour, minute, 0, 0);
}