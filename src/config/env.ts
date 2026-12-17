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

export const env = {
  ...parsed,
  NODE_ENV: parsed.NODE_ENV as NodeEnvironment,
  frontendOrigins,
  googleOAuthEnabled,
  imageUploadEnabled,
  adminSeedEnabled,
  isProduction: parsed.NODE_ENV === 'production',
  isDevelopment: parsed.NODE_ENV === 'development',
  isTest: parsed.NODE_ENV === 'test',
} as const;
