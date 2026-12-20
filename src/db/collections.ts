/**
 * Collection names and typed accessors.
 *
 * All application data lives in MongoDB. `user`, `session`, `account`,
 * `verification` and `jwks` are owned by Better Auth — the rest are ours.
 */

import { ObjectId } from 'mongodb';
import type { Collection, Db, Document, Filter } from 'mongodb';

import { getDb } from '../config/index.js';

export const COLLECTIONS = {
  // Better Auth owned
  user: 'user',
  session: 'session',
  account: 'account',
  verification: 'verification',
  jwks: 'jwks',

  // Application owned
  departments: 'departments',
  doctors: 'doctors',
  clinics: 'clinics',
  slots: 'slots',
  appointments: 'appointments',
  patientProfiles: 'patientProfiles',
  symptoms: 'symptoms',
  records: 'records',
  prescriptions: 'prescriptions',
  recordAttachments: 'recordAttachments',
  reviews: 'reviews',
  contactMessages: 'contactMessages',
  savedSpecialists: 'savedSpecialists',
  auditLogs: 'auditLogs',
  payments: 'payments',
  paymentWebhookEvents: 'paymentWebhookEvents',
  assistantConversations: 'assistantConversations',
  assistantMessages: 'assistantMessages',
  rateLimitBuckets: 'rateLimitBuckets',
} as const;

export type CollectionName = (typeof COLLECTIONS)[keyof typeof COLLECTIONS];

function collection<T extends Document>(name: CollectionName): Collection<T> {
  return getDb().collection<T>(name);
}

/** Better Auth's `user` document as stored by the Mongo adapter. */
export interface UserDocument extends Document {
  /** Better Auth's Mongo adapter stores ObjectId values, not strings. */
  _id: ObjectId;
  name: string;
  email: string;
  emailVerified: boolean;
  image?: string | null;
  role?: 'USER' | 'OPERATOR' | 'ADMIN' | null;
  providerType?: 'PATIENT' | 'DOCTOR' | 'CLINIC' | null;
  verificationStatus?: 'NOT_REQUIRED' | 'PENDING' | 'VERIFIED' | 'REJECTED' | null;
  /** `ACTIVE` by default; `SUSPENDED` revokes every capability immediately. */
  status?: 'ACTIVE' | 'SUSPENDED' | null;
  suspendedReason?: string | null;
  suspendedAt?: Date | null;
  phone?: string | null;
  bio?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export const users = () => collection<UserDocument>(COLLECTIONS.user);

/**
 * Converts an id string (as issued by Better Auth) into the ObjectId used as
 * `_id` in the `user` collection. Returns null for malformed ids so callers can
 * answer 401/404 instead of throwing a BSON error.
 */
export function userOid(id: string): ObjectId | null {
  return ObjectId.isValid(id) ? new ObjectId(id) : null;
}

/** `_id` filter for the `user` collection. */
export function userFilter(id: string): Filter<UserDocument> {
  return { _id: userOid(id) ?? new ObjectId('000000000000000000000000') };
}
export const sessions = () => collection(COLLECTIONS.session);
export const db = (): Db => getDb();

/**
 * `_id` filter helpers.
 *
 * mongodb 7 types `Filter<T>['_id']` as `ObjectId` even when the document
 * interface declares a string id, so application code funnels id filters
 * through these two helpers instead of scattering casts.
 */
export function idFilter<T extends Document>(id: string): Filter<T> {
  return { _id: id } as unknown as Filter<T>;
}

export function idsFilter<T extends Document>(ids: string[]): Filter<T> {
  return { _id: { $in: ids } } as unknown as Filter<T>;
}
