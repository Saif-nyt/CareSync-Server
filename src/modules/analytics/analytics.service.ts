import { COLLECTIONS, db } from '../../db/collections.js';
import { getDoctorByUserId } from '../doctors/doctors.service.js';

/**
 * Operator analytics — mandatory challenge CH-1.
 *
 * Uses an explicit aggregation pipeline with `$match`, `$group` and `$project`
 * to produce monthly appointment volume, total appointments and the average
 * patient rating for the calling practitioner.
 *
 * Revenue: payment integration is excluded, so every appointment carries
 * `paymentStatus: 'NOT_APPLICABLE'`. The pipeline still *sums* paid amounts, so
 * the number becomes real the moment payments exist — it is `0` today, never
 * estimated or fabricated.
 */
export interface OperatorAnalytics {
  totals: {
    appointments: number;
    completed: number;
    upcoming: number;
    revenue: number;
    currency: 'BDT';
    ratingAvg: number;
    ratingCount: number;
  };
  months: Array<{ month: string; appointments: number; completed: number; revenue: number }>;
  paymentAnalyticsAvailable: false;
}

interface MonthRow {
  month: string;
  appointments: number;
  completed: number;
  revenue: number;
}

export async function getOperatorAnalytics(doctorUserId: string): Promise<OperatorAnalytics> {
  const doctor = await getDoctorByUserId(doctorUserId);
  const doctorId = doctor?._id ?? null;

  const appointments = db().collection(COLLECTIONS.appointments);

  const monthly = await appointments
    .aggregate<MonthRow>([
      { $match: { doctorId } },
      {
        $group: {
          _id: { $dateToString: { format: '%Y-%m', date: '$scheduledAt' } },
          appointments: { $sum: 1 },
          completed: { $sum: { $cond: [{ $eq: ['$status', 'COMPLETED'] }, 1, 0] } },
          revenue: {
            $sum: {
              $cond: [{ $eq: ['$paymentStatus', 'PAID'] }, { $ifNull: ['$amountPaid', 0] }, 0],
            },
          },
        },
      },
      { $project: { _id: 0, month: '$_id', appointments: 1, completed: 1, revenue: 1 } },
      { $sort: { month: -1 } },
      { $limit: 12 },
    ])
    .toArray();

  const totals = await appointments
    .aggregate<{ _id: null; appointments: number; completed: number; upcoming: number; revenue: number }>([
      { $match: { doctorId } },
      {
        $group: {
          _id: null,
          appointments: { $sum: 1 },
          completed: { $sum: { $cond: [{ $eq: ['$status', 'COMPLETED'] }, 1, 0] } },
          upcoming: {
            $sum: {
              $cond: [{ $in: ['$status', ['PENDING', 'CONFIRMED', 'IN_PROGRESS']] }, 1, 0],
            },
          },
          revenue: {
            $sum: {
              $cond: [{ $eq: ['$paymentStatus', 'PAID'] }, { $ifNull: ['$amountPaid', 0] }, 0],
            },
          },
        },
      },
      { $project: { _id: 0, appointments: 1, completed: 1, upcoming: 1, revenue: 1 } },
    ])
    .toArray();

  const rating = await db()
    .collection(COLLECTIONS.reviews)
    .aggregate<{ _id: null; avg: number; count: number }>([
      { $match: { doctorId, hidden: false } },
      { $group: { _id: null, avg: { $avg: '$rating' }, count: { $sum: 1 } } },
      { $project: { _id: 0, avg: 1, count: 1 } },
    ])
    .toArray();

  const total = totals[0];
  const ratingRow = rating[0];

  return {
    totals: {
      appointments: total?.appointments ?? 0,
      completed: total?.completed ?? 0,
      upcoming: total?.upcoming ?? 0,
      revenue: total?.revenue ?? 0,
      currency: 'BDT',
      ratingAvg: ratingRow ? Math.round(ratingRow.avg * 10) / 10 : 0,
      ratingCount: ratingRow?.count ?? 0,
    },
    months: monthly,
    paymentAnalyticsAvailable: false,
  };
}

/** Platform-wide statistics for the admin overview. */
export interface PlatformAnalytics {
  users: number;
  patients: number;
  operators: number;
  verifiedDoctors: number;
  pendingDoctors: number;
  clinics: number;
  appointments: number;
  activeAppointments: number;
  completedAppointments: number;
  revenue: number;
  ratingAvg: number;
  ratingCount: number;
  contactMessages: number;
  topSpecialties: Array<{ department: string; count: number }>;
  monthly: Array<{ month: string; appointments: number }>;
  paymentAnalyticsAvailable: false;
}

export async function getPlatformAnalytics(): Promise<PlatformAnalytics> {
  const database = db();

  const [users, patients, operators, verifiedDoctors, pendingDoctors, clinics, contactMessages] =
    await Promise.all([
      database.collection(COLLECTIONS.user).countDocuments(),
      database.collection(COLLECTIONS.user).countDocuments({ role: 'USER' }),
      database.collection(COLLECTIONS.user).countDocuments({ role: 'OPERATOR' }),
      database.collection(COLLECTIONS.doctors).countDocuments({ verificationStatus: 'VERIFIED' }),
      database.collection(COLLECTIONS.doctors).countDocuments({ verificationStatus: 'PENDING' }),
      database.collection(COLLECTIONS.clinics).countDocuments(),
      database.collection(COLLECTIONS.contactMessages).countDocuments(),
    ]);

  const appointments = database.collection(COLLECTIONS.appointments);

  const totals = await appointments
    .aggregate<{ _id: null; total: number; active: number; completed: number; revenue: number }>([
      {
        $group: {
          _id: null,
          total: { $sum: 1 },
          active: { $sum: { $cond: [{ $in: ['$status', ['PENDING', 'CONFIRMED', 'IN_PROGRESS']] }, 1, 0] } },
          completed: { $sum: { $cond: [{ $eq: ['$status', 'COMPLETED'] }, 1, 0] } },
          revenue: {
            $sum: { $cond: [{ $eq: ['$paymentStatus', 'PAID'] }, { $ifNull: ['$amountPaid', 0] }, 0] },
          },
        },
      },
      { $project: { _id: 0, total: 1, active: 1, completed: 1, revenue: 1 } },
    ])
    .toArray();

  const monthly = await appointments
    .aggregate<{ month: string; appointments: number }>([
      { $group: { _id: { $dateToString: { format: '%Y-%m', date: '$scheduledAt' } }, appointments: { $sum: 1 } } },
      { $project: { _id: 0, month: '$_id', appointments: 1 } },
      { $sort: { month: -1 } },
      { $limit: 12 },
    ])
    .toArray();

  const topSpecialties = await appointments
    .aggregate<{ department: string; count: number }>([
      { $group: { _id: '$doctorDepartmentSlug', count: { $sum: 1 } } },
      { $project: { _id: 0, department: '$_id', count: 1 } },
      { $sort: { count: -1 } },
      { $limit: 6 },
    ])
    .toArray();

  const rating = await database
    .collection(COLLECTIONS.reviews)
    .aggregate<{ _id: null; avg: number; count: number }>([
      { $match: { hidden: false } },
      { $group: { _id: null, avg: { $avg: '$rating' }, count: { $sum: 1 } } },
      { $project: { _id: 0, avg: 1, count: 1 } },
    ])
    .toArray();

  const total = totals[0];

  return {
    users,
    patients,
    operators,
    verifiedDoctors,
    pendingDoctors,
    clinics,
    appointments: total?.total ?? 0,
    activeAppointments: total?.active ?? 0,
    completedAppointments: total?.completed ?? 0,
    revenue: total?.revenue ?? 0,
    ratingAvg: rating[0] ? Math.round(rating[0].avg * 10) / 10 : 0,
    ratingCount: rating[0]?.count ?? 0,
    contactMessages,
    topSpecialties,
    monthly,
    paymentAnalyticsAvailable: false,
  };
}