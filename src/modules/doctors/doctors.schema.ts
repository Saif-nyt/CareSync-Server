import { z } from 'zod';

export const CONSULTATION_MODES = ['ONLINE', 'IN_PERSON'] as const;
export type ConsultationMode = (typeof CONSULTATION_MODES)[number];

export const DOCTOR_VERIFICATION_STATUSES = ['PENDING', 'VERIFIED', 'REJECTED'] as const;
export type DoctorVerificationStatus = (typeof DOCTOR_VERIFICATION_STATUSES)[number];

export interface CredentialDocument {
  label: string;
  url: string;
}

/** Public-facing practitioner profile. Never contains credentials/auth data. */
export interface DoctorDocument {
  _id: string;
  userId: string;
  name: string;
  headline: string;
  departmentId: string;
  departmentSlug: string;
  specialty: string;
  qualifications: string[];
  registrationNumber: string;
  experienceYears: number;
  consultationFee: number;
  bio: string;
  city: string;
  area: string;
  clinicId?: string | null;
  clinicName?: string | null;
  modes: ConsultationMode[];
  languages: string[];
  imageUrl?: string | null;
  verificationStatus: DoctorVerificationStatus;
  verificationNotes?: string | null;
  /** Admin-only: uploaded licence / certificate references. */
  credentials: CredentialDocument[];
  /**
   * Public visibility of the verification badge (defaults to true once the
   * profile is VERIFIED). Toggled only by administrators through a dedicated
   * control; never changes `verificationStatus` itself.
   */
  badgeVisible?: boolean;
  /** Mirrors the owning user's status so search can filter without a join. */
  accountStatus: 'ACTIVE' | 'SUSPENDED';
  /**
   * Explicit marker for internal E2E / demo fixtures. Fixture profiles are
   * excluded from every public catalogue surface while keeping their linked
   * appointments, reviews and payment records intact.
   */
  isTestFixture?: boolean;
  /**
   * Origin of a test fixture. Curated catalogue fixtures (`doctors-json-seed`)
   * may be opted into public discovery only by the explicit non-production
   * INCLUDE_TEST_FIXTURES switch; E2E automation fixtures stay hidden.
   */
  fixtureSource?: string | null;
  ratingAvg: number;
  ratingCount: number;
  createdAt: Date;
  updatedAt: Date;
}

export const doctorProfileSchema = z.object({
  headline: z.string().trim().min(3).max(120),
  departmentSlug: z.string().trim().min(2).max(80),
  specialty: z.string().trim().min(2).max(80),
  qualifications: z.array(z.string().trim().min(1).max(120)).min(1).max(10),
  registrationNumber: z.string().trim().min(3).max(60),
  experienceYears: z.coerce.number().int().min(0).max(70),
  consultationFee: z.coerce.number().min(0).max(100_000),
  bio: z.string().trim().min(20).max(1200),
  city: z.string().trim().min(2).max(80),
  area: z.string().trim().min(2).max(80),
  modes: z.array(z.enum(CONSULTATION_MODES)).min(1),
  languages: z.array(z.string().trim().min(2).max(40)).min(1).max(6),
  // NOTE: `clinicId` is intentionally NOT self-service. Clinic affiliation is
  // assigned by an administrator (PATCH /api/admin/doctors/:id/clinic) to a
  // verified, active clinic, so a practitioner cannot assign themselves to an
  // arbitrary clinic.
  imageUrl: z.url().max(500).optional().nullable(),
});

export const updateDoctorSchema = doctorProfileSchema.partial();

export const credentialSchema = z.object({
  label: z.string().trim().min(2).max(80),
  url: z.url().max(500),
});

/** Admin-only: explicitly flag or restore a practitioner profile as a test fixture. */
export const doctorFixtureSchema = z.object({
  isTestFixture: z.boolean(),
});

export type DoctorProfileInput = z.infer<typeof doctorProfileSchema>;
export type UpdateDoctorInput = z.infer<typeof updateDoctorSchema>;

/** Compound search contract — challenge CH-4. */
export const doctorSearchSchema = z.object({
  q: z.string().trim().max(120).optional(),
  department: z.string().trim().max(80).optional(),
  specialty: z.string().trim().max(80).optional(),
  location: z.string().trim().max(80).optional(),
  minFee: z.coerce.number().min(0).max(100_000).optional(),
  maxFee: z.coerce.number().min(0).max(100_000).optional(),
  mode: z.enum(CONSULTATION_MODES).optional(),
  sort: z.enum(['fee_asc', 'fee_desc', 'rating_desc', 'newest']).default('rating_desc'),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(12),
});

export type DoctorSearchQuery = z.infer<typeof doctorSearchSchema>;

export const adminVerificationSchema = z.object({
  decision: z.enum(['VERIFIED', 'REJECTED']),
  notes: z.string().trim().max(500).optional(),
});