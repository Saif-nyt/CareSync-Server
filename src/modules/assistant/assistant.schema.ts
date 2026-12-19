import { z } from 'zod';

import { ASSISTANT_LIMITS } from './assistant.types.js';

/**
 * Incoming chat payload.
 *
 * `.strict()` is deliberate: only `message` and `conversationId` are accepted.
 * Any attempt to supply a system instruction, model, safety setting or
 * generation config from the browser is rejected with `400`.
 */
export const sendMessageSchema = z
  .object({
    conversationId: z.string().trim().min(1).max(80).optional(),
    message: z
      .string()
      .trim()
      .min(1, 'Enter a message.')
      .max(
        ASSISTANT_LIMITS.maxMessageLength,
        `Message must be ${ASSISTANT_LIMITS.maxMessageLength} characters or fewer.`,
      ),
  })
  .strict();

export type SendMessageInput = z.infer<typeof sendMessageSchema>;
