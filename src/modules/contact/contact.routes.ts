import { Router } from 'express';
import type { Request, Response } from 'express';
import { z } from 'zod';

import { COLLECTIONS, db } from '../../db/collections.js';
import { rateLimit, requireAdmin, requireAuth, validate } from '../../middlewares/index.js';
import { ApiError, asyncHandler, newId, sendSuccess } from '../../utils/index.js';

export interface ContactMessageDocument {
  _id: string;
  name: string;
  email: string;
  subject: string;
  message: string;
  status: 'OPEN' | 'RESOLVED';
  createdAt: Date;
}

export const contactSchema = z.object({
  name: z.string().trim().min(2).max(120),
  email: z.email('Enter a valid email address'),
  subject: z.string().trim().min(3).max(160),
  message: z.string().trim().min(20).max(2000),
});

type ContactInput = z.infer<typeof contactSchema>;

/** `POST /api/contact` — public support ticket submission. */
async function submit(_req: Request, res: Response): Promise<void> {
  const body = (_req as Request & { body: ContactInput }).body;

  const document: ContactMessageDocument = {
    _id: newId(),
    name: body.name,
    email: body.email.toLowerCase(),
    subject: body.subject,
    message: body.message,
    status: 'OPEN',
    createdAt: new Date(),
  };

  await db().collection<ContactMessageDocument>(COLLECTIONS.contactMessages).insertOne(document);

  sendSuccess(res, {
    statusCode: 201,
    message: 'Message received. Our support team replies within one working day.',
    data: { id: document._id, ticket: document._id.slice(0, 8).toUpperCase() },
  });
}

/** `GET /api/contact` — admin list of support tickets. */
async function list(_req: Request, res: Response): Promise<void> {
  const items = await db()
    .collection<ContactMessageDocument>(COLLECTIONS.contactMessages)
    .find()
    .sort({ createdAt: -1 })
    .limit(100)
    .toArray();

  sendSuccess(res, { statusCode: 200, message: 'Support tickets', data: { items } });
}

/** `PATCH /api/contact/:id` — mark a ticket resolved. */
async function resolve(req: Request, res: Response): Promise<void> {
  const updated = await db()
    .collection<ContactMessageDocument>(COLLECTIONS.contactMessages)
    .findOneAndUpdate(
      { _id: String(req.params.id) },
      { $set: { status: 'RESOLVED' } },
      { returnDocument: 'after' },
    );

  if (!updated) throw ApiError.notFound('Ticket not found.');
  sendSuccess(res, { statusCode: 200, message: 'Ticket resolved', data: updated });
}

export const contactRoutes: Router = Router();

// Public write endpoint: cap submissions per IP to deter inbox flooding.
contactRoutes.post(
  '/',
  rateLimit({ keyPrefix: 'contact', max: 10 }),
  validate({ body: contactSchema }),
  asyncHandler(submit),
);
contactRoutes.get('/', requireAuth, requireAdmin, asyncHandler(list));
contactRoutes.patch('/:id', requireAuth, requireAdmin, asyncHandler(resolve));