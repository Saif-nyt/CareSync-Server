/**
 * Better Auth server instance.
 *
 * This is the single source of truth for authentication. There is deliberately
 * no second, hand-rolled auth system: sessions, password hashing, cookies and
 * OAuth all belong to Better Auth, and MongoDB is the only store.
 *
 * Roles are *server-owned*. A client may choose `providerType` (PATIENT /
 * DOCTOR / CLINIC), but `role` and `verificationStatus` are derived on the
 * server in `databaseHooks.user.create.before` and are marked `input: false`,
 * so they can never be written by a request body.
 */

import { betterAuth } from 'better-auth';
import { mongodbAdapter } from 'better-auth/adapters/mongodb';
import { APIError, createAuthMiddleware } from 'better-auth/api';
import { jwt } from 'better-auth/plugins';

import { getDb } from './database.js';
import { env } from './env.js';
import {
  PROVIDER_TYPES,
  ROLES,
  VERIFICATION_STATUSES,
  isProviderType,
  resolveRole,
  resolveVerificationStatus,
  type ProviderType,
} from '../types/auth.js';

const db = getDb();

/**
 * Google is only wired up when both credentials exist. Without them the
 * provider is absent rather than broken: the API reports `googleEnabled: false`
 * and the UI hides the button.
 */
/**
 * Assignment password rule (`FR-AUTH-08`): at least 6 characters with one
 * uppercase and one lowercase letter. Better Auth enforces the length; this
 * hook adds the mixed-case rule server-side so it cannot be bypassed by
 * calling the auth API directly.
 */
const PASSWORD_POLICY_MESSAGE =
  'Password must be at least 6 characters and include at least one uppercase and one lowercase letter.';

function assertPasswordPolicy(password: unknown): void {
  if (typeof password !== 'string') return;
  if (password.length < 6 || !/[a-z]/.test(password) || !/[A-Z]/.test(password)) {
    throw new APIError('BAD_REQUEST', { message: PASSWORD_POLICY_MESSAGE });
  }
}

const PROFILE_IMAGE_URL_MESSAGE =
  'Profile image URL must be a valid http(s) image link (max 500 characters).';

/**
 * Optional profile image URL validation (server-side, for sign-up and any
 * Better Auth user update). Only absolute http(s) URLs are accepted — no
 * `javascript:`, `data:` or credentialed URLs. An empty value clears it.
 */
function normalizedProfileImageUrl(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== 'string') {
    throw new APIError('BAD_REQUEST', { message: PROFILE_IMAGE_URL_MESSAGE });
  }
  const trimmed = value.trim();
  if (trimmed === '') return null;
  if (trimmed.length > 500) {
    throw new APIError('BAD_REQUEST', { message: PROFILE_IMAGE_URL_MESSAGE });
  }

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new APIError('BAD_REQUEST', { message: PROFILE_IMAGE_URL_MESSAGE });
  }

  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new APIError('BAD_REQUEST', { message: PROFILE_IMAGE_URL_MESSAGE });
  }
  if (url.username || url.password) {
    throw new APIError('BAD_REQUEST', { message: PROFILE_IMAGE_URL_MESSAGE });
  }
  if (!url.hostname.includes('.') && url.hostname !== 'localhost') {
    throw new APIError('BAD_REQUEST', { message: PROFILE_IMAGE_URL_MESSAGE });
  }
  if (url.pathname === '/' || url.pathname === '') {
    throw new APIError('BAD_REQUEST', {
      message: 'Profile image URL must point to an image file (for example https://…/photo.jpg).',
    });
  }

  return url.toString();
}

const socialProviders = env.googleOAuthEnabled
  ? {
      google: {
        clientId: env.GOOGLE_CLIENT_ID as string,
        clientSecret: env.GOOGLE_CLIENT_SECRET as string,
        prompt: 'select_account' as const,
      },
    }
  : {};

export const auth = betterAuth({
  appName: 'CareSync',
  baseURL: env.BETTER_AUTH_URL,
  secret: env.BETTER_AUTH_SECRET,

  // Standalone MongoDB has no transactions, so the client is intentionally not
  // passed to the adapter (per Better Auth's MongoDB adapter guidance).
  database: mongodbAdapter(db),

  // Browser origins allowed to drive the auth endpoints.
  trustedOrigins: [...env.frontendOrigins],

  /** OAuth/API failures that redirect should land on the frontend login page. */
  onAPIError: {
    errorURL: `${env.frontendOrigins[0] ?? 'http://localhost:3000'}/login?error=oauth`,
  },

  emailAndPassword: {
    enabled: true,
    minPasswordLength: 6,
    maxPasswordLength: 128,
    // Registration returns a session immediately; the UI then routes by role.
    autoSignIn: true,
  },

  socialProviders,

  /**
   * Account linking for verified social providers.
   *
   * New Google users are created as PATIENT (see `databaseHooks.user.create`).
   * Existing password accounts are never duplicated: implicit linking only
   * happens under Better Auth's safe rules (trusted provider + verified email).
   */
  account: {
    accountLinking: {
      enabled: true,
      trustedProviders: ['google'],
    },
  },

  user: {
    additionalFields: {
      /** Capability label. Server-owned: never accepted from a request body. */
      role: {
        type: [...ROLES],
        required: false,
        defaultValue: 'USER',
        input: false,
      },
      /** What kind of account this is. Chosen by the user at registration. */
      providerType: {
        type: [...PROVIDER_TYPES],
        required: false,
        defaultValue: 'PATIENT',
        input: true,
      },
      /** Operator onboarding state. Server-owned. */
      verificationStatus: {
        type: [...VERIFICATION_STATUSES],
        required: false,
        defaultValue: 'NOT_REQUIRED',
        input: false,
      },
      /** Account lifecycle. `SUSPENDED` revokes every capability immediately. */
      status: {
        type: ['ACTIVE', 'SUSPENDED'],
        required: false,
        defaultValue: 'ACTIVE',
        input: false,
      },
    },
  },

  session: {
    /** 7 days of persistent session, refreshed at most once per day. */
    expiresIn: 60 * 60 * 24 * 7,
    updateAge: 60 * 60 * 24,
  },

  advanced: {
    defaultCookieAttributes: (() => {
      /**
       * The deployed frontend and API live on different `*.vercel.app`
       * subdomains, which browsers treat as cross-site. A `SameSite=Lax`
       * cookie is therefore discarded on XHR signup/login responses. HTTPS
       * deployments use `SameSite=None; Secure` so credentialed cross-origin
       * auth requests keep the session; local HTTP keeps `Lax`.
       */
      const crossSiteHttps =
        env.isProduction || Boolean(process.env.VERCEL || process.env.VERCEL_ENV);

      return {
        httpOnly: true,
        sameSite: crossSiteHttps ? ('none' as const) : ('lax' as const),
        secure: crossSiteHttps,
        path: '/',
      };
    })(),
  },

  /**
   * Official JWT plugin (assignment challenge CH-3).
   *
   * `/api/auth/token` mints a JWT for the current session and `/api/auth/jwks`
   * publishes the verification keys. The API accepts either the session cookie
   * or a Bearer JWT and resolves both through one authorization layer — see
   * `docs/requirements/06-jwt-authentication-approach.md`.
   */
  plugins: [
    jwt({
      jwt: {
        issuer: env.BETTER_AUTH_URL,
        audience: env.BETTER_AUTH_URL,
        expirationTime: '15m',
        definePayload: ({ user, session }) => ({
          sub: user.id,
          sid: session.id,
          email: user.email,
          role: user.role,
          providerType: user.providerType,
        }),
      },
      jwks: {
        keyPairConfig: { alg: 'EdDSA', crv: 'Ed25519' },
      },
    }),
  ],

  hooks: {
    before: createAuthMiddleware(async (ctx) => {
      const body = ctx.body as Record<string, unknown> | undefined;

      if (ctx.path === '/sign-up/email') {
        assertPasswordPolicy(body?.password);
      } else if (ctx.path === '/change-password' || ctx.path === '/reset-password') {
        assertPasswordPolicy(body?.newPassword);
      }
    }),
  },

  databaseHooks: {
    user: {
      create: {
        before: async (user) => {
          const requested = (user as Record<string, unknown>).providerType;

          // Reject unknown values instead of silently downgrading them.
          if (requested !== undefined && !isProviderType(requested)) {
            throw new APIError('BAD_REQUEST', {
              message: 'Invalid account type. Expected PATIENT, DOCTOR or CLINIC.',
            });
          }

          const providerType: ProviderType = requested ?? 'PATIENT';
          const image = normalizedProfileImageUrl((user as Record<string, unknown>).image);

          return {
            data: {
              ...user,
              ...(image !== undefined ? { image } : {}),
              providerType,
              role: resolveRole(providerType),
              verificationStatus: resolveVerificationStatus(providerType),
            },
          };
        },
      },
      update: {
        before: async (user) => {
          const candidate = user as Record<string, unknown>;
          if (!('image' in candidate)) return { data: user };
          const image = normalizedProfileImageUrl(candidate.image);
          return { data: { ...candidate, image: image ?? null } };
        },
      },
    },
  },
});

/**
 * Session types, inferred from the configured Better Auth instance.
 *
 * Better Auth surfaces `additionalFields` as optional values, so authorization
 * code normalizes them with the helpers in `types/auth.ts` before comparing.
 */
export type AuthSession = typeof auth.$Infer.Session;
export type AuthUser = AuthSession['user'];