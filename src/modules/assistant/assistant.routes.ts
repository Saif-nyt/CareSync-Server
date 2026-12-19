import { Router } from 'express';

import { env } from '../../config/index.js';
import {
  mongoRateLimit,
  requireAuth,
  requireRole,
  validate,
} from '../../middlewares/index.js';
import { asyncHandler } from '../../utils/index.js';
import {
  chatController,
  deleteConversationController,
  getConversationController,
  listConversationsController,
} from './assistant.controller.js';
import { sendMessageSchema } from './assistant.schema.js';

export const assistantRoutes: Router = Router();

// Every assistant endpoint requires a valid Better Auth session cookie or Bearer JWT,
// and the assistant is a patient-only capability (operators/admin receive 403).
assistantRoutes.use(requireAuth);
assistantRoutes.use(requireRole('USER'));

// Per-authenticated-user bucket for the provider-backed chat endpoint, stored
// atomically in MongoDB so serverless instances share one quota.
const assistantChatRateLimit = mongoRateLimit({
  keyPrefix: 'assistant',
  windowMs: env.aiRateLimitWindowMs,
  max: env.aiRateLimitMax,
  key: (req) => req.auth?.userId ?? req.ip ?? 'unknown',
});

assistantRoutes.post(
  '/chat',
  assistantChatRateLimit,
  validate({ body: sendMessageSchema }),
  asyncHandler(chatController),
);

assistantRoutes.get('/conversations', asyncHandler(listConversationsController));
assistantRoutes.get('/conversations/:id', asyncHandler(getConversationController));
assistantRoutes.delete('/conversations/:id', asyncHandler(deleteConversationController));
