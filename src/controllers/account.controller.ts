/**
 * Account controller — HTTP concerns only (parse, authorize, respond).
 * Persistence is delegated to `services/account.service.ts`.
 */

import type { Request, Response } from 'express';
import { z } from 'zod';

import { env } from '../config/index.js';
import { registerOperator } from '../services/account.service.js';
import {
  normalizeProviderType,
  normalizeRole,
  normalizeVerificationStatus,
} from '../types/auth.js';
import { ApiError, sendSuccess } from '../utils/index.js';

/** Provider types a user may request operator access for. */
const requestableProviderTypes = ['DOCTOR', 'CLINIC'] as const;

const operatorRequestSchema = z.object({
  providerType: z.enum(requestableProviderTypes),
});

/** `GET /api/account/auth-options` — public capability discovery for the UI. */
export function getAuthOptions(_req: Request, res: Response): void {
  sendSuccess(res, {
    statusCode: 200,
    message: 'Authentication options',
    data: {
      emailPasswordEnabled: true,
      googleEnabled: env.googleOAuthEnabled,
    },
  });
}

/** `GET /api/account/me` — proves the session cookie is valid server-side. */
export function getCurrentAccount(req: Request, res: Response): void {
  if (!req.auth) {
    throw ApiError.unauthorized('Authentication required. Please sign in.');
  }

  const { user, session } = req.auth;

  sendSuccess(res, {
    statusCode: 200,
    message: 'Session is valid',
    data: {
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        emailVerified: user.emailVerified,
        image: user.image ?? null,
        role: normalizeRole(user.role),
        providerType: normalizeProviderType(user.providerType),
        verificationStatus: normalizeVerificationStatus(user.verificationStatus),
        createdAt: user.createdAt,
      },
      session: {
        expiresAt: session.expiresAt,
        createdAt: session.createdAt,
      },
    },
  });
}

/**
 * `POST /api/account/operator-request`
 *
 * Completes operator onboarding for accounts that did not declare a provider
 * type at registration (typically Google sign-ups, where an extra parameter
 * cannot be carried through the OAuth redirect).
 *
 * Guard rails:
 *  - Only a `USER` account may request operator access; operators and admins
 *    are rejected with `409`.
 *  - `ADMIN` is not an accepted value and `role` is derived on the server, so
 *    this endpoint can never grant admin capability.
 */
export async function requestOperatorAccess(req: Request, res: Response): Promise<void> {
  if (!req.auth) {
    throw ApiError.unauthorized('Authentication required. Please sign in.');
  }

  const parsed = operatorRequestSchema.safeParse(req.body);

  if (!parsed.success) {
    throw ApiError.badRequest('Invalid account type. Expected DOCTOR or CLINIC.', {
      issues: parsed.error.issues,
    });
  }

  if (normalizeRole(req.auth.user.role) !== 'USER') {
    throw ApiError.conflict('This account is already registered as an operator.');
  }

  const registration = await registerOperator(req.auth.user.id, parsed.data.providerType);

  sendSuccess(res, {
    statusCode: 200,
    message: 'Operator access requested. Your account is pending verification.',
    data: registration,
  });
}