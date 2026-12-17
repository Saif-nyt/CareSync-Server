import { randomUUID } from 'node:crypto';

/**
 * Application documents use string `_id` values.
 *
 * Better Auth already issues string ids; keeping our own collections on strings
 * means every id is JSON-safe and comparable without ObjectId conversion
 * sprinkled through services and filters.
 */
export function newId(): string {
  return randomUUID();
}