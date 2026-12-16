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

import type { Server } from 'node:http';

import { toNodeHandler } from 'better-auth/node';
import cors, { type CorsOptions } from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import morgan from 'morgan';

import { auth } from './src/config/auth.js';
import { connectDatabase, disconnectDatabase, env } from './src/config/index.js';
import { errorHandler, notFoundHandler } from './src/middlewares/index.js';
import { accountRoutes } from './src/routes/account.routes.js';
import { healthRoutes } from './src/routes/health.routes.js';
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

  // Security headers (CSP, HSTS, X-Frame-Options, ...).
  app.use(helmet());

  // Cross-origin access for the Next.js frontend, with cookies.
  app.use(cors(createCorsOptions()));

  // HTTP access logs (disabled while running tests).
  app.use(
    morgan(env.isProduction ? 'combined' : 'dev', {
      skip: () => env.isTest,
      stream: { write: (message: string) => void process.stdout.write(message) },
    }),
  );

  // ---------------------------------------------------------------------------
  // Better Auth — every endpoint under /api/auth is handled by Better Auth.
  // Express 5 uses path-to-regexp v8, hence the named wildcard `*splat`.
  // ---------------------------------------------------------------------------
  const authHandler = toNodeHandler(auth);

  app.all('/api/auth/*splat', (req, res, next) => {
    Promise.resolve(authHandler(req, res)).catch(next);
  });

  // Body parsing comes AFTER the auth handler.
  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: true, limit: '1mb' }));

  // ---------------------------------------------------------------------------
  // Application routes
  // ---------------------------------------------------------------------------
  app.use('/api/health', healthRoutes);
  app.use('/api/account', accountRoutes);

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

  const app = createApp();

  server = app.listen(env.PORT, () => {
    logger.info(`CareSync API listening on ${env.BETTER_AUTH_URL} [${env.NODE_ENV}]`);
    logger.info(`Health check:    ${env.BETTER_AUTH_URL}/api/health`);
    logger.info(`Auth endpoints:  ${env.BETTER_AUTH_URL}/api/auth/*`);
    logger.info(`CORS origins:    ${env.frontendOrigins.join(', ')}`);
    logger.info(
      `Google OAuth:    ${env.googleOAuthEnabled ? 'enabled' : 'credentials not set'}`,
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

startServer().catch(async (error: unknown) => {
  logger.error('Failed to start CareSync API', error);
  await disconnectDatabase().catch(() => undefined);
  process.exit(1);
});