import type { Filter, Sort } from 'mongodb';

import { COLLECTIONS, db, idFilter, userFilter, users } from '../../db/collections.js';
import { ApiError, newId, skipOf, type Paginated } from '../../utils/index.js';
import { paginate } from '../../utils/index.js';
import { getDepartmentBySlug } from '../departments/departments.service.js';
import type {
  DoctorDocument,
  DoctorProfileInput,
  DoctorSearchQuery,
  UpdateDoctorInput,
} from './doctors.schema.js';

const collection = () => db().collection<DoctorDocument>(COLLECTIONS.doctors);

export type DoctorListItem = Omit<DoctorDocument, 'credentials' | 'registrationNumber'>;

/** Strips admin-only fields from anything returned publicly. */
function toPublic(doc: DoctorDocument): DoctorListItem {
  const { credentials: _credentials, registrationNumber: _registrationNumber, ...rest } = doc;
  return rest;
}

export async function getDoctorByUserId(userId: string): Promise<DoctorDocument | null> {
  return collection().findOne({ userId });
}

export async function getDoctorById(id: string): Promise<DoctorDocument | null> {
  return collection().findOne({ _id: id });
}

export async function getPublicDoctorBySlugOrId(key: string): Promise<DoctorListItem | null> {
  const doc = await collection().findOne({
    $or: [{ _id: key }, { userId: key }],
    verificationStatus: 'VERIFIED',
    accountStatus: 'ACTIVE',
  });

  return doc ? toPublic(doc) : null;
}

/**
 * Creates or updates the caller's practitioner profile.
 *
 * The profile starts (or returns to) `PENDING` whenever credentials change, so
 * a verified doctor cannot silently swap their registration number.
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
      clinicId: input.clinicId ?? null,
      clinicName: null,
      modes: input.modes!,
      languages: input.languages!,
      imageUrl: input.imageUrl ?? null,
      verificationStatus: 'PENDING',
      verificationNotes: null,
      credentials: [],
      accountStatus: 'ACTIVE',
      ratingAvg: 0,
      ratingCount: 0,
      createdAt: now,
      updatedAt: now,
    };

    await collection().insertOne(document);
    return document;
  }

  const patch: Partial<DoctorDocument> = {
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

  const updated = await collection().findOneAndUpdate(
    idFilter<DoctorDocument>(existing._id),
    { $set: patch },
    { returnDocument: 'after' },
  );

  if (!updated) throw ApiError.notFound('Practitioner profile not found.');

  // Keep Better Auth's user record in step with the profile.
  await users().updateOne(
    userFilter(userId),
    { $set: { role: 'OPERATOR', providerType: 'DOCTOR', verificationStatus: updated.verificationStatus, updatedAt: now } },
  );

  void contact;
  return updated;
}

/**
 * Compound doctor search — challenge CH-4.
 *
 * Filters compose (department + fee range + location + free text + mode),
 * sorting is allow-listed, and pagination is applied with `.skip()`/`.limit()`
 * on the server. Unverified and suspended practitioners are excluded at the
 * query level, not in the UI.
 */
export async function searchDoctors(query: DoctorSearchQuery): Promise<Paginated<DoctorListItem>> {
  const filter: Filter<DoctorDocument> = {
    verificationStatus: 'VERIFIED',
    accountStatus: 'ACTIVE',
  };

  if (query.department) filter.departmentSlug = query.department;
  if (query.specialty) filter.specialty = { $regex: `^${escapeRegex(query.specialty)}$`, $options: 'i' };
  if (query.location) filter.city = { $regex: `^${escapeRegex(query.location)}$`, $options: 'i' };
  if (query.mode) filter.modes = query.mode;

  if (query.minFee !== undefined || query.maxFee !== undefined) {
    filter.consultationFee = {};
    if (query.minFee !== undefined) filter.consultationFee.$gte = query.minFee;
    if (query.maxFee !== undefined) filter.consultationFee.$lte = query.maxFee;
  }

  if (query.q) {
    const term = escapeRegex(query.q);
    filter.$or = [
      { name: { $regex: term, $options: 'i' } },
      { specialty: { $regex: term, $options: 'i' } },
      { headline: { $regex: term, $options: 'i' } },
      { city: { $regex: term, $options: 'i' } },
      { area: { $regex: term, $options: 'i' } },
      { qualifications: { $regex: term, $options: 'i' } },
    ];
  }

  const sortMap: Record<DoctorSearchQuery['sort'], Sort> = {
    fee_asc: { consultationFee: 1 },
    fee_desc: { consultationFee: -1 },
    rating_desc: { ratingAvg: -1, ratingCount: -1 },
    newest: { createdAt: -1 },
  };

  const [items, total] = await Promise.all([
    collection()
      .find(filter)
      .sort(sortMap[query.sort])
      .skip(skipOf(query.page, query.limit))
      .limit(query.limit)
      .toArray(),
    collection().countDocuments(filter),
  ]);

  return paginate(items.map(toPublic), query.page, query.limit, total);
}

/** Featured rail for the homepage — verified, highest rated. */
export async function getFeaturedDoctors(limit = 4): Promise<DoctorListItem[]> {
  const items = await collection()
    .find({ verificationStatus: 'VERIFIED', accountStatus: 'ACTIVE' })
    .sort({ ratingAvg: -1, ratingCount: -1 })
    .limit(limit)
    .toArray();

  return items.map(toPublic);
}

/** Admin view: includes credentials and pending applications. */
export async function listDoctorsForAdmin(status?: string): Promise<DoctorDocument[]> {
  const filter: Filter<DoctorDocument> = {};
  if (status) filter.verificationStatus = status as DoctorDocument['verificationStatus'];
  return collection().find(filter).sort({ createdAt: -1 }).toArray();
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

/** Keeps the denormalised account status in step with suspension changes. */
export async function syncDoctorAccountStatus(userId: string, status: 'ACTIVE' | 'SUSPENDED'): Promise<void> {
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

/** Verified practitioners attached to a clinic (public clinic profile). */
export async function listPublicDoctorsForClinic(clinicId: string): Promise<DoctorListItem[]> {
  const items = await collection()
    .find({
      clinicId,
      verificationStatus: 'VERIFIED',
      accountStatus: 'ACTIVE',
    })
    .sort({ ratingAvg: -1, ratingCount: -1 })
    .toArray();

  return items.map(toPublic);
}

export async function applyRating(doctorId: string, ratingAvg: number, ratingCount: number): Promise<void> {
  await collection().updateOne(idFilter<DoctorDocument>(doctorId), { $set: { ratingAvg, ratingCount, updatedAt: new Date() } });
}

export async function countDoctors(filter: Filter<DoctorDocument> = {}): Promise<number> {
  return collection().countDocuments(filter);
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}