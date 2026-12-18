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
  /** Origin marker for generated development fixtures; never sent publicly. */
  fixtureSource?: string | null;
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

/**
 * CareSync's intended practice timezone. Availability is entered and displayed
 * as Bangladesh local time (Asia/Dhaka, UTC+06 with no daylight saving), so
 * wall-clock date/time inputs are converted explicitly instead of relying on
 * whatever timezone the API server happens to run in (local vs Vercel UTC).
 */
export const PRACTICE_TIME_ZONE = 'Asia/Dhaka';

const practiceDateTimeFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: PRACTICE_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function zonedParts(date: Date): ZonedParts {
  const parts = practiceDateTimeFormatter.formatToParts(date);
  const value = (type: Intl.DateTimeFormatPartTypes): number => {
    const raw = parts.find((part) => part.type === type)?.value ?? '0';
    return Number(raw);
  };
  return {
    year: value('year'),
    month: value('month'),
    day: value('day'),
    hour: value('hour'),
    minute: value('minute'),
    second: value('second'),
  };
}

/** Offset of the practice timezone from UTC at a given instant (ms). */
function practiceZoneOffsetMs(utcMs: number): number {
  const p = zonedParts(new Date(utcMs));
  const asIfUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asIfUtc - utcMs;
}

/** Combines a practice-timezone `YYYY-MM-DD` + `HH:mm` into an absolute UTC instant. */
export function combineDateTime(date: string, time: string): Date {
  const [year = 1970, month = 1, day = 1] = date.split('-').map(Number);
  const [hour = 0, minute = 0] = time.split(':').map(Number);
  const utcGuess = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  const firstOffset = practiceZoneOffsetMs(utcGuess);
  let instant = utcGuess - firstOffset;
  const secondOffset = practiceZoneOffsetMs(instant);
  if (secondOffset !== firstOffset) instant = utcGuess - secondOffset;
  return new Date(instant);
}

/** Formats an instant as `YYYY-MM-DD` in the practice timezone. */
export function formatPracticeDate(date: Date): string {
  const p = zonedParts(date);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

/** Formats an instant as `HH:mm` in the practice timezone. */
export function formatPracticeTime(date: Date): string {
  const p = zonedParts(date);
  return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
}