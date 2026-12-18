/**
 * Centralized, validated environment configuration.
 */

import dotenv from 'dotenv';
import { z } from 'zod';

import type { NodeEnvironment } from '../types/index.js';

dotenv.config({ quiet: true });

const PLACEHOLDER_SECRETS = new Set([
  'change-me-generate-with-openssl-rand-base64-32',
  'your-secret-key-change-me-in-production',
]);

/** Treats an empty value (e.g. `GOOGLE_CLIENT_ID=`) the same as "not set". */
const optionalNonEmpty = z
  .string()
  .trim()
  .optional()
  .transform((value) => (value && value.length > 0 ? value : undefined));

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(5001),
    /** Origin(s) allowed by CORS and by Better Auth's `trustedOrigins`. */
    FRONTEND_URL: z.string().trim().min(1).default('http://localhost:3000'),

    MONGODB_URI: z
      .string()
      .trim()
      .min(1, 'MONGODB_URI is required')
      .refine(
        (value) => /^mongodb(\+srv)?:\/\/.+/.test(value),
        'MONGODB_URI must start with mongodb:// or mongodb+srv://',
      )
      .refine(
        (value) => /^mongodb(\+srv)?:\/\/[^/]+\/[^/?]+/.test(value),
        'MONGODB_URI must include a database name, e.g. mongodb://127.0.0.1:27017/caresync',
      ),

    BETTER_AUTH_SECRET: z
      .string()
      .min(32, 'BETTER_AUTH_SECRET must be at least 32 characters')
      .refine(
        (value) => !PLACEHOLDER_SECRETS.has(value),
        'BETTER_AUTH_SECRET still contains the example placeholder — generate a real secret',
      ),

    BETTER_AUTH_URL: z.url('BETTER_AUTH_URL must be a valid URL'),

    /** Optional: Google OAuth is only enabled when both values are present. */
    GOOGLE_CLIENT_ID: optionalNonEmpty,
    GOOGLE_CLIENT_SECRET: optionalNonEmpty,

    /** Optional: avatar uploads. Endpoint reports a clear error when absent. */
    IMGBB_API_KEY: optionalNonEmpty,

    /** Optional: credentials for the seeded administrator account. */
    ADMIN_EMAIL: optionalNonEmpty,
    ADMIN_PASSWORD: optionalNonEmpty,

    /** Rate limiting (requests per window per IP) for the auth surface. */
    RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
    RATE_LIMIT_MAX: z.coerce.number().int().positive().default(120),
    AUTH_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(20),

    /**
     * Stripe payments (optional). Endpoints return an actionable 503 until the
     * secret key is present; the webhook endpoint refuses events until the
     * signing secret is configured. Never expose these to the frontend.
     */
    STRIPE_SECRET_KEY: optionalNonEmpty,
    STRIPE_WEBHOOK_SECRET: optionalNonEmpty,
    /** Stripe presentment currency (3-letter ISO code, lowercase). */
    PAYMENT_CURRENCY: z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^[a-z]{3}$/, 'PAYMENT_CURRENCY must be a 3-letter ISO currency code')
      .default('usd'),
    /**
     * Platform fee currency. Appointments are priced in BDT; Stripe does not
     * process BDT, so fees are converted at BDT per 1 unit of PAYMENT_CURRENCY.
     */
    PAYMENT_FEE_CURRENCY: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z]{3}$/, 'PAYMENT_FEE_CURRENCY must be a 3-letter ISO currency code')
      .default('BDT'),
    PAYMENT_FX_RATE: z.coerce.number().positive().default(1),
    /**
     * Optional Stripe API base URL override (for example a local mock in
     * automated tests). Leave unset in normal development and production.
     */
    STRIPE_API_BASE_URL: optionalNonEmpty,

    /**
     * Development-only catalogue switch. When true outside production, the
     * public doctor queries may include curated catalogue fixtures (seeded
     * sample doctors); it is always forced off in production/Vercel runtimes.
     */
    INCLUDE_TEST_FIXTURES: z
      .union([z.boolean(), z.string()])
      .optional()
      .transform((value) => value === true || value === 'true' || value === '1'),

    /**
     * Explicit demo-catalogue switch for deployed environments. When true,
     * ONLY curated `doctors-json-seed` profiles (clearly labelled DEMO PROFILE)
     * may appear publicly. E2E fixtures always remain hidden. Default: false.
     */
    ENABLE_DEMO_DOCTORS: z
      .union([z.boolean(), z.string()])
      .optional()
      .transform((value) => value === true || value === 'true' || value === '1'),
  })
  .superRefine((data, ctx) => {
    const hasId = Boolean(data.GOOGLE_CLIENT_ID);
    const hasSecret = Boolean(data.GOOGLE_CLIENT_SECRET);

    if (hasId !== hasSecret) {
      ctx.addIssue({
        code: 'custom',
        path: [hasId ? 'GOOGLE_CLIENT_SECRET' : 'GOOGLE_CLIENT_ID'],
        message:
          'GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must be configured together (or both omitted).',
      });
    }
  });

export type Env = z.infer<typeof envSchema>;

function formatIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => `  - ${issue.path.join('.') || '(root)'}: ${issue.message}`)
    .join('\n');
}

function loadEnv(): Env {
  const result = envSchema.safeParse(process.env);

  if (!result.success) {
    console.error('Invalid environment configuration:\n' + formatIssues(result.error));
    process.exit(1);
  }

  return result.data;
}

const parsed = loadEnv();

const frontendOrigins: readonly string[] = parsed.FRONTEND_URL.split(',')
  .map((origin) => origin.trim().replace(/\/+$/, ''))
  .filter((origin) => origin.length > 0);

const googleOAuthEnabled = Boolean(parsed.GOOGLE_CLIENT_ID && parsed.GOOGLE_CLIENT_SECRET);
const imageUploadEnabled = Boolean(parsed.IMGBB_API_KEY);
const adminSeedEnabled = Boolean(parsed.ADMIN_EMAIL && parsed.ADMIN_PASSWORD);
const stripeEnabled = Boolean(parsed.STRIPE_SECRET_KEY);
const stripeWebhookEnabled = Boolean(parsed.STRIPE_WEBHOOK_SECRET);
const isProductionRuntime =
  parsed.NODE_ENV === 'production' || Boolean(process.env.VERCEL || process.env.VERCEL_ENV);
const includeTestFixtures = !isProductionRuntime && parsed.INCLUDE_TEST_FIXTURES;
const demoDoctorsVisible = parsed.ENABLE_DEMO_DOCTORS || includeTestFixtures;
const stripeLiveMode = Boolean(
  parsed.STRIPE_SECRET_KEY && /^(sk|rk)_live_/.test(parsed.STRIPE_SECRET_KEY),
);

export const env = {
  ...parsed,
  NODE_ENV: parsed.NODE_ENV as NodeEnvironment,
  frontendOrigins,
  googleOAuthEnabled,
  imageUploadEnabled,
  adminSeedEnabled,
  stripeEnabled,
  stripeWebhookEnabled,
  isProductionRuntime,
  includeTestFixtures,
  demoDoctorsVisible,
  stripeLiveMode,
  isProduction: parsed.NODE_ENV === 'production',
  isDevelopment: parsed.NODE_ENV === 'development',
  isTest: parsed.NODE_ENV === 'test',
} as const;
