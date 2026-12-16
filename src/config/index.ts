/**
 * Configuration barrel — import environment values from here.
 *
 * Example:
 *   import { env } from '../config/index.js';
 */

export { connectDatabase, disconnectDatabase, getDb, getMongoClient } from './database.js';
export { env, type Env } from './env.js';