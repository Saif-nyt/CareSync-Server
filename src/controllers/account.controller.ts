/**
 * Account endpoints — identity, capability discovery and operator onboarding.
 */

import type { Request, Response } from 'express';
import { z } from 'zod';

import { env } from '../config/index.js';
import { authOf } from '../middlewares/index.js';
import { registerOperator } from '../services/account.service.js';
import { resolveRole, resolveVerificationStatus } from '../types/auth.js';
import { ApiError, sendSuccess } from '../utils/index.js';

const operatorRequestSchema = z.object({
  providerType: z.enum(['DOCTOR', 'CLINIC']),
});

/** `GET /api/account/auth-options` — public capability discovery for the UI. */
export function getAuthOptions(_req: Request, res: Response): void {
  sendSuccess(res, {
    statusCode: 200,
    message: 'Authentication options',
    data: {
      emailPasswordEnabled: true,
      googleEnabled: env.googleOAuthEnabled,
      imageUploadEnabled: env.imageUploadEnabled,
    },
  });
}

/** `GET /api/account/me` — the authoritative caller identity. */
export function getCurrentAccount(req: Request, res: Response): void {
  const auth = authOf(req);

  sendSuccess(res, {
    statusCode: 200,
    message: 'Session is valid',
    data: {
      user: {
        id: auth.userId,
        name: auth.name,
        email: auth.email,
        role: auth.role,
        providerType: auth.providerType,
        verificationStatus: auth.verificationStatus,
        status: auth.status,
      },
      credential: auth.via,
    },
  });
}

/**
 * `POST /api/account/operator-request`
 *
 * Completes operator onboarding for accounts that did not declare a provider
 * type at registration (Google sign-ups). `role` is derived server-side, so
 * `ADMIN` is unreachable from here.
 */
export async function requestOperatorAccess(req: Request, res: Response): Promise<void> {
  const auth = authOf(req);
  const parsed = operatorRequestSchema.safeParse(req.body);

  if (!parsed.success) {
    throw ApiError.badRequest('Invalid account type. Expected DOCTOR or CLINIC.', {
      issues: parsed.error.issues,
    });
  }

  if (auth.role !== 'USER') {
    throw ApiError.conflict('This account is already registered as an operator.');
  }

  const providerType = parsed.data.providerType;
  const registration = await registerOperator(auth.userId, providerType);

  sendSuccess(res, {
    statusCode: 200,
    message: 'Operator access requested. Your account is pending verification.',
    data: {
      ...registration,
      role: resolveRole(providerType),
      verificationStatus: resolveVerificationStatus(providerType),
    },
  });
}