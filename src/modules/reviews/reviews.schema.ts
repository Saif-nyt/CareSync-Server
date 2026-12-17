import { z } from 'zod';

export interface ReviewDocument {
  _id: string;
  appointmentId: string;
  doctorId: string;
  patientId: string;
  patientName: string;
  rating: number;
  comment: string;
  doctorReply?: string | null;
  hidden: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export const createReviewSchema = z.object({
  appointmentId: z.string().trim().min(1).max(80),
  rating: z.coerce.number().int().min(1).max(5),
  comment: z.string().trim().min(10).max(1000),
});

export const replySchema = z.object({
  reply: z.string().trim().min(2).max(600),
});

export type CreateReviewInput = z.infer<typeof createReviewSchema>;