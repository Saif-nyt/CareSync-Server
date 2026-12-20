/**
 * MongoDB connection management.
 *
 * A single `MongoClient` is shared for the whole process. `getDb()` is cheap and
 * synchronous so it can be called at module load time (Better Auth needs the
 * `Db` instance when the auth instance is created); the actual socket is opened
 * by `connectDatabase()` during startup.
 */

import { MongoClient, type Db } from 'mongodb';

import { env } from './env.js';
import { logger } from '../utils/index.js';

const clientOptions = {
  appName: 'caresync-api',
  /** Fail fast instead of hanging when MongoDB is unreachable. */
  serverSelectionTimeoutMS: 5_000,
  /**
   * Serverless instances each own one client, so an unbounded default pool
   * (up to 100 sockets) can exhaust Atlas connection limits under a burst of
   * concurrent functions. Ten sockets per instance is ample for this API's
   * query profile and keeps total connections bounded.
   */
  maxPoolSize: 10,
  minPoolSize: 0,
  /** Release idle sockets so paused serverless instances do not hold them. */
  maxIdleTimeMS: 30_000,
} as const;

let client: MongoClient | undefined;

export function getMongoClient(): MongoClient {
  if (!client) {
    client = new MongoClient(env.MONGODB_URI, clientOptions);
  }

  return client;
}

/** The application database, resolved from the database name in `MONGODB_URI`. */
export function getDb(): Db {
  // `db()` without an argument resolves the database name from the URI, which
  // env validation guarantees is present.
  return getMongoClient().db();
}

/**
 * Opens the connection and verifies the server is reachable.
 * Called once during startup, before the HTTP server starts listening.
 */
export async function connectDatabase(): Promise<Db> {
  const mongoClient = getMongoClient();

  await mongoClient.connect();
  await mongoClient.db().command({ ping: 1 });

  const db = getDb();
  logger.info(`MongoDB connected — database "${db.databaseName}"`);

  return db;
}

export async function disconnectDatabase(): Promise<void> {
  if (!client) return;

  await client.close();
  client = undefined;
  logger.info('MongoDB connection closed.');
}