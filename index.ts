/**
 * CareSync API — single entry point.
 *
 * This file is the ONLY place where Express is initialized. It:
 *   1. opens the MongoDB connection,
 *   2. builds the middleware pipeline,
 *   3. registers every route (including Better Auth),
 *   4. starts the HTTP server and wires graceful shutdown.
 *
 * Route handlers, middleware, services and business logic stay modular under
 * `src/`; this file only wires them together.
 *
 * Pipeline order matters:
 *   security headers → CORS → access logs → Better Auth → body parsing
 *   → application routes → 404 → central error handler
 *
 * Better Auth MUST be mounted before `express.json()`: a body parser consumes
 * the request stream and leaves the auth handler with nothing to read.
 */

import type { IncomingMessage, Server, ServerResponse } from 'node:http';

import { toNodeHandler } from 'better-auth/node';
import cors, { type CorsOptions } from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import morgan from 'morgan';

import { auth } from './src/config/auth.js';
import { connectDatabase, disconnectDatabase, env } from './src/config/index.js';
import { ensureIndexes } from './src/db/indexes.js';
import {
  csrfProtection,
  errorHandler,
  mongoRateLimit,
  notFoundHandler,
  rateLimit,
} from './src/middlewares/index.js';
import { runSeeds } from './src/services/seed.service.js';
import { accountRoutes } from './src/routes/account.routes.js';
import { healthRoutes } from './src/routes/health.routes.js';
import { adminRoutes } from './src/modules/admin/index.js';
import { analyticsRoutes } from './src/modules/analytics/index.js';
import { appointmentRoutes } from './src/modules/appointments/index.js';
import { assistantRoutes } from './src/modules/assistant/index.js';
import { clinicRoutes } from './src/modules/clinics/index.js';
import { contactRoutes } from './src/modules/contact/index.js';
import { departmentRoutes } from './src/modules/departments/index.js';
import { doctorRoutes, normalizeDoctorTestFixtureDefaults } from './src/modules/doctors/index.js';
import {
  migrateLegacyAppointmentPayments,
  paymentRoutes,
  stripeWebhookRoutes,
} from './src/modules/payments/index.js';
import { profileRoutes } from './src/modules/profile/index.js';
import { publicRoutes } from './src/modules/public/index.js';
import { recordRoutes } from './src/modules/records/index.js';
import { reviewRoutes } from './src/modules/reviews/index.js';
import { slotRoutes } from './src/modules/slots/index.js';
import { ApiError, logger } from './src/utils/index.js';

function createCorsOptions(): CorsOptions {
  return {
    origin(origin, callback) {
      // No `Origin` header: same-origin, curl, server-to-server or health probes.
      if (!origin || env.frontendOrigins.includes(origin.replace(/\/+$/, ''))) {
        callback(null, true);
        return;
      }

      callback(ApiError.forbidden(`Origin "${origin}" is not allowed by CORS`));
    },
    // Required: the session cookie is a cross-origin credential.
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    exposedHeaders: ['Content-Length', 'set-auth-token'],
    maxAge: 86_400,
  };
}

/**
 * Builds the Express application. Exported so tests or tooling can mount it
 * without binding a port — but it is never started from anywhere else.
 */
export function createApp(): Express {
  const app = express();

  // Do not advertise the framework.
  app.disable('x-powered-by');

  // Behind Vercel's edge proxy `req.ip` is the proxy address unless Express is
  // told to trust exactly one hop; without this every IP rate-limit bucket
  // would collapse into one global bucket. Never enabled locally, where a
  // client could spoof X-Forwarded-For to dodge limits.
  if (env.isProductionRuntime) {
    app.set('trust proxy', 1);
  }

  // Security headers (CSP, HSTS, X-Frame-Options, ...).
  app.use(helmet());

  // Cross-origin access for the Next.js frontend, with cookies.
  app.use(cors(createCorsOptions()));

  // Authenticated and patient-specific API payloads must never be stored in a
  // browser, proxy or CDN cache. Explicitly disable caching for every /api
  // response (webhook/auth/payments/admin included).
  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    next();
  });

  // HTTP access logs (disabled while running tests).
  app.use(
    morgan(env.isProduction ? 'combined' : 'dev', {
      skip: () => env.isTest,
      stream: { write: (message: string) => void process.stdout.write(message) },
    }),
  );

  // Global API quota — mounted BEFORE Better Auth so credential endpoints are
  // covered too (Better Auth ends the request itself and never calls `next()`).
  app.use('/api', rateLimit({ keyPrefix: 'api' }));

  // Block cross-site cookie-authenticated mutations before any handler runs.
  app.use(csrfProtection());

  // Tighter, shared (MongoDB-backed) bucket for credential endpoints so
  // credential stuffing is limited across all serverless instances.
  const credentialLimiter = mongoRateLimit({
    keyPrefix: 'auth',
    max: env.AUTH_RATE_LIMIT_MAX,
    windowMs: env.RATE_LIMIT_WINDOW_MS,
    key: (req) => req.ip ?? 'unknown',
  });

  for (const credentialPath of [
    '/api/auth/sign-in',
    '/api/auth/sign-up',
    '/api/auth/change-password',
    '/api/auth/request-password-reset',
    '/api/auth/reset-password',
  ]) {
    app.use(credentialPath, credentialLimiter);
  }

  // ---------------------------------------------------------------------------
  // Better Auth — every endpoint under /api/auth is handled by Better Auth.
  // Express 5 uses path-to-regexp v8, hence the named wildcard `*splat`.
  // ---------------------------------------------------------------------------
  const authHandler = toNodeHandler(auth);

  app.all('/api/auth/*splat', (req, res, next) => {
    Promise.resolve(authHandler(req, res)).catch(next);
  });

  // ---------------------------------------------------------------------------
  // Stripe webhook — MUST come before `express.json()`.
  // Signature verification needs the exact raw request body, so the route
  // applies `express.raw()` itself before the global parser can consume it.
  // ---------------------------------------------------------------------------
  app.use('/api/webhooks/stripe', stripeWebhookRoutes);

  // Consultation notes may carry up to two small clinical attachments (base64
  // JSON). Parse that single route with a larger body limit BEFORE the global
  // parser; every other route keeps the strict 1 MB limit.
  app.use('/api/records/consultation-note', express.json({ limit: '4mb' }));

  // Body parsing comes AFTER the auth handler and the Stripe webhook route.
  // Only JSON is accepted: HTML form encodings are a CSRF vector and no
  // CareSync route reads them.
  app.use(express.json({ limit: '1mb' }));

  // ---------------------------------------------------------------------------
  // Application routes — every module is registered here, in `index.ts`.
  // ---------------------------------------------------------------------------
  app.get('/', (_req, res) => {
    res.status(200).json({
      success: true,
      message: 'CareSync API is running',
      data: {
        status: 'healthy',
        health: `${env.BETTER_AUTH_URL}/api/health`,
      },
    });
  });

  app.use('/api/health', healthRoutes);
  app.use('/api/account', accountRoutes);
  app.use('/api/departments', departmentRoutes);
  app.use('/api/doctors', doctorRoutes);
  app.use('/api/clinics', clinicRoutes);
  app.use('/api/slots', slotRoutes);
  app.use('/api/appointments', appointmentRoutes);
  app.use('/api/payments', paymentRoutes);
  app.use('/api/analytics', analyticsRoutes);
  app.use('/api/public', publicRoutes);
  app.use('/api/reviews', reviewRoutes);
  app.use('/api/records', recordRoutes);
  app.use('/api/profile', profileRoutes);
  app.use('/api/contact', contactRoutes);
  app.use('/api/assistant', assistantRoutes);
  app.use('/api/admin', adminRoutes);

  // Unmatched routes → 404, then all errors → central handler.
  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

let server: Server | undefined;
let isShuttingDown = false;

async function shutdown(signal: string): Promise<void> {
  if (isShuttingDown) return;
  isShuttingDown = true;

  logger.warn(`Received ${signal}. Shutting down gracefully...`);

  const forceExit = setTimeout(() => {
    logger.error('Shutdown timed out. Forcing exit.');
    process.exit(1);
  }, 10_000);

  forceExit.unref();

  if (server) {
    await new Promise<void>((resolve) => {
      server?.close(() => resolve());
    });
    logger.info('HTTP server closed.');
  }

  await disconnectDatabase();
  process.exit(0);
}

async function startServer(): Promise<void> {
  await connectDatabase();
  await normalizeDoctorTestFixtureDefaults();
  await ensureIndexes();
  await migrateLegacyAppointmentPayments();
  await runSeeds();

  const app = createApp();

  server = app.listen(env.PORT, () => {
    logger.info(`CareSync API listening on ${env.BETTER_AUTH_URL} [${env.NODE_ENV}]`);
    logger.info(`Health check:    ${env.BETTER_AUTH_URL}/api/health`);
    logger.info(`Auth endpoints:  ${env.BETTER_AUTH_URL}/api/auth/*`);
    logger.info(`CORS origins:    ${env.frontendOrigins.join(', ')}`);
    logger.info(
      `Google OAuth:    ${env.googleOAuthEnabled ? 'enabled' : 'credentials not set'}`,
    );
    logger.info(
      `Stripe payments: ${env.stripeEnabled ? 'enabled' : 'not configured'} · webhook: ${
        env.stripeWebhookEnabled ? 'configured' : 'not configured'
      }`,
    );
    logger.info(
      `AI assistant:    ${
        env.geminiEnabled
          ? `enabled (model=${env.geminiModel}, thinking=${env.geminiThinkingLevel})`
          : 'not configured (GEMINI_API_KEY missing)'
      }`,
    );
  });
}

process.on('SIGINT', (signal) => void shutdown(signal));
process.on('SIGTERM', (signal) => void shutdown(signal));

process.on('unhandledRejection', (reason) => {
  logger.error('Unhandled promise rejection', reason);
});

process.on('uncaughtException', (error) => {
  logger.error('Uncaught exception. Shutting down.', error);
  void shutdown('uncaughtException');
});

let initialized: Promise<void> | undefined;
let vercelApp: Express | undefined;

async function initializeVercelApp(): Promise<Express> {
  if (!vercelApp) {
    initialized ??= (async () => {
      await connectDatabase();
      await normalizeDoctorTestFixtureDefaults();
      await ensureIndexes();
      await migrateLegacyAppointmentPayments();
      await runSeeds();
      vercelApp = createApp();
    })().catch((error: unknown) => {
      // Allow a later invocation to retry a failed cold start.
      initialized = undefined;
      throw error;
    });
    await initialized;
  }
  return vercelApp!;
}

export default async function handler(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const app = await initializeVercelApp();
  app(req, res);
}

if (!process.env.VERCEL) {
  startServer().catch(async (error: unknown) => {
    logger.error('Failed to start CareSync API', error);
    await disconnectDatabase().catch(() => undefined);
    process.exit(1);
  });
}