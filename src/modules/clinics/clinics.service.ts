import type { Filter } from 'mongodb';

import { COLLECTIONS, db, idFilter, userFilter, users } from '../../db/collections.js';
import { ApiError, newId } from '../../utils/index.js';
import {
  clinicProfileSchema,
  type ClinicDocument,
  type ClinicListQuery,
  type ClinicProfileInput,
  type UpdateClinicInput,
} from './clinics.schema.js';

const collection = () => db().collection<ClinicDocument>(COLLECTIONS.clinics);

async function syncUserVerification(
  userId: string,
  status: ClinicDocument['verificationStatus'],
): Promise<void> {
  await users().updateOne(
    userFilter(userId),
    { $set: { verificationStatus: status, updatedAt: new Date() } },
  );
}

export async function getClinicByUserId(userId: string): Promise<ClinicDocument | null> {
  return collection().findOne({ userId });
}

export async function getClinicById(id: string): Promise<ClinicDocument | null> {
  return collection().findOne(idFilter<ClinicDocument>(id));
}

/** Public detail: only verified, active clinics are visible. */
export async function getPublicClinicById(id: string): Promise<ClinicDocument | null> {
  return collection().findOne({
    ...idFilter<ClinicDocument>(id),
    verificationStatus: 'VERIFIED',
    accountStatus: 'ACTIVE',
  });
}

/** Public directory: verified, active clinics with optional city/search filters. */
export async function listPublicClinics(query: ClinicListQuery): Promise<ClinicDocument[]> {
  const filter: Filter<ClinicDocument> = {
    verificationStatus: 'VERIFIED',
    accountStatus: 'ACTIVE',
  };

  if (query.city) {
    filter.city = { $regex: `^${escapeRegex(query.city)}$`, $options: 'i' };
  }

  if (query.q) {
    const term = escapeRegex(query.q);
    filter.$or = [
      { name: { $regex: term, $options: 'i' } },
      { city: { $regex: term, $options: 'i' } },
      { area: { $regex: term, $options: 'i' } },
      { description: { $regex: term, $options: 'i' } },
      { facilities: { $regex: term, $options: 'i' } },
    ];
  }

  return collection().find(filter).sort({ name: 1 }).limit(query.limit).toArray();
}

function parseClinicProfile(input: unknown): ClinicProfileInput {
  const parsed = clinicProfileSchema.safeParse(input);
  if (!parsed.success) {
    throw ApiError.badRequest('Complete the clinic profile before saving.', {
      issues: parsed.error.issues,
    });
  }
  return parsed.data;
}

/**
 * Creates or updates the caller's clinic profile.
 *
 * A profile starts `PENDING`; a rejected clinic returns to `PENDING` when it
 * resubmits updated details. The owning user's verification status is kept in
 * step so the account badge and session reflect the same state.
 */
export async function upsertClinicProfile(
  userId: string,
  fallbackName: string,
  input: UpdateClinicInput,
): Promise<ClinicDocument> {
  const existing = await getClinicByUserId(userId);
  const now = new Date();

  if (!existing) {
    const parsed = parseClinicProfile({ ...input, name: input.name ?? fallbackName });
    const document: ClinicDocument = {
      _id: newId(),
      userId,
      name: parsed.name,
      description: parsed.description,
      address: parsed.address,
      city: parsed.city,
      area: parsed.area ?? null,
      phone: parsed.phone,
      email: parsed.email ?? null,
      hours: parsed.hours ?? null,
      facilities: parsed.facilities,
      imageUrl: parsed.imageUrl ?? null,
      verificationStatus: 'PENDING',
      verificationNotes: null,
      accountStatus: 'ACTIVE',
      createdAt: now,
      updatedAt: now,
    };

    await collection().insertOne(document);
    await syncUserVerification(userId, 'PENDING');
    return document;
  }

  const patch: Partial<ClinicDocument> = { ...input, updatedAt: now };

  if (existing.verificationStatus === 'REJECTED') {
    patch.verificationStatus = 'PENDING';
    patch.verificationNotes = null;
  }

  const updated = await collection().findOneAndUpdate(
    idFilter<ClinicDocument>(existing._id),
    { $set: patch },
    { returnDocument: 'after' },
  );

  if (!updated) throw ApiError.notFound('Clinic profile not found.');

  if (updated.verificationStatus !== existing.verificationStatus) {
    await syncUserVerification(userId, updated.verificationStatus);
  }

  return updated;
}

/** Admin view — includes pending and rejected applications. */
export async function listClinicsForAdmin(status?: string): Promise<ClinicDocument[]> {
  const filter: Filter<ClinicDocument> = {};
  if (status) filter.verificationStatus = status as ClinicDocument['verificationStatus'];
  return collection().find(filter).sort({ createdAt: -1 }).toArray();
}

export async function setClinicVerification(
  clinicId: string,
  decision: 'VERIFIED' | 'REJECTED',
  notes?: string,
): Promise<ClinicDocument> {
  const updated = await collection().findOneAndUpdate(
    idFilter<ClinicDocument>(clinicId),
    {
      $set: {
        verificationStatus: decision,
        verificationNotes: notes ?? null,
        updatedAt: new Date(),
      },
    },
    { returnDocument: 'after' },
  );

  if (!updated) throw ApiError.notFound('Clinic not found.');

  await syncUserVerification(updated.userId, decision);
  return updated;
}

/** Keeps the denormalised account status in step with suspension changes. */
export async function syncClinicAccountStatus(
  userId: string,
  status: 'ACTIVE' | 'SUSPENDED',
): Promise<void> {
  await collection().updateOne(
    { userId },
    { $set: { accountStatus: status, updatedAt: new Date() } },
  );
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
