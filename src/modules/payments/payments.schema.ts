import { z } from 'zod';

import type { ConsultationMode } from '../doctors/doctors.schema.js';

/** Transaction-level payment states. */
export const PAYMENT_STATUSES = [
  'PENDING',
  'PAID',
  'FAILED',
  'CANCELLED',
  'EXPIRED',
  'REFUNDED',
] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export interface PaymentDocument {
  _id: string;
  appointmentId: string;
  bookingRef: string;

  /** Snapshot of the patient / appointment at payment time (for receipts). */
  patientId: string;
  patientName: string;
  patientEmail?: string | null;
  doctorId: string;
  doctorName: string;
  doctorDepartmentSlug?: string | null;
  appointmentScheduledAt: Date;
  appointmentEndAt: Date;
  appointmentMode: ConsultationMode;

  /** Consultation fee in the platform fee currency (BDT). */
  amount: number;
  currency: string;
  /** Amount sent to Stripe in the smallest unit of `chargeCurrency` (fee currency, no conversion). */
  chargeAmountMinor: number;
  /** Stripe presentment currency. Equals the fee currency for every payment created under the BDT pricing rules. */
  chargeCurrency: string;
  /**
   * No-conversion marker: always `1` on new payments (1 fee unit = 1 charge
   * unit). Historical records keep whatever value was stored when the legacy
   * FX-conversion model was active; they are never rewritten.
   */
  fxRate: number;

  provider: 'stripe';
  status: PaymentStatus;

  stripeSessionId?: string;
  stripePaymentIntentId?: string;
  checkoutUrl?: string;
  sessionExpiresAt?: Date;
  /** Stripe event ids that updated this payment (audit trail). */
  eventIds?: string[];
  /** Last server-side Stripe session reconciliation attempt (throttle/audit). */
  lastStripeSyncAt?: Date | null;

  paidAt?: Date | null;
  failedAt?: Date | null;
  cancelledAt?: Date | null;
  expiredAt?: Date | null;
  refundedAt?: Date | null;
  refundedAmountMinor?: number | null;
  stripeRefundId?: string | null;
  failureReason?: string | null;
  /** Set when a payment completed but could not be refunded automatically. */
  refundRequired?: boolean;

  createdAt: Date;
  updatedAt: Date;
}

/** Payment shape returned to clients — internal checkout URL and raw events removed. */
export type PaymentView = Omit<PaymentDocument, 'checkoutUrl' | 'eventIds' | 'lastStripeSyncAt'>;

/** Webhook idempotency ledger: `_id` is the Stripe event id. */
export interface PaymentWebhookEventDocument {
  _id: string;
  eventId: string;
  type: string;
  status: 'processing' | 'processed' | 'failed';
  attempts: number;
  error?: string | null;
  receivedAt: Date;
  processedAt?: Date | null;
}

/** `POST /api/payments/checkout` — only the appointment id is accepted. */
export const paymentCheckoutSchema = z
  .object({
    appointmentId: z.string().trim().min(1).max(80),
  })
  .strict();

export type PaymentCheckoutInput = z.infer<typeof paymentCheckoutSchema>;

export const paymentListQuerySchema = z.object({
  status: z.enum(PAYMENT_STATUSES).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export type PaymentListQuery = z.infer<typeof paymentListQuerySchema>;

export const adminPaymentListQuerySchema = paymentListQuerySchema.extend({
  appointmentId: z.string().trim().max(80).optional(),
  patientId: z.string().trim().max(80).optional(),
  q: z.string().trim().max(120).optional(),
});

export type AdminPaymentListQuery = z.infer<typeof adminPaymentListQuerySchema>;

export interface CheckoutSessionResult {
  paymentId: string;
  sessionId: string;
  url: string;
  status: PaymentStatus;
  reused: boolean;
  amount: number;
  currency: string;
  chargeAmountMinor: number;
  chargeCurrency: string;
  sessionExpiresAt: Date | null;
}

export interface AppointmentPaymentsResult {
  chargePreview: {
    amountMinor: number;
    currency: string;
    fxRate: number;
    feeAmount: number;
    feeCurrency: string;
  } | null;
  appointment: {
    _id: string;
    patientId: string;
    doctorId: string;
    doctorName: string;
    doctorDepartmentSlug: string;
    bookingRef: string;
    scheduledAt: Date;
    endAt: Date;
    mode: ConsultationMode;
    fee: number;
    status: string;
    paymentStatus: string;
    amountPaid: number | null;
    paymentId: string | null;
    paymentReference: string | null;
    paidAt: Date | null;
    cancellationReason?: string | null;
    cancelledBy?: string | null;
  };
  items: PaymentView[];
  latest: PaymentView | null;
}
