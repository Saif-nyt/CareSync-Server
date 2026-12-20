/**
 * Cross-site request forgery (CSRF) guard for cookie-authenticated mutations.
 *
 * Production session cookies are `SameSite=None; Secure` because the frontend
 * and API live on different sites, so the browser would attach them to a
 * cross-site HTML form POST. Browsers cannot set custom headers or a JSON body
 * on such a form without a CORS preflight (which this API rejects), so every
 * mutating request carrying a session cookie must prove it came from a trusted
 * CareSync origin or be an explicit JSON request.
 *
 * Bearer-token requests are exempt: the credential is not ambient, so a
 * cross-site page cannot make the browser attach it.
 */

import type { Request, RequestHandler } from 'express';

import { env } from '../config/index.js';
import { ApiError } from '../utils/index.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const JSON_CONTENT_TYPE = /^application\/(?:[\w.+-]+\+)?json(?:\s*;|$)/i;

/** Reduces a URL to its serialized origin, or `null` when it is malformed. */
function normalizedOrigin(value: string): string | null {
  try {
    return new URL(value).origin.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

function hasSessionCookie(req: Request): boolean {
  return Boolean(req.headers.cookie?.includes('better-auth'));
}

export function csrfProtection(): RequestHandler {
  const allowedOrigins = new Set(env.frontendOrigins.map((origin) => origin.replace(/\/+$/, '')));

  return (req, _res, next) => {
    if (SAFE_METHODS.has(req.method)) {
      next();
      return;
    }

    // Non-ambient credentials cannot be attached by a third-party page.
    if (req.headers.authorization?.startsWith('Bearer ')) {
      next();
      return;
    }

    if (!hasSessionCookie(req)) {
      next();
      return;
    }

    const origin = req.headers.origin;
    if (typeof origin === 'string' && origin.length > 0) {
      const normalized = normalizedOrigin(origin);
      if (normalized && allowedOrigins.has(normalized)) {
        next();
        return;
      }
      next(ApiError.forbidden('Cross-site request blocked: origin is not allowed.'));
      return;
    }

    const referer = req.headers.referer;
    if (typeof referer === 'string' && referer.length > 0) {
      const normalized = normalizedOrigin(referer);
      if (normalized && allowedOrigins.has(normalized)) {
        next();
        return;
      }
      next(ApiError.forbidden('Cross-site request blocked: referrer is not allowed.'));
      return;
    }

    // No Origin/Referer: allow only JSON, which a cross-site HTML form cannot
    // send without a CORS preflight that this API rejects.
    const contentType = req.headers['content-type'] ?? '';
    if (JSON_CONTENT_TYPE.test(contentType)) {
      next();
      return;
    }

    next(
      ApiError.forbidden(
        'Cross-site request blocked: expected a JSON request from the CareSync app.',
      ),
    );
  };
}
