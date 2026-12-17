import { z } from 'zod';

export const CLINIC_VERIFICATION_STATUSES = ['PENDING', 'VERIFIED', 'REJECTED'] as const;
export type ClinicVerificationStatus = (typeof CLINIC_VERIFICATION_STATUSES)[number];

export interface ClinicDocument {
  _id: string;
  userId: string;
  name: string;
  description: string;
  address: string;
  city: string;
  area?: string | null;
  phone: string;
  email?: string | null;
  hours?: string | null;
  facilities: string[];
  imageUrl?: string | null;
  verificationStatus: ClinicVerificationStatus;
  verificationNotes?: string | null;
  /** Mirrors the owning user's status so public listings filter without a join. */
  accountStatus: 'ACTIVE' | 'SUSPENDED';
  createdAt: Date;
  updatedAt: Date;
}

export const clinicProfileSchema = z.object({
  name: z.string().trim().min(2).max(120),
  description: z.string().trim().min(20).max(1200),
  address: z.string().trim().min(5).max(200),
  city: z.string().trim().min(2).max(80),
  area: z.string().trim().max(80).optional().nullable(),
  phone: z.string().trim().min(5).max(32),
  email: z.email('Enter a valid email address').max(160).optional().nullable(),
  hours: z.string().trim().max(120).optional().nullable(),
  facilities: z.array(z.string().trim().min(1).max(80)).max(12).default([]),
  imageUrl: z.url().max(500).optional().nullable(),
});

export const updateClinicSchema = clinicProfileSchema.partial();

export type ClinicProfileInput = z.infer<typeof clinicProfileSchema>;
export type UpdateClinicInput = z.infer<typeof updateClinicSchema>;

/** Public clinic directory query. */
export const clinicListQuerySchema = z.object({
  q: z.string().trim().max(120).optional(),
  city: z.string().trim().max(80).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(24),
});

export type ClinicListQuery = z.infer<typeof clinicListQuerySchema>;
