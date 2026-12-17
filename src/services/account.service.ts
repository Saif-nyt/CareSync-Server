/**
 * Account service — all persistence for account-level operations lives here so
 * controllers stay thin and free of database details.
 */

import { userFilter, users } from '../db/collections.js';
import {
  resolveRole,
  resolveVerificationStatus,
  type ProviderType,
  type Role,
  type VerificationStatus,
} from '../types/auth.js';
import { ApiError } from '../utils/index.js';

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

  const result = await users().updateOne(
    userFilter(userId),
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