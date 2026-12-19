import type { Request, Response } from 'express';

import { authOf, validatedBody } from '../../middlewares/index.js';
import { sendSuccess } from '../../utils/index.js';
import type { SendMessageInput } from './assistant.schema.js';
import { assistantService } from './assistant.service.js';

/** `POST /api/assistant/chat` — send a message and receive the assistant reply. */
export async function chatController(req: Request, res: Response): Promise<void> {
  const auth = authOf(req);
  const body = validatedBody<SendMessageInput>(res);
  const result = await assistantService.chat(auth.userId, body);

  sendSuccess(res, {
    statusCode: 200,
    message: result.emergency ? 'Emergency guidance provided' : 'Assistant replied',
    data: result,
  });
}

/** `GET /api/assistant/conversations` — the caller's conversations, newest first. */
export async function listConversationsController(req: Request, res: Response): Promise<void> {
  const auth = authOf(req);
  const items = await assistantService.listConversations(auth.userId);

  sendSuccess(res, { statusCode: 200, message: 'Assistant conversations', data: { items } });
}

/** `GET /api/assistant/conversations/:id` — one owned conversation with messages. */
export async function getConversationController(req: Request, res: Response): Promise<void> {
  const auth = authOf(req);
  const detail = await assistantService.getConversation(auth.userId, String(req.params.id ?? ''));

  sendSuccess(res, { statusCode: 200, message: 'Assistant conversation', data: detail });
}

/** `DELETE /api/assistant/conversations/:id` — delete one owned conversation. */
export async function deleteConversationController(req: Request, res: Response): Promise<void> {
  const auth = authOf(req);
  const id = String(req.params.id ?? '');
  await assistantService.deleteConversation(auth.userId, id);

  sendSuccess(res, { statusCode: 200, message: 'Conversation deleted', data: { id } });
}
