/**
 * Unified authentication & authorization resolver.
 *
 * Two credential formats, one authorization layer:
 *   - the Better Auth session cookie (browser), and
 *   - a Bearer JWT minted by Better Auth's official JWT plugin.
 *
 * Whichever is presented, the request ends up with the same `AuthContext`.
 * Crucially, **role and status are always read from the trusted user document**,
 * never from the JWT's `role` claim — a signed token is a snapshot, and a
 * demoted or suspended account must lose capability immediately.
 */

import { fromNodeHeaders } from 'better-auth/node';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { ObjectId } from 'mongodb';

import { auth } from '../config/auth.js';
import { env } from '../config/index.js';
import { COLLECTIONS, db, userFilter, users, type UserDocument } from '../db/collections.js';
import {
  normalizeAccountStatus,
  normalizeProviderType,
  normalizeRole,
  normalizeVerificationStatus,
  type AccountStatus,
  type ProviderType,
  type Role,
  type VerificationStatus,
} from '../types/auth.js';
import { ApiError } from '../utils/index.js';

export interface AuthContext {
  userId: string;
  email: string;
  name: string;
  role: Role;
  providerType: ProviderType;
  verificationStatus: VerificationStatus;
  status: AccountStatus;
  sessionId?: string;
  via: 'session' | 'jwt';
}

/** Cached remote JWKS — `jose` re-fetches only when it sees an unknown `kid`. */
let jwks: ReturnType<typeof createRemoteJWKSet> | undefined;

function getJwks() {
  if (!jwks) {
    jwks = createRemoteJWKSet(new URL('/api/auth/jwks', env.BETTER_AUTH_URL));
  }
  return jwks;
}

async function buildContext(user: UserDocument, via: AuthContext['via'], sessionId?: string): Promise<AuthContext> {
  const status = normalizeAccountStatus(user.status);

  if (status === 'SUSPENDED') {
    throw ApiError.forbidden(
      user.suspendedReason
        ? `Your account is suspended: ${user.suspendedReason}`
        : 'Your account is suspended. Please contact support.',
    );
  }

  return {
    userId: user._id.toHexString(),
    email: user.email,
    name: user.name,
    role: normalizeRole(user.role),
    providerType: normalizeProviderType(user.providerType),
    verificationStatus: normalizeVerificationStatus(user.verificationStatus),
    status,
    ...(sessionId ? { sessionId } : {}),
    via,
  };
}

async function loadUser(userId: string): Promise<UserDocument> {
  const user = await users().findOne(userFilter(userId));

  if (!user) {
    throw ApiError.unauthorized('Your account could not be found. Please sign in again.');
  }

  return user;
}

async function fromBearerToken(token: string): Promise<AuthContext> {
  let payload: Awaited<ReturnType<typeof jwtVerify>>['payload'];

  try {
    const verified = await jwtVerify(token, getJwks(), {
      issuer: env.BETTER_AUTH_URL,
      audience: env.BETTER_AUTH_URL,
    });
    payload = verified.payload;
  } catch {
    // Signature, issuer, audience or expiry failure — all indistinguishable to
    // the caller on purpose.
    throw ApiError.unauthorized('Invalid or expired credentials.');
  }

  if (typeof payload.sub !== 'string' || payload.sub.length === 0) {
    throw ApiError.unauthorized('Invalid or expired credentials.');
  }

  const user = await loadUser(payload.sub);
  const sessionId = typeof payload.sid === 'string' ? payload.sid : undefined;

  // A signed JWT is only valid while its backing Better Auth session still
  // exists (and has not expired). Without this check a signed-out or revoked
  // session could keep calling the API until the token's 15-minute expiry.
  if (!sessionId || !ObjectId.isValid(sessionId)) {
    throw ApiError.unauthorized('Invalid or expired credentials.');
  }

  const session = await db()
    .collection(COLLECTIONS.session)
    .findOne({ _id: new ObjectId(sessionId), expiresAt: { $gt: new Date() } });

  const sessionOwner = session?.userId === undefined ? undefined : String(session.userId);
  if (!session || sessionOwner !== user._id.toHexString()) {
    throw ApiError.unauthorized('Your session has ended. Please sign in again.');
  }

  return buildContext(user, 'jwt', sessionId);
}

async function fromSessionCookie(req: Request): Promise<AuthContext> {
  const session = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) });

  if (!session) {
    throw ApiError.unauthorized('Authentication required. Please sign in.');
  }

  const user = await loadUser(session.user.id);

  return buildContext(user, 'session', session.session.id);
}

/** Resolves the caller, or `null` when no credential was presented. */
export async function resolveAuthContext(req: Request): Promise<AuthContext | null> {
  const header = req.headers.authorization;

  if (header?.startsWith('Bearer ')) {
    return fromBearerToken(header.slice(7).trim());
  }

  const hasCookie = Boolean(req.headers.cookie?.includes('better-auth'));
  if (!hasCookie) return null;

  try {
    return await fromSessionCookie(req);
  } catch (error) {
    if (error instanceof ApiError && error.statusCode === 401) return null;
    throw error;
  }
}

/** Attaches the caller when present; never rejects. */
export const optionalAuth: RequestHandler = async (req, _res, next) => {
  try {
    const context = await resolveAuthContext(req);
    if (context) req.auth = context;
    next();
  } catch (error) {
    next(error);
  }
};

/** Rejects with `401` when unauthenticated, `403` when suspended. */
export const requireAuth: RequestHandler = async (req, _res, next) => {
  try {
    const context = await resolveAuthContext(req);

    if (!context) {
      throw ApiError.unauthorized('Authentication required. Please sign in.');
    }

    req.auth = context;
    next();
  } catch (error) {
    next(error);
  }
};

/** Rejects with `403` unless the trusted role is in the allow-list. */
export function requireRole(...allowedRoles: Role[]): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.auth) {
      next(ApiError.unauthorized('Authentication required. Please sign in.'));
      return;
    }

    if (!allowedRoles.includes(req.auth.role)) {
      next(ApiError.forbidden('You do not have permission to perform this action.'));
      return;
    }

    next();
  };
}

/** Requires an administrator. */
export const requireAdmin = requireRole('ADMIN');

/**
 * Requires a verified operator.
 *
 * Business rule BR-38: unverified or rejected practitioners cannot act as
 * bookable providers. Admins pass through because they act on the platform
 * rather than as providers.
 */
export const requireVerifiedOperator: RequestHandler = (req, _res, next) => {
  if (!req.auth) {
    next(ApiError.unauthorized('Authentication required. Please sign in.'));
    return;
  }

  if (req.auth.role === 'ADMIN') {
    next();
    return;
  }

  if (req.auth.role !== 'OPERATOR') {
    next(ApiError.forbidden('This action is only available to practitioner accounts.'));
    return;
  }

  if (req.auth.verificationStatus !== 'VERIFIED') {
    next(
      ApiError.forbidden(
        'Your practitioner account is still being verified. This action unlocks once an administrator approves it.',
      ),
    );
    return;
  }

  next();
};

/** Narrowing helper for handlers mounted behind `requireAuth`. */
export function authOf(req: Request): AuthContext {
  if (!req.auth) {
    throw ApiError.unauthorized('Authentication required. Please sign in.');
  }
  return req.auth;
}