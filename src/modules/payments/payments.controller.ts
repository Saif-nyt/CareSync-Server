import type { Request, Response } from 'express';
import Stripe from 'stripe';

import { env } from '../../config/index.js';
import { authOf, validatedBody, validatedQuery } from '../../middlewares/index.js';
import { logger, sendSuccess } from '../../utils/index.js';
import { getDoctorById } from '../doctors/doctors.service.js';
import { generatePaymentInvoicePdf } from './invoice.js';
import type {
  AdminPaymentListQuery,
  PaymentCheckoutInput,
  PaymentListQuery,
} from './payments.schema.js';
import {
  createCheckoutSession,
  getPaymentById,
  listAllPayments,
  listPatientPayments,
  listPaymentsForAppointment,
  processStripeWebhookEvent,
} from './payments.service.js';

/** `GET /api/payments/config` — public payment-mode flags (never exposes keys). */
export async function getPaymentConfigController(_req: Request, res: Response): Promise<void> {
  sendSuccess(res, {
    statusCode: 200,
    message: 'Payment configuration',
    data: {
      stripeEnabled: env.stripeEnabled,
      liveMode: env.stripeLiveMode,
      demoDoctorsEnabled: env.demoDoctorsVisible,
      /** Consultation fees are stored and charged in this currency at 1:1 (no FX conversion). */
      currency: env.PAYMENT_FEE_CURRENCY,
    },
  });
}

/** `POST /api/payments/checkout` — patient starts (or resumes) Stripe Checkout. */
export async function createCheckoutController(req: Request, res: Response): Promise<void> {
  const auth = authOf(req);
  const body = validatedBody<PaymentCheckoutInput>(res);

  const result = await createCheckoutSession(
    { userId: auth.userId, email: auth.email, name: auth.name },
    body.appointmentId,
  );

  sendSuccess(res, {
    statusCode: result.reused ? 200 : 201,
    message: result.reused ? 'Checkout session reused' : 'Checkout session created',
    data: result,
  });
}

/** `GET /api/payments/me` — patient transaction history. */
export async function listMyPaymentsController(req: Request, res: Response): Promise<void> {
  const auth = authOf(req);
  const query = validatedQuery<PaymentListQuery>(res);
  const result = await listPatientPayments(auth.userId, query);
  sendSuccess(res, { statusCode: 200, message: 'Payment history', data: result });
}

/** `GET /api/payments/appointment/:appointmentId` — appointment + its payment attempts. */
export async function getAppointmentPaymentsController(
  req: Request,
  res: Response,
): Promise<void> {
  const auth = authOf(req);
  const result = await listPaymentsForAppointment(String(req.params.appointmentId), auth);
  sendSuccess(res, { statusCode: 200, message: 'Appointment payments', data: result });
}

/** `GET /api/payments/:id` — one transaction receipt. */
export async function getPaymentController(req: Request, res: Response): Promise<void> {
  const auth = authOf(req);
  const payment = await getPaymentById(String(req.params.id), auth);
  sendSuccess(res, { statusCode: 200, message: 'Payment', data: payment });
}

/** `GET /api/payments/:id/invoice` — downloadable PDF invoice (owner, doctor, admin). */
export async function downloadInvoiceController(req: Request, res: Response): Promise<void> {
  const auth = authOf(req);
  const payment = await getPaymentById(String(req.params.id), auth);
  const doctor = await getDoctorById(payment.doctorId);
  const bytes = await generatePaymentInvoicePdf({ payment, doctor });

  const safeRef = payment.bookingRef.replace(/[^A-Za-z0-9_-]/g, '');
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="CareSync-Invoice-${safeRef}.pdf"`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.status(200).send(Buffer.from(bytes));
}

/** `GET /api/payments/admin` — admin transaction audit. */
export async function listAdminPaymentsController(_req: Request, res: Response): Promise<void> {
  const query = validatedQuery<AdminPaymentListQuery>(res);
  const result = await listAllPayments(query);
  sendSuccess(res, { statusCode: 200, message: 'Transactions', data: result });
}

/**
 * `POST /api/webhooks/stripe`
 *
 * Mounted before `express.json()` and uses `express.raw()` so the signature is
 * verified against the exact bytes Stripe signed. Invalid signatures are
 * rejected with `400` before any payment state is touched; processing errors
 * return `500` so Stripe retries. State only changes inside the verified
 * handler (never from a browser redirect).
 */
export async function stripeWebhookController(req: Request, res: Response): Promise<void> {
  const secret = env.STRIPE_WEBHOOK_SECRET;

  if (!secret) {
    logger.error('Stripe webhook received but STRIPE_WEBHOOK_SECRET is not configured.');
    res.status(503).json({ success: false, message: 'Stripe webhook is not configured.' });
    return;
  }

  const signature = req.headers['stripe-signature'];

  if (typeof signature !== 'string' || signature.length === 0 || !Buffer.isBuffer(req.body)) {
    res.status(400).json({
      success: false,
      message: 'Missing Stripe signature or raw request body.',
    });
    return;
  }

  let event: Stripe.Event;

  try {
    event = Stripe.webhooks.constructEvent(req.body, signature, secret);
  } catch (error) {
    logger.warn(
      'Stripe webhook signature verification failed',
      error instanceof Error ? error.message : 'unknown error',
    );
    res.status(400).json({ success: false, message: 'Invalid Stripe signature.' });
    return;
  }

  try {
    const result = await processStripeWebhookEvent(event);
    sendSuccess(res, { statusCode: 200, message: 'Webhook received', data: result });
  } catch (error) {
    logger.error(
      `Stripe webhook ${event.id} (${event.type}) processing failed`,
      error instanceof Error ? error.message : error,
    );
    res.status(500).json({ success: false, message: 'Webhook processing failed.' });
  }
}
