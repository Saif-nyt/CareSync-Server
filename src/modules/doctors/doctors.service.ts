import type { Document, Filter, Sort } from 'mongodb';

import { env } from '../../config/index.js';
import { COLLECTIONS, db, idFilter, userFilter, users } from '../../db/collections.js';
import { ApiError, logger, newId, paginate, skipOf, type Paginated } from '../../utils/index.js';
import { getDepartmentBySlug } from '../departments/departments.service.js';
import { getClinicById } from '../clinics/clinics.service.js';
import type {
  DoctorDocument,
  DoctorProfileInput,
  DoctorSearchQuery,
  UpdateDoctorInput,
} from './doctors.schema.js';

const collection = () => db().collection<DoctorDocument>(COLLECTIONS.doctors);

type DoctorRecord = DoctorDocument & { account?: unknown };

export type DoctorListItem = Omit<
  DoctorDocument,
  | 'credentials'
  | 'registrationNumber'
  | 'isTestFixture'
  | 'fixtureSource'
  | 'verificationNotes'
  | 'accountStatus'
  | 'badgeVisible'
> & {
  /** True only for curated demonstration profiles; never true for E2E fixtures. */
  isDemoProfile: boolean;
  /**
   * Public visibility of the "Verified" badge. Verification status and badge
   * visibility are separate: an admin may hide the badge from the public
   * profile/cards while the practitioner remains verified and bookable.
   * Always false unless the practitioner is genuinely VERIFIED.
   */
  verifiedBadgeVisible: boolean;
};

/** Marker used by scripts/seed-doctors.ts for curated demo/test profiles. */
export const CURATED_FIXTURE_SOURCE = 'doctors-json-seed';

/** Curated demo profiles are distinct from genuine and E2E fixture profiles. */
export function isDemoDoctorProfile(
  doctor: Pick<DoctorDocument, 'isTestFixture' | 'fixtureSource'>,
): boolean {
  return doctor.isTestFixture === true && doctor.fixtureSource === CURATED_FIXTURE_SOURCE;
}

/** Strips admin-only/internal fields and exposes only the public demo label. */
function toPublic(doc: DoctorRecord): DoctorListItem {
  const {
    credentials: _credentials,
    registrationNumber: _registrationNumber,
    isTestFixture: _isTestFixture,
    fixtureSource: _fixtureSource,
    verificationNotes: _verificationNotes,
    accountStatus: _accountStatus,
    badgeVisible: _badgeVisible,
    account: _account,
    ...rest
  } = doc;
  return {
    ...rest,
    isDemoProfile: isDemoDoctorProfile(doc),
    verifiedBadgeVisible: doc.verificationStatus === 'VERIFIED' && doc.badgeVisible !== false,
  };
}

function isDuplicateKeyError(
  error: unknown,
): error is { code?: number; keyPattern?: Record<string, unknown> } {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: number }).code === 11000
  );
}

/* -------------------------------------------------------------------------- */
/* Public catalogue eligibility                                               */
/* -------------------------------------------------------------------------- */

function nonEmptyStringExpr(field: string): Document {
  return {
    $and: [
      { $eq: [{ $type: `$${field}` }, 'string'] },
      { $gt: [{ $strLenCP: { $ifNull: [`$${field}`, ''] } }, 0] },
    ],
  };
}

function nonEmptyArrayExpr(field: string): Document {
  return {
    $and: [
      { $eq: [{ $type: `$${field}` }, 'array'] },
      { $gt: [{ $size: { $ifNull: [`$${field}`, []] } }, 0] },
    ],
  };
}

/**
 * A publicly listed profile must be complete enough to book safely: identity,
 * department, fee, location, consultation modes and languages are all present.
 * Applied in MongoDB before counting and pagination so both the result rows and
 * the total reflect the same eligible set.
 */
function publicProfileCompletenessExpr(): Document {
  return {
    $and: [
      nonEmptyStringExpr('headline'),
      nonEmptyStringExpr('departmentId'),
      nonEmptyStringExpr('departmentSlug'),
      nonEmptyStringExpr('specialty'),
      nonEmptyStringExpr('registrationNumber'),
      nonEmptyStringExpr('bio'),
      nonEmptyStringExpr('city'),
      nonEmptyStringExpr('area'),
      { $gte: [{ $strLenCP: { $ifNull: ['$bio', ''] } }, 20] },
      nonEmptyArrayExpr('qualifications'),
      nonEmptyArrayExpr('modes'),
      nonEmptyArrayExpr('languages'),
      { $isNumber: '$consultationFee' },
      { $gte: ['$consultationFee', 0] },
      { $isNumber: '$experienceYears' },
      { $gte: ['$experienceYears', 0] },
    ],
  };
}

function publicFixtureCondition(): Document {
  if (env.demoDoctorsVisible) {
    return {
      $or: [
        { isTestFixture: { $ne: true } },
        { isTestFixture: true, fixtureSource: CURATED_FIXTURE_SOURCE },
      ],
    };
  }

  return { isTestFixture: { $ne: true } };
}

function publicBaseMatch(extraAnd: Document[] = []): Document {
  return {
    verificationStatus: 'VERIFIED',
    accountStatus: 'ACTIVE',
    $and: [
      { $expr: publicProfileCompletenessExpr() },
      ...extraAnd,
      publicFixtureCondition(),
    ],
  };
}

/**
 * Shared public-doctor pipeline.
 *
 * Joins the Better Auth user account (unique `_id`) to enforce server-side
 * account eligibility — role OPERATOR, providerType DOCTOR and not SUSPENDED —
 * so a stale denormalised `accountStatus` can never leak a suspended doctor.
 * The `$group` step guarantees one row per doctor profile even if data around
 * the join is malformed; `$sort` is applied afterwards with deterministic
 * tie-breakers so pagination never repeats or skips records.
 */
function publicDoctorStages(match: Document, sort: Sort): Document[] {
  return [
    { $match: match },
    {
      $lookup: {
        from: COLLECTIONS.user,
        let: { doctorUserId: '$userId' },
        pipeline: [
          {
            $match: {
              $expr: {
                $eq: [
                  '$_id',
                  {
                    $convert: {
                      input: '$$doctorUserId',
                      to: 'objectId',
                      onError: null,
                      onNull: null,
                    },
                  },
                ],
              },
            },
          },
          { $project: { _id: 1, status: 1, role: 1, providerType: 1 } },
          { $limit: 1 },
        ],
        as: 'account',
      },
    },
    { $unwind: '$account' },
    {
      $match: {
        'account.role': 'OPERATOR',
        'account.providerType': 'DOCTOR',
        'account.status': { $ne: 'SUSPENDED' },
      },
    },
    // Collapse to one row per doctor profile (defensive against any 1:N join).
    { $group: { _id: '$_id', doc: { $first: '$$ROOT' } } },
    { $replaceRoot: { newRoot: '$doc' } },
    { $sort: sort },
  ];
}

export async function getDoctorByUserId(userId: string): Promise<DoctorDocument | null> {
  return collection().findOne({ userId });
}

export async function getDoctorById(id: string): Promise<DoctorDocument | null> {
  return collection().findOne({ _id: id });
}

/**
 * Backfills the explicit fixture marker on legacy doctor documents so the
 * partial unique index on active registration numbers can be created safely.
 */
export async function normalizeDoctorTestFixtureDefaults(): Promise<number> {
  const defaults = await collection().updateMany(
    { isTestFixture: { $exists: false } } as Filter<DoctorDocument>,
    { $set: { isTestFixture: false } },
  );

  // Tag legacy E2E fixtures so they never qualify for curated dev inclusion.
  const legacyFixtures = await collection().updateMany(
    { isTestFixture: true, fixtureSource: { $exists: false } } as Filter<DoctorDocument>,
    { $set: { fixtureSource: 'e2e-automation' } },
  );

  const modified = defaults.modifiedCount + legacyFixtures.modifiedCount;
  if (modified > 0) {
    logger.info(
      `Normalised fixture metadata on ${modified} doctor profile(s) (${defaults.modifiedCount} defaults, ${legacyFixtures.modifiedCount} legacy E2E markers).`,
    );
  }

  return modified;
}

export async function getPublicDoctorBySlugOrId(key: string): Promise<DoctorListItem | null> {
  const match = publicBaseMatch([{ $or: [{ _id: key }, { userId: key }] }]);

  const rows = await collection()
    .aggregate<DoctorRecord>([
      ...publicDoctorStages(match, { createdAt: -1, _id: 1 }),
      { $limit: 1 },
    ])
    .toArray();

  return rows[0] ? toPublic(rows[0]) : null;
}

/**
 * Creates or updates the caller's practitioner profile.
 *
 * Uniqueness of `doctors.userId` is enforced by MongoDB, so a user can never
 * own two profiles. Updates always modify the existing row; a concurrent
 * create race is recovered by updating the row that won the insert instead of
 * ever inserting or returning a duplicate. Registration numbers are unique
 * among non-fixture pending/verified profiles (enforced by a partial index).
 */
export async function upsertDoctorProfile(
  userId: string,
  userName: string,
  input: DoctorProfileInput | UpdateDoctorInput,
  contact: { email: string; phone?: string },
): Promise<DoctorDocument> {
  const existing = await getDoctorByUserId(userId);
  const now = new Date();

  const departmentSlug = input.departmentSlug ?? existing?.departmentSlug;
  if (!departmentSlug) throw ApiError.badRequest('A department is required.');

  const department = await getDepartmentBySlug(departmentSlug);
  if (!department) throw ApiError.badRequest('The selected department does not exist.');

  if (!existing) {
    if (!('headline' in input) || !input.headline) {
      throw ApiError.badRequest('Complete the profile before saving.');
    }

    const document: DoctorDocument = {
      _id: newId(),
      userId,
      name: userName,
      headline: input.headline,
      departmentId: department._id,
      departmentSlug: department.slug,
      specialty: input.specialty!,
      qualifications: input.qualifications!,
      registrationNumber: input.registrationNumber!,
      experienceYears: input.experienceYears!,
      consultationFee: input.consultationFee!,
      bio: input.bio!,
      city: input.city!,
      area: input.area!,
      clinicId: null,
      clinicName: null,
      modes: input.modes!,
      languages: input.languages!,
      imageUrl: input.imageUrl ?? null,
      verificationStatus: 'PENDING',
      verificationNotes: null,
      credentials: [],
      accountStatus: 'ACTIVE',
      isTestFixture: false,
      fixtureSource: null,
      ratingAvg: 0,
      ratingCount: 0,
      createdAt: now,
      updatedAt: now,
    };

    try {
      await collection().insertOne(document);
      return document;
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        const keyPattern = error.keyPattern ?? {};
        if ('registrationNumber' in keyPattern) {
          throw ApiError.conflict(
            'This registration number is already used by another practitioner profile.',
          );
        }
        if ('userId' in keyPattern) {
          // Two concurrent first-saves raced: update the profile that won.
          return upsertDoctorProfile(userId, userName, input, contact);
        }
      }
      throw error;
    }
  }

  const patch: Partial<DoctorDocument> & Record<string, unknown> = {
    ...input,
    departmentId: department._id,
    departmentSlug: department.slug,
    name: userName,
    updatedAt: now,
  };

  // Re-arm verification when the regulatory identity changes.
  if (input.registrationNumber && input.registrationNumber !== existing.registrationNumber) {
    patch.verificationStatus = 'PENDING';
    patch.verificationNotes = null;
  }

  try {
    const updated = await collection().findOneAndUpdate(
      idFilter<DoctorDocument>(existing._id),
      { $set: patch },
      { returnDocument: 'after' },
    );

    if (!updated) throw ApiError.notFound('Practitioner profile not found.');

    // Keep Better Auth's user record in step with the profile.
    await users().updateOne(
      userFilter(userId),
      {
        $set: {
          role: 'OPERATOR',
          providerType: 'DOCTOR',
          verificationStatus: updated.verificationStatus,
          updatedAt: now,
        },
      },
    );

    void contact;
    return updated;
  } catch (error) {
    if (isDuplicateKeyError(error) && 'registrationNumber' in (error.keyPattern ?? {})) {
      throw ApiError.conflict(
        'This registration number is already used by another practitioner profile.',
      );
    }
    throw error;
  }
}

/**
 * Compound doctor search — challenge CH-4.
 *
 * Filters compose (department + fee range + location + free text + mode),
 * sorting is allow-listed with deterministic tie-breakers, and pagination is
 * applied with server-side `$skip`/`$limit` inside a single aggregation. Both
 * the page rows and the total count come from the same filtered pipeline
 * after the account `$lookup`, so the total is the distinct number of eligible
 * practitioners rather than the raw number of documents.
 */
export async function searchDoctors(query: DoctorSearchQuery): Promise<Paginated<DoctorListItem>> {
  const match = publicBaseMatch();

  if (query.department) match.departmentSlug = query.department;
  if (query.specialty) {
    match.specialty = { $regex: `^${escapeRegex(query.specialty)}$`, $options: 'i' };
  }
  if (query.location) match.city = { $regex: `^${escapeRegex(query.location)}$`, $options: 'i' };
  if (query.mode) match.modes = query.mode;

  if (query.minFee !== undefined || query.maxFee !== undefined) {
    const feeFilter: Document = {};
    if (query.minFee !== undefined) feeFilter.$gte = query.minFee;
    if (query.maxFee !== undefined) feeFilter.$lte = query.maxFee;
    match.consultationFee = feeFilter;
  }

  if (query.q) {
    const term = escapeRegex(query.q);
    match.$or = [
      { name: { $regex: term, $options: 'i' } },
      { specialty: { $regex: term, $options: 'i' } },
      { headline: { $regex: term, $options: 'i' } },
      { city: { $regex: term, $options: 'i' } },
      { area: { $regex: term, $options: 'i' } },
      { qualifications: { $regex: term, $options: 'i' } },
    ];
  }

  const sortMap: Record<DoctorSearchQuery['sort'], Sort> = {
    fee_asc: { consultationFee: 1, ratingAvg: -1, ratingCount: -1, createdAt: -1, _id: 1 },
    fee_desc: { consultationFee: -1, ratingAvg: -1, ratingCount: -1, createdAt: -1, _id: 1 },
    rating_desc: { ratingAvg: -1, ratingCount: -1, createdAt: -1, _id: 1 },
    newest: { createdAt: -1, _id: 1 },
  };

  const [facet] = await collection()
    .aggregate<{ items: DoctorRecord[]; total: Array<{ count: number }> }>([
      ...publicDoctorStages(match, sortMap[query.sort]),
      {
        $facet: {
          items: [{ $skip: skipOf(query.page, query.limit) }, { $limit: query.limit }],
          total: [{ $count: 'count' }],
        },
      },
    ])
    .toArray();

  const items = (facet?.items ?? []).map(toPublic);
  const total = facet?.total[0]?.count ?? 0;

  return paginate(items, query.page, query.limit, total);
}

/**
 * Publicly eligible doctor ids. Used by public availability listings that have
 * no specific doctor in the URL so hidden/fixture providers never leak slots.
 */
export async function listPublicDoctorIds(): Promise<string[]> {
  const rows = await collection()
    .aggregate<{ _id: string }>([
      ...publicDoctorStages(publicBaseMatch(), { _id: 1 }),
      { $project: { _id: 1 } },
    ])
    .toArray();
  return rows.map((row) => row._id);
}

/** Featured rail for the homepage — verified, eligible, highest rated. */
export async function getFeaturedDoctors(limit = 4): Promise<DoctorListItem[]> {
  const page = await searchDoctors({
    sort: 'rating_desc',
    page: 1,
    limit: Math.min(Math.max(limit, 1), 50),
  });
  return page.items;
}

/** Admin view: includes credentials, fixtures and pending applications. */
export async function listDoctorsForAdmin(status?: string): Promise<DoctorDocument[]> {
  const filter: Filter<DoctorDocument> = {};
  if (status) filter.verificationStatus = status as DoctorDocument['verificationStatus'];
  return collection().find(filter).sort({ createdAt: -1 }).toArray();
}

/**
 * Admin-only clinic affiliation assignment.
 *
 * A practitioner can only be affiliated with a verified, active clinic, and
 * only an administrator can set or clear this link. Slot creation relies on
 * this trusted stored affiliation (never on a clinicId supplied by a client).
 */
export async function setDoctorClinicAffiliation(
  doctorId: string,
  clinicId: string | null,
): Promise<DoctorDocument> {
  const existing = await collection().findOne(idFilter<DoctorDocument>(doctorId));
  if (!existing) throw ApiError.notFound('Practitioner not found.');

  let clinicName: string | null = null;
  if (clinicId) {
    const clinic = await getClinicById(clinicId);
    if (!clinic) throw ApiError.badRequest('The selected clinic does not exist.');
    if (clinic.verificationStatus !== 'VERIFIED' || clinic.accountStatus !== 'ACTIVE') {
      throw ApiError.conflict('Only a verified, active clinic can be affiliated with a practitioner.');
    }
    clinicName = clinic.name;
  }

  const updated = await collection().findOneAndUpdate(
    idFilter<DoctorDocument>(doctorId),
    { $set: { clinicId: clinicId ?? null, clinicName, updatedAt: new Date() } },
    { returnDocument: 'after' },
  );
  if (!updated) throw ApiError.notFound('Practitioner not found.');
  return updated;
}

export async function setVerification(
  doctorId: string,
  decision: 'VERIFIED' | 'REJECTED',
  notes?: string,
): Promise<DoctorDocument> {
  const updated = await collection().findOneAndUpdate(
    idFilter<DoctorDocument>(doctorId),
    { $set: { verificationStatus: decision, verificationNotes: notes ?? null, updatedAt: new Date() } },
    { returnDocument: 'after' },
  );

  if (!updated) throw ApiError.notFound('Practitioner not found.');

  await users().updateOne(
    userFilter(updated.userId),
    { $set: { verificationStatus: decision, updatedAt: new Date() } },
  );

  return updated;
}

/**
 * Admin-only verification badge visibility toggle.
 *
 * Deliberately separate from `setVerification`: this can never verify a
 * practitioner, and only genuinely VERIFIED profiles may display a badge.
 */
export async function setDoctorBadgeVisibility(
  doctorId: string,
  visible: boolean,
): Promise<DoctorDocument> {
  const existing = await collection().findOne(idFilter<DoctorDocument>(doctorId));
  if (!existing) throw ApiError.notFound('Practitioner not found.');

  if (existing.verificationStatus !== 'VERIFIED') {
    throw ApiError.conflict(
      'Only a verified practitioner can display a verification badge. Approve the practitioner first.',
    );
  }

  const updated = await collection().findOneAndUpdate(
    idFilter<DoctorDocument>(doctorId),
    { $set: { badgeVisible: visible, updatedAt: new Date() } },
    { returnDocument: 'after' },
  );
  if (!updated) throw ApiError.notFound('Practitioner not found.');
  return updated;
}

/**
 * Explicit admin-only fixture marker. Fixture profiles stay in MongoDB (so
 * linked appointments, reviews and payments keep working) but are excluded
 * from every public catalogue and profile route.
 */
export async function setDoctorFixtureFlag(
  doctorId: string,
  isTestFixture: boolean,
): Promise<DoctorDocument> {
  try {
    const updated = await collection().findOneAndUpdate(
      idFilter<DoctorDocument>(doctorId),
      { $set: { isTestFixture, updatedAt: new Date() } },
      { returnDocument: 'after' },
    );
    if (!updated) throw ApiError.notFound('Practitioner not found.');
    return updated;
  } catch (error) {
    if (isDuplicateKeyError(error) && 'registrationNumber' in (error.keyPattern ?? {})) {
      throw ApiError.conflict(
        'This registration number is already used by another active practitioner profile.',
      );
    }
    throw error;
  }
}

/** Keeps the denormalised account status in step with suspension changes. */
export async function syncDoctorAccountStatus(
  userId: string,
  status: 'ACTIVE' | 'SUSPENDED',
): Promise<void> {
  await collection().updateOne({ userId }, { $set: { accountStatus: status, updatedAt: new Date() } });
}

export async function addCredential(
  userId: string,
  credential: { label: string; url: string },
): Promise<DoctorDocument> {
  const updated = await collection().findOneAndUpdate(
    { userId },
    { $push: { credentials: credential }, $set: { updatedAt: new Date() } },
    { returnDocument: 'after' },
  );

  if (!updated) throw ApiError.notFound('Create your practitioner profile first.');
  return updated;
}

/** Verified, active, non-fixture practitioners attached to a clinic. */
export async function listPublicDoctorsForClinic(clinicId: string): Promise<DoctorListItem[]> {
  const match: Document = { ...publicBaseMatch(), clinicId };
  const rows = await collection()
    .aggregate<DoctorRecord>([
      ...publicDoctorStages(match, {
        ratingAvg: -1,
        ratingCount: -1,
        createdAt: -1,
        _id: 1,
      }),
      { $limit: 200 },
    ])
    .toArray();

  return rows.map(toPublic);
}

export async function applyRating(
  doctorId: string,
  ratingAvg: number,
  ratingCount: number,
): Promise<void> {
  await collection().updateOne(idFilter<DoctorDocument>(doctorId), {
    $set: { ratingAvg, ratingCount, updatedAt: new Date() },
  });
}

export async function countDoctors(filter: Filter<DoctorDocument> = {}): Promise<number> {
  return collection().countDocuments(filter);
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
