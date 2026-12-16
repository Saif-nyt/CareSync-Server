/**
 * Account service — all persistence for account-level operations lives here so
 * controllers stay thin and free of database details.
 */

import { getDb } from '../config/index.js';
import {
  resolveRole,
  resolveVerificationStatus,
  type ProviderType,
  type Role,
  type VerificationStatus,
} from '../types/auth.js';
import { ApiError } from '../utils/index.js';

/** Better Auth's default collection for its `user` model. */
const USER_COLLECTION = 'user';

/** Better Auth stores its string `id` as the document `_id`. */
interface UserDocument {
  _id: string;
  [key: string]: unknown;
}

export interface OperatorRegistration {
  providerType: ProviderType;
  role: Role;
  verificationStatus: VerificationStatus;
}

/**
 * Promotes a patient account to an operator account (pending verification).
 *
 * `role` is derived here on the server; the caller only supplies a provider
 * type, and `ADMIN` is not a possible outcome.
 */
export async function registerOperator(
  userId: string,
  providerType: ProviderType,
): Promise<OperatorRegistration> {
  const role = resolveRole(providerType);
  const verificationStatus = resolveVerificationStatus(providerType);

  const result = await getDb().collection<UserDocument>(USER_COLLECTION).updateOne(
    { _id: userId },
    {
      $set: {
        providerType,
        role,
        verificationStatus,
        updatedAt: new Date(),
      },
    },
  );

  if (result.matchedCount === 0) {
    throw ApiError.notFound('Account not found.');
  }

  return { providerType, role, verificationStatus };
}