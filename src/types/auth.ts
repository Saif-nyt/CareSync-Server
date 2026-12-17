/**
 * Authorization vocabulary: roles, provider types and verification states.
 *
 * These values are the single source of truth for the whole API. `role` is a
 * *capability* label, `providerType` is *what kind of account* this is, and
 * `verificationStatus` tracks operator onboarding.
 *
 * Roles:            USER (patient) · OPERATOR (doctor or clinic) · ADMIN
 * Provider types:   PATIENT · DOCTOR · CLINIC
 */

export const ROLES = ['USER', 'OPERATOR', 'ADMIN'] as const;
export type Role = (typeof ROLES)[number];

export const PROVIDER_TYPES = ['PATIENT', 'DOCTOR', 'CLINIC'] as const;
export type ProviderType = (typeof PROVIDER_TYPES)[number];

export const VERIFICATION_STATUSES = ['NOT_REQUIRED', 'PENDING', 'VERIFIED', 'REJECTED'] as const;
export type VerificationStatus = (typeof VERIFICATION_STATUSES)[number];

export const ACCOUNT_STATUSES = ['ACTIVE', 'SUSPENDED'] as const;
export type AccountStatus = (typeof ACCOUNT_STATUSES)[number];

/** Existing documents predate the `status` field, so absent means active. */
export function normalizeAccountStatus(value: unknown): AccountStatus {
  return value === 'SUSPENDED' ? 'SUSPENDED' : 'ACTIVE';
}

/** Provider types that represent care providers rather than patients. */
export const OPERATOR_PROVIDER_TYPES: readonly ProviderType[] = ['DOCTOR', 'CLINIC'];

export function isProviderType(value: unknown): value is ProviderType {
  return typeof value === 'string' && (PROVIDER_TYPES as readonly string[]).includes(value);
}

export function isRole(value: unknown): value is Role {
  return typeof value === 'string' && (ROLES as readonly string[]).includes(value);
}

export function isOperatorProviderType(value: unknown): value is ProviderType {
  return isProviderType(value) && OPERATOR_PROVIDER_TYPES.includes(value);
}

/**
 * The ONLY place where a role is derived from a provider type.
 *
 * Note that no provider type can ever produce `ADMIN`: admin accounts are
 * provisioned out-of-band (direct database write), never through registration.
 */
export function resolveRole(providerType: ProviderType): Role {
  return providerType === 'PATIENT' ? 'USER' : 'OPERATOR';
}

/**
 * Operator accounts start unverified and must be approved before they can act
 * as a doctor or clinic. Patients never need verification.
 */
export function resolveVerificationStatus(providerType: ProviderType): VerificationStatus {
  return providerType === 'PATIENT' ? 'NOT_REQUIRED' : 'PENDING';
}

/** A user is an operator that still needs an admin decision. */
export function isPendingVerification(status: unknown): boolean {
  return status === 'PENDING';
}

export function isVerificationStatus(value: unknown): value is VerificationStatus {
  return (
    typeof value === 'string' && (VERIFICATION_STATUSES as readonly string[]).includes(value)
  );
}

/**
 * Normalizers used at read time.
 *
 * Better Auth types `additionalFields` as optional, and a document written
 * outside the create hook could be missing them. Failing *closed* — to the
 * least-privileged value — keeps authorization predictable.
 */
export function normalizeRole(value: unknown): Role {
  return isRole(value) ? value : 'USER';
}

export function normalizeProviderType(value: unknown): ProviderType {
  return isProviderType(value) ? value : 'PATIENT';
}

export function normalizeVerificationStatus(value: unknown): VerificationStatus {
  return isVerificationStatus(value) ? value : 'NOT_REQUIRED';
}