/**
 * Public trust & feedback data.
 *
 * Everything returned here is derived from genuine MongoDB records:
 *  - E2E fixtures and curated demo profiles are excluded from every metric,
 *    review and specialist count.
 *  - Completed consultation counts only include `COMPLETED` appointments for
 *    genuine verified practitioners (cancelled appointments never count).
 *  - Ratings and testimonials use only approved (`hidden !== true`) reviews
 *    with a valid 1–5 rating from genuine verified practitioners.
 *  - Testimonials never expose patient ids, emails or appointment ids; the
 *    patient name is reduced to a privacy-safe display form.
 */

import { COLLECTIONS, db } from '../../db/collections.js';

export interface TrustMetrics {
  completedConsultations: number;
  verifiedSpecialists: number;
  departments: number;
  averageRating: number;
  ratingCount: number;
}

export interface PublicTestimonial {
  id: string;
  patientDisplayName: string;
  rating: number;
  comment: string;
  doctorName: string;
  doctorSpecialty: string;
  doctorId: string;
  createdAt: string;
}

export interface PublicTrustOverview {
  metrics: TrustMetrics;
  testimonials: PublicTestimonial[];
}

interface ReviewRow {
  _id: string;
  patientName?: string | null;
  rating: number;
  comment: string;
  createdAt: Date;
  doctor?: { name?: string; specialty?: string; departmentSlug?: string };
}

/** "Rina Akter" -> "Rina A."; never returns full patient names or identifiers. */
export function privacySafeDisplayName(name: string | null | undefined): string {
  const parts = (name ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);

  if (parts.length === 0) return 'Verified patient';
  const first = (parts[0] ?? '').slice(0, 30);
  if (parts.length === 1) return first || 'Verified patient';
  const lastInitial = (parts[parts.length - 1] ?? '')[0]?.toUpperCase() ?? '';
  return lastInitial ? `${first} ${lastInitial}.` : first;
}

/** Publicly listable, genuine (non-fixture, non-demo) verified practitioner ids. */
async function genuineVerifiedDoctorIds(): Promise<string[]> {
  const rows = await db()
    .collection(COLLECTIONS.doctors)
    .find(
      {
        verificationStatus: 'VERIFIED',
        accountStatus: 'ACTIVE',
        isTestFixture: { $ne: true },
      },
      { projection: { _id: 1 } },
    )
    .toArray();
  return rows.map((row) => String(row._id));
}

export async function getPublicTrustOverview(): Promise<PublicTrustOverview> {
  const database = db();
  const doctorIds = await genuineVerifiedDoctorIds();

  const [departments, completedRows, ratingRows, reviewRows] = await Promise.all([
    database.collection(COLLECTIONS.departments).countDocuments(),
    doctorIds.length === 0
      ? Promise.resolve([])
      : database
          .collection(COLLECTIONS.appointments)
          .aggregate<{ total: number }>([
            {
              $match: {
                status: 'COMPLETED',
                doctorId: { $in: doctorIds },
              },
            },
            { $group: { _id: null, total: { $sum: 1 } } },
            { $project: { _id: 0, total: 1 } },
          ])
          .toArray(),
    doctorIds.length === 0
      ? Promise.resolve([])
      : database
          .collection(COLLECTIONS.reviews)
          .aggregate<{ average: number; count: number }>([
            {
              $match: {
                doctorId: { $in: doctorIds },
                hidden: { $ne: true },
                rating: { $gte: 1, $lte: 5 },
              },
            },
            {
              $group: {
                _id: null,
                average: { $avg: '$rating' },
                count: { $sum: 1 },
              },
            },
            { $project: { _id: 0, average: 1, count: 1 } },
          ])
          .toArray(),
    doctorIds.length === 0
      ? Promise.resolve([] as ReviewRow[])
      : database
          .collection(COLLECTIONS.reviews)
          .aggregate<ReviewRow>([
            {
              $match: {
                doctorId: { $in: doctorIds },
                hidden: { $ne: true },
                rating: { $gte: 1, $lte: 5 },
                comment: { $type: 'string' },
                $expr: { $gte: [{ $strLenCP: { $ifNull: ['$comment', ''] } }, 12] },
              },
            },
            { $sort: { createdAt: -1 } },
            { $limit: 12 },
            {
              $lookup: {
                from: COLLECTIONS.doctors,
                localField: 'doctorId',
                foreignField: '_id',
                as: 'doctorRows',
              },
            },
            { $unwind: { path: '$doctorRows', preserveNullAndEmptyArrays: false } },
            {
              $match: {
                'doctorRows.verificationStatus': 'VERIFIED',
                'doctorRows.accountStatus': 'ACTIVE',
                'doctorRows.isTestFixture': { $ne: true },
              },
            },
            {
              $project: {
                _id: 1,
                doctorId: 1,
                patientName: 1,
                rating: 1,
                comment: 1,
                createdAt: 1,
                doctor: {
                  name: '$doctorRows.name',
                  specialty: '$doctorRows.specialty',
                  departmentSlug: '$doctorRows.departmentSlug',
                },
              },
            },
          ])
          .toArray(),
  ]);

  const rating = ratingRows[0];

  return {
    metrics: {
      completedConsultations: completedRows[0]?.total ?? 0,
      verifiedSpecialists: doctorIds.length,
      departments,
      averageRating: rating ? Math.round(rating.average * 10) / 10 : 0,
      ratingCount: rating?.count ?? 0,
    },
    testimonials: reviewRows.map((row) => ({
      id: String(row._id),
      patientDisplayName: privacySafeDisplayName(row.patientName),
      rating: row.rating,
      comment: row.comment.trim().slice(0, 600),
      doctorName: row.doctor?.name ?? 'CareSync specialist',
      doctorSpecialty: row.doctor?.specialty ?? row.doctor?.departmentSlug ?? 'Specialist care',
      doctorId: String((row as ReviewRow & { doctorId?: string }).doctorId ?? ''),
      createdAt: new Date(row.createdAt).toISOString(),
    })),
  };
}
