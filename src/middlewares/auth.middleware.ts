/**
 * Authentication & authorization middleware.
 *
 * Sessions are always validated against Better Auth (and therefore MongoDB) —
 * never reconstructed from a cookie, header or request body on trust. Any route
 * that needs an identity is guarded with `requireAuth`, and any route that needs
 * a capability adds `requireRole`.
 */

import { fromNodeHeaders } from 'better-auth/node';
import type { NextFunction, Request, RequestHandler, Response } from 'express';

import { auth } from '../config/auth.js';
import { normalizeRole, type Role } from '../types/auth.js';
import { ApiError } from '../utils/index.js';

/**
 * Resolves the session from request headers. Returns `null` when the caller is
 * not authenticated; throws only on unexpected failures.
 */
export async function resolveSession(req: Request) {
  return auth.api.getSession({
    headers: fromNodeHeaders(req.headers),
  });
}

/** Attaches the session when present, but never rejects the request. */
export const optionalAuth: RequestHandler = async (req, _res, next) => {
  try {
    const session = await resolveSession(req);

    if (session) {
      req.auth = session;
    }

    next();
  } catch (error) {
    next(error);
  }
};

/** Rejects the request with `401` unless a valid session cookie is presented. */
export const requireAuth: RequestHandler = async (req, _res, next) => {
  try {
    const session = await resolveSession(req);

    if (!session) {
      throw ApiError.unauthorized('Authentication required. Please sign in.');
    }

    req.auth = session;
    next();
  } catch (error) {
    next(error);
  }
};

/**
 * Rejects the request with `403` unless the server-side role matches.
 *
 * The role is read from the validated session record, so a client cannot spoof
 * it. Mount this *after* `requireAuth`.
 */
export function requireRole(...allowedRoles: Role[]): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.auth) {
      next(ApiError.unauthorized('Authentication required. Please sign in.'));
      return;
    }

    if (!allowedRoles.includes(normalizeRole(req.auth.user.role))) {
      next(ApiError.forbidden('You do not have permission to perform this action.'));
      return;
    }

    next();
  };
}