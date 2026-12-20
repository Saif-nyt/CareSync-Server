import { Router } from 'express';
import type { Request, Response } from 'express';

import {
  authOf,
  requireAuth,
  requireRole,
  requireVerifiedOperator,
  validate,
  validatedBody,
} from '../../middlewares/index.js';
import { asyncHandler, sendSuccess } from '../../utils/index.js';
import { createReviewSchema, replySchema, type CreateReviewInput } from './reviews.schema.js';
import {
  createReview,
  listDoctorReviews,
  listMyReviews,
  replyToReview,
} from './reviews.service.js';

async function create(_req: Request, res: Response): Promise<void> {
  const auth = authOf(_req);
  const body = validatedBody<CreateReviewInput>(res);
  const review = await createReview(auth.userId, auth.name, body);
  sendSuccess(res, { statusCode: 201, message: 'Thank you for your feedback', data: review });
}

async function listMine(req: Request, res: Response): Promise<void> {
  const auth = authOf(req);
  const items = await listMyReviews(auth.userId);
  sendSuccess(res, { statusCode: 200, message: 'Your reviews', data: { items } });
}

async function listForDoctor(req: Request, res: Response): Promise<void> {
  const items = await listDoctorReviews(String(req.params.doctorId));
  sendSuccess(res, { statusCode: 200, message: 'Reviews', data: { items } });
}

async function reply(req: Request, res: Response): Promise<void> {
  const auth = authOf(req);
  const body = validatedBody<{ reply: string }>(res);
  const review = await replyToReview(auth.userId, String(req.params.id), body.reply);
  sendSuccess(res, { statusCode: 200, message: 'Reply saved', data: review });
}

export const reviewRoutes: Router = Router();

reviewRoutes.get('/doctor/:doctorId', asyncHandler(listForDoctor));
reviewRoutes.get('/me', requireAuth, asyncHandler(listMine));
reviewRoutes.post(
  '/',
  requireAuth,
  requireRole('USER'),
  validate({ body: createReviewSchema }),
  asyncHandler(create),
);
reviewRoutes.post(
  '/:id/reply',
  requireAuth,
  requireRole('OPERATOR'),
  requireVerifiedOperator,
  validate({ body: replySchema }),
  asyncHandler(reply),
);