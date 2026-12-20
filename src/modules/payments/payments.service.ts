/**
 * Stripe payment lifecycle.
 *
 * Design rules enforced here:
 *  - The payable amount is always derived from the server-side appointment
 *    record (`appointment.fee`); the client only sends an appointment id.
 *  - A patient can only pay for their own appointment.
 *  - One open (PENDING) Checkout Session per appointment is enforced by a
 *    unique partial index, so duplicate attempts reuse the open session.
 *  - Payment state changes are driven by signature-verified Stripe webhooks.
 *    As a server-side safety net, the API may query Stripe directly with the
 *    secret key to reconcile a pending Checkout Session (never from redirect
 *    URL/client data). Redirect pages alone never mark anything paid.
 *  - Webhook processing is idempotent via the Stripe event id ledger and
 *    conditional atomic state transitions.
 */

import type { Filter } from 'mongodb';
import Stripe from 'stripe';

import { env } from '../../config/index.js';
import { COLLECTIONS, db } from '../../db/collections.js';
import type { Role } from '../../types/auth.js';
import { ApiError, logger, newId, paginate, skipOf, type Paginated } from '../../utils/index.js';
import type { AppointmentDocument } from '../appointments/appointments.schema.js';
import { getDoctorById, getDoctorByUserId, isDemoDoctorProfile } from '../doctors/doctors.service.js';
import {
  PAYMENT_STATUSES,
  type AdminPaymentListQuery,
  type AppointmentPaymentsResult,
  type CheckoutSessionResult,
  type PaymentDocument,
  type PaymentListQuery,
  type PaymentStatus,
  type PaymentView,
  type PaymentWebhookEventDocument,
} from './payments.schema.js';
import { getStripeClient } from './stripe.client.js';

const paymentsCollection = () => db().collection<PaymentDocument>(COLLECTIONS.payments);
const webhookEventsCollection = () =>
  db().collection<PaymentWebhookEventDocument>(COLLECTIONS.paymentWebhookEvents);
const appointmentsCollection = () =>
  db().collection<AppointmentDocument>(COLLECTIONS.appointments);

/** How long a pending payment may sit without a Stripe session id before it is treated as stuck. */
const STALE_CREATION_MS = 90_000;
const DEFAULT_SESSION_TTL_MS = 24 * 60 * 60 * 1000;

export const HANDLED_STRIPE_EVENTS: ReadonlySet<string> = new Set([
  'checkout.session.completed',
  'checkout.session.async_payment_succeeded',
  'checkout.session.async_payment_failed',
  'checkout.session.expired',
  'payment_intent.payment_failed',
  'charge.refunded',
]);

export interface Actor {
  userId: string;
  role: Role;
}

export interface CheckoutActor {
  userId: string;
  email: string;
  name: string;
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: number }).code === 11000
  );
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Strips internal fields (checkout URL, raw event ids) from a payment document. */
export function toPaymentView(doc: PaymentDocument): PaymentView {
  const {
    checkoutUrl: _checkoutUrl,
    eventIds: _eventIds,
    lastStripeSyncAt: _lastStripeSyncAt,
    ...view
  } = doc;
  return view;
}

/* -------------------------------------------------------------------------- */
/* Legacy appointment backfill                                                */
/* -------------------------------------------------------------------------- */

/**
 * Appointments created before payments existed carry `paymentStatus:
 * 'NOT_APPLICABLE'` and no booking reference. Normalise them once at startup
 * so the whole app can treat every appointment uniformly.
 */
export async function migrateLegacyAppointmentPayments(): Promise<void> {
  const appointments = appointmentsCollection();

  const legacyStatus = await appointments.updateMany(
    {
      $or: [
        { paymentStatus: 'NOT_APPLICABLE' as unknown as AppointmentDocument['paymentStatus'] },
        { paymentStatus: { $exists: false } },
      ],
    } as Filter<AppointmentDocument>,
    { $set: { paymentStatus: 'UNPAID', amountPaid: null } },
  );

  const missingReference = await appointments.updateMany(
    { $or: [{ bookingRef: { $exists: false } }, { bookingRef: null }] } as Filter<AppointmentDocument>,
    [
      {
        $set: {
          bookingRef: {
            $concat: ['CS-', { $toUpper: { $substrCP: ['$_id', 0, 8] } }],
          },
        },
      },
    ],
  );

  const changed = legacyStatus.modifiedCount + missingReference.modifiedCount;
  if (changed > 0) {
    logger.info(`Normalised payment fields on ${changed} legacy appointment record(s).`);
  }
}

/* -------------------------------------------------------------------------- */
/* Payability & pricing                                                       */
/* -------------------------------------------------------------------------- */

function assertAppointmentPayable(appointment: AppointmentDocument): void {
  if (appointment.paymentStatus === 'PAID') {
    throw ApiError.conflict('This appointment has already been paid.');
  }
  if (appointment.status === 'CANCELLED') {
    throw ApiError.conflict('This appointment was cancelled and cannot be paid.');
  }
  if (
    appointment.status === 'COMPLETED' ||
    appointment.status === 'NO_SHOW' ||
    appointment.status === 'IN_PROGRESS'
  ) {
    throw ApiError.conflict('This appointment is no longer eligible for online payment.');
  }
  if (appointment.scheduledAt.getTime() <= Date.now()) {
    throw ApiError.conflict('This appointment is no longer eligible for online payment.');
  }
  if (!Number.isFinite(appointment.fee) || appointment.fee <= 0) {
    throw ApiError.unprocessable('No online payment is required for this appointment.');
  }
}

interface ChargeAmounts {
  amount: number;
  currency: string;
  chargeAmountMinor: number;
  chargeCurrency: string;
  fxRate: number;
}

/**
 * Stripe zero-decimal presentment currencies: the amount is not multiplied by
 * 100 for these (for example 500 JPY is sent as `500`). BDT is two-decimal.
 */
const ZERO_DECIMAL_CURRENCIES: ReadonlySet<string> = new Set([
  'bif',
  'clp',
  'djf',
  'gnf',
  'jpy',
  'kmf',
  'krw',
  'mga',
  'pyg',
  'rwf',
  'ugx',
  'vnd',
  'vuv',
  'xaf',
  'xof',
  'xpf',
]);

function minorUnitFactor(currency: string): number {
  return ZERO_DECIMAL_CURRENCIES.has(currency.toLowerCase()) ? 1 : 100;
}

/**
 * Converts the server-side appointment fee into the Stripe charge amount.
 *
 * Consultation fees are stored in the platform fee currency (BDT) and charged
 * in that same currency at 1:1. The fee is never reinterpreted as another
 * currency and never multiplied or divided by an exchange rate: 1,200 BDT is
 * sent to Stripe as `unit_amount: 120000` with `currency: 'bdt'`.
 *
 * The appointment fee is authoritative; nothing here reads a client amount.
 */
function calculateChargeAmounts(fee: number): ChargeAmounts {
  const currency = env.PAYMENT_FEE_CURRENCY;
  const chargeCurrency = currency.toLowerCase();
  const chargeAmountMinor = Math.round(fee * minorUnitFactor(chargeCurrency));

  if (
    !Number.isFinite(fee) ||
    fee <= 0 ||
    !Number.isSafeInteger(chargeAmountMinor) ||
    chargeAmountMinor < 1
  ) {
    throw ApiError.unprocessable('The appointment fee is not a valid chargeable amount.');
  }

  return {
    amount: fee,
    currency,
    chargeAmountMinor,
    chargeCurrency,
    // No conversion is applied. Kept at 1 for the stored document / API shape.
    fxRate: 1,
  };
}

/**
 * True when a stored payment's pricing snapshot matches the amounts the
 * current rules derive from the appointment fee. Payments created before the
 * currency fix (a BDT fee stored as USD cents) fail this check, so they are
 * never reused and can never be marked paid.
 */
function paymentPricingMatches(payment: PaymentDocument, expected: ChargeAmounts): boolean {
  return (
    payment.amount === expected.amount &&
    payment.currency.toUpperCase() === expected.currency &&
    payment.chargeAmountMinor === expected.chargeAmountMinor &&
    payment.chargeCurrency.toLowerCase() === expected.chargeCurrency
  );
}

function bookingRefOf(appointment: AppointmentDocument): string {
  return appointment.bookingRef || appointment._id;
}

function isStalePending(payment: PaymentDocument, now: Date): boolean {
  if (payment.sessionExpiresAt && payment.sessionExpiresAt.getTime() <= now.getTime()) return true;
  if (!payment.stripeSessionId && now.getTime() - payment.createdAt.getTime() > STALE_CREATION_MS) {
    return true;
  }
  return false;
}

/* -------------------------------------------------------------------------- */
/* Checkout session creation                                                  */
/* -------------------------------------------------------------------------- */

async function buildReusableResult(
  payment: PaymentDocument,
  appointment: AppointmentDocument,
  reused: boolean,
): Promise<CheckoutSessionResult> {
  if (!payment.stripeSessionId || !payment.checkoutUrl) {
    throw ApiError.conflict(
      'A payment for this appointment is already being started. Please try again in a moment.',
    );
  }

  await appointmentsCollection().updateOne(
    { _id: appointment._id, paymentStatus: { $ne: 'PAID' } },
    {
      $set: {
        paymentStatus: 'PENDING',
        paymentId: payment._id,
        paymentReference: payment.bookingRef,
        updatedAt: new Date(),
      },
    },
  );

  return {
    paymentId: payment._id,
    sessionId: payment.stripeSessionId,
    url: payment.checkoutUrl,
    status: payment.status,
    reused,
    amount: payment.amount,
    currency: payment.currency,
    chargeAmountMinor: payment.chargeAmountMinor,
    chargeCurrency: payment.chargeCurrency,
    sessionExpiresAt: payment.sessionExpiresAt ?? null,
  };
}

async function waitForCheckoutUrl(
  paymentId: string,
  attempts = 10,
  delayMs = 150,
): Promise<PaymentDocument | null> {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    await delay(delayMs);
    const current = await paymentsCollection().findOne({ _id: paymentId });
    if (!current || current.status !== 'PENDING') return null;
    if (current.checkoutUrl && current.stripeSessionId) return current;
  }
  return null;
}

async function expireStalePayment(payment: PaymentDocument, reason: string): Promise<void> {
  const now = new Date();
  const updated = await paymentsCollection().findOneAndUpdate(
    { _id: payment._id, status: 'PENDING' },
    { $set: { status: 'EXPIRED', expiredAt: now, failureReason: reason, updatedAt: now } },
    { returnDocument: 'after' },
  );

  if (!updated) return;

  await appointmentsCollection().updateOne(
    { _id: payment.appointmentId, paymentId: payment._id, paymentStatus: 'PENDING' },
    { $set: { paymentStatus: 'UNPAID', updatedAt: now } },
  );
}

/**
 * Retires a PENDING payment whose stored charge does not match the current
 * pricing rules (for example a payment created before the currency fix, when
 * a 1,200 BDT fee was charged as 1,200 USD). The customer must never be sent
 * to that Checkout Session again, so it is expired at Stripe (best effort)
 * and marked EXPIRED; the caller then creates a fresh session priced in BDT.
 */
async function retireMispricedPendingPayment(
  stripe: Stripe,
  payment: PaymentDocument,
  expected: ChargeAmounts,
): Promise<void> {
  if (payment.stripeSessionId) {
    try {
      await stripe.checkout.sessions.expire(payment.stripeSessionId);
    } catch (error) {
      logger.warn(
        `Could not expire mispriced Stripe Checkout Session ${payment.stripeSessionId} for payment ${payment._id}`,
        error instanceof Error ? error.message : error,
      );
    }
  }

  const reason =
    `Checkout session expired because its ${payment.chargeCurrency.toUpperCase()} ` +
    `${payment.chargeAmountMinor} charge did not match the ${expected.currency} ${expected.amount} consultation fee.`;

  await expireStalePayment(payment, reason);
  logger.warn(
    `Retired mispriced pending payment ${payment._id} for appointment ${payment.appointmentId}: ${reason}`,
  );
}

/**
 * `POST /api/payments/checkout`
 *
 * Creates (or reuses) a Stripe Checkout Session for the authenticated
 * patient's appointment and returns its hosted URL.
 */
export async function createCheckoutSession(
  actor: CheckoutActor,
  appointmentId: string,
): Promise<CheckoutSessionResult> {
  const appointment = await appointmentsCollection().findOne({ _id: appointmentId });

  // Row-level authorization: never reveal another patient's appointment.
  if (!appointment || appointment.patientId !== actor.userId) {
    throw ApiError.notFound('Appointment not found.');
  }

  const doctor = await getDoctorById(appointment.doctorId);
  if (doctor && isDemoDoctorProfile(doctor) && env.stripeLiveMode) {
    throw ApiError.forbidden(
      'Demo practitioner payments are disabled while live payments are configured.',
    );
  }

  // Fail fast with an actionable 503 before writing anything when Stripe is not configured.
  const stripe = getStripeClient();

  assertAppointmentPayable(appointment);

  // Authoritative pricing: derived only from the appointment's BDT fee.
  const amounts = calculateChargeAmounts(appointment.fee);

  const now = new Date();
  const existing = await paymentsCollection().findOne({
    appointmentId: appointment._id,
    status: 'PENDING',
  });

  if (existing) {
    if (!paymentPricingMatches(existing, amounts)) {
      // Never reuse (or let the patient pay) a session priced under the old
      // FX-conversion rules or any amount that no longer matches the fee.
      await retireMispricedPendingPayment(stripe, existing, amounts);
    } else if (!isStalePending(existing, now)) {
      if (existing.checkoutUrl && existing.stripeSessionId) {
        return buildReusableResult(existing, appointment, true);
      }

      const ready = await waitForCheckoutUrl(existing._id);
      if (ready && ready.checkoutUrl && ready.stripeSessionId) {
        return buildReusableResult(ready, appointment, true);
      }

      throw ApiError.conflict(
        'A payment for this appointment is already being started. Please try again in a moment.',
      );
    } else {
      await expireStalePayment(existing, 'Checkout session expired before payment was completed.');
    }
  }

  const bookingRef = bookingRefOf(appointment);

  const payment: PaymentDocument = {
    _id: newId(),
    appointmentId: appointment._id,
    bookingRef,
    patientId: appointment.patientId,
    patientName: appointment.patientName,
    patientEmail: actor.email || null,
    doctorId: appointment.doctorId,
    doctorName: appointment.doctorName,
    doctorDepartmentSlug: appointment.doctorDepartmentSlug,
    appointmentScheduledAt: appointment.scheduledAt,
    appointmentEndAt: appointment.endAt,
    appointmentMode: appointment.mode,
    amount: amounts.amount,
    currency: amounts.currency,
    chargeAmountMinor: amounts.chargeAmountMinor,
    chargeCurrency: amounts.chargeCurrency,
    fxRate: amounts.fxRate,
    provider: 'stripe',
    status: 'PENDING',
    paidAt: null,
    failedAt: null,
    cancelledAt: null,
    expiredAt: null,
    refundedAt: null,
    refundedAmountMinor: null,
    stripeRefundId: null,
    failureReason: null,
    refundRequired: false,
    createdAt: now,
    updatedAt: now,
  };

  try {
    // The unique partial index on { appointmentId } where status=PENDING is
    // the concurrency guard: exactly one request can claim the appointment.
    await paymentsCollection().insertOne(payment);
  } catch (error) {
    if (!isDuplicateKeyError(error)) throw error;

    const pending = await paymentsCollection().findOne({
      appointmentId: appointment._id,
      status: 'PENDING',
    });

    if (pending?.checkoutUrl && pending.stripeSessionId) {
      return buildReusableResult(pending, appointment, true);
    }

    if (pending) {
      const ready = await waitForCheckoutUrl(pending._id);
      if (ready && ready.checkoutUrl && ready.stripeSessionId) {
        return buildReusableResult(ready, appointment, true);
      }
    }

    throw ApiError.conflict(
      'A payment for this appointment is already being started. Please try again in a moment.',
    );
  }

  const metadata = {
    paymentId: payment._id,
    appointmentId: appointment._id,
    patientId: appointment.patientId,
    bookingRef,
  };

  const frontendOrigin = env.frontendOrigins[0] ?? 'http://localhost:3000';
  const scheduledLabel = appointment.scheduledAt.toISOString();
  const modeLabel =
    appointment.mode === 'ONLINE' ? 'Online video consultation' : 'In-person visit';

  try {
    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      // Charge exactly the consultation fee in its own currency (BDT). With
      // Adaptive Pricing enabled Stripe may present/convert the charge in a
      // different currency chosen for the buyer; the fee must stay BDT 1,200,
      // so the hosted page always shows the BDT amount set here.
      adaptive_pricing: { enabled: false },
      customer_email: actor.email || undefined,
      client_reference_id: appointment._id,
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: payment.chargeCurrency,
            unit_amount: payment.chargeAmountMinor,
            product_data: {
              name: `Consultation — ${appointment.doctorName}`,
              description: `${modeLabel} · ${scheduledLabel} · ${bookingRef}`,
            },
          },
        },
      ],
      success_url: `${frontendOrigin}/payment/success?session_id={CHECKOUT_SESSION_ID}&appointmentId=${encodeURIComponent(appointment._id)}`,
      cancel_url: `${frontendOrigin}/payment/cancel?appointmentId=${encodeURIComponent(appointment._id)}`,
      metadata,
      payment_intent_data: { metadata },
    });

    if (!session.url || !session.id) {
      throw new Error('Stripe did not return a Checkout Session URL.');
    }

    const sessionExpiresAt = session.expires_at
      ? new Date(session.expires_at * 1000)
      : new Date(Date.now() + DEFAULT_SESSION_TTL_MS);

    await paymentsCollection().updateOne(
      { _id: payment._id },
      {
        $set: {
          stripeSessionId: session.id,
          checkoutUrl: session.url,
          sessionExpiresAt,
          updatedAt: new Date(),
        },
      },
    );

    await appointmentsCollection().updateOne(
      { _id: appointment._id, paymentStatus: { $ne: 'PAID' } },
      {
        $set: {
          paymentStatus: 'PENDING',
          paymentId: payment._id,
          paymentReference: bookingRef,
          updatedAt: new Date(),
        },
      },
    );

    return {
      paymentId: payment._id,
      sessionId: session.id,
      url: session.url,
      status: 'PENDING',
      reused: false,
      amount: payment.amount,
      currency: payment.currency,
      chargeAmountMinor: payment.chargeAmountMinor,
      chargeCurrency: payment.chargeCurrency,
      sessionExpiresAt,
    };
  } catch (error) {
    const reason =
      error instanceof Stripe.errors.StripeError
        ? error.message
        : error instanceof Error
          ? error.message
          : 'Unknown error';

    logger.error('Stripe Checkout Session creation failed', reason);

    const failedAt = new Date();
    await paymentsCollection().updateOne(
      { _id: payment._id, status: 'PENDING' },
      {
        $set: {
          status: 'FAILED',
          failedAt,
          failureReason: `Checkout could not be started: ${reason}`.slice(0, 300),
          updatedAt: failedAt,
        },
      },
    );

    await appointmentsCollection().updateOne(
      { _id: appointment._id, paymentId: payment._id, paymentStatus: 'PENDING' },
      { $set: { paymentStatus: 'UNPAID', updatedAt: failedAt } },
    );

    if (error instanceof ApiError) throw error;
    throw new ApiError('We could not start the secure payment. Please try again.', {
      statusCode: 502,
    });
  }
}

/* -------------------------------------------------------------------------- */
/* Appointment cancellation sync                                              */
/* -------------------------------------------------------------------------- */

/**
 * Called when an appointment is cancelled. Any open checkout attempt is
 * cancelled and its Stripe session expired so the appointment cannot be paid
 * afterwards. Payments that already succeeded are left for Stripe refund
 * handling (`charge.refunded`), and a payment that still completes after
 * cancellation is auto-refunded by the webhook handler.
 */
export async function syncPaymentsOnAppointmentCancelled(
  appointment: AppointmentDocument,
): Promise<void> {
  const pending = await paymentsCollection()
    .find({ appointmentId: appointment._id, status: 'PENDING' })
    .toArray();

  if (pending.length === 0) return;

  const stripe = env.stripeEnabled ? getStripeClient() : null;

  for (const payment of pending) {
    if (stripe && payment.stripeSessionId) {
      try {
        await stripe.checkout.sessions.expire(payment.stripeSessionId);
      } catch (error) {
        logger.warn(
          `Could not expire Stripe Checkout Session ${payment.stripeSessionId} for cancelled appointment ${appointment._id}`,
          error instanceof Error ? error.message : error,
        );
      }
    }

    const now = new Date();
    await paymentsCollection().findOneAndUpdate(
      { _id: payment._id, status: 'PENDING' },
      {
        $set: {
          status: 'CANCELLED',
          cancelledAt: now,
          failureReason: 'Appointment was cancelled before payment completed.',
          updatedAt: now,
        },
      },
    );
  }

  await appointmentsCollection().updateOne(
    {
      _id: appointment._id,
      paymentStatus: 'PENDING',
      paymentId: { $in: pending.map((payment) => payment._id) },
    },
    { $set: { paymentStatus: 'UNPAID', updatedAt: new Date() } },
  );
}

/* -------------------------------------------------------------------------- */
/* Webhook processing                                                         */
/* -------------------------------------------------------------------------- */

export interface WebhookResult {
  status: 'processed' | 'duplicate' | 'ignored';
  message: string;
  eventId: string;
}

async function findPaymentForSession(
  session: Stripe.Checkout.Session,
): Promise<PaymentDocument | null> {
  if (session.id) {
    const bySession = await paymentsCollection().findOne({ stripeSessionId: session.id });
    if (bySession) return bySession;
  }

  const metadataPaymentId = session.metadata?.paymentId;
  if (metadataPaymentId) {
    const byMetadata = await paymentsCollection().findOne({ _id: metadataPaymentId });
    if (byMetadata) return byMetadata;
  }

  return null;
}

function paymentIntentIdOf(value: string | Stripe.PaymentIntent | null | undefined): string | undefined {
  if (!value) return undefined;
  return typeof value === 'string' ? value : value.id;
}

async function attemptRefund(
  paymentIntentId: string | undefined,
  payment: PaymentDocument,
): Promise<{ refundId: string } | { error: string }> {
  if (!paymentIntentId) {
    return { error: 'No Stripe PaymentIntent id was available to refund.' };
  }

  try {
    const stripe = getStripeClient();
    const refund = await stripe.refunds.create({
      payment_intent: paymentIntentId,
      metadata: {
        paymentId: payment._id,
        appointmentId: payment.appointmentId,
        bookingRef: payment.bookingRef,
      },
    });
    return { refundId: refund.id ?? 'refunded' };
  } catch (error) {
    const message =
      error instanceof Stripe.errors.StripeError
        ? error.message
        : error instanceof Error
          ? error.message
          : 'Refund failed.';
    logger.error(`Automatic refund failed for payment ${payment._id}`, message);
    return { error: message };
  }
}

/**
 * A verified payment completed after the appointment was cancelled (or after a
 * different payment had already paid it). Refund it automatically; if Stripe
 * rejects the refund, record the payment as PAID with `refundRequired: true`
 * so an administrator can reconcile it from the transaction audit screen.
 */
async function settleLatePaymentWithRefund(
  eventId: string,
  payment: PaymentDocument,
  paymentIntentId: string | undefined,
  reason: string,
  options: { overwriteAppointment: boolean },
): Promise<void> {
  const now = new Date();
  const refund = await attemptRefund(paymentIntentId, payment);

  if ('refundId' in refund) {
    await paymentsCollection().updateOne(
      { _id: payment._id },
      {
        $set: {
          status: 'REFUNDED',
          stripePaymentIntentId: paymentIntentId,
          paidAt: now,
          refundedAt: new Date(),
          refundedAmountMinor: payment.chargeAmountMinor,
          stripeRefundId: refund.refundId,
          failureReason: reason,
          refundRequired: false,
          updatedAt: new Date(),
        },
        $addToSet: { eventIds: eventId },
      },
    );

    if (options.overwriteAppointment) {
      await appointmentsCollection().updateOne(
        { _id: payment.appointmentId, paymentId: payment._id },
        { $set: { paymentStatus: 'REFUNDED', amountPaid: null, updatedAt: new Date() } },
      );
    }
    return;
  }

  await paymentsCollection().updateOne(
    { _id: payment._id },
    {
      $set: {
        status: 'PAID',
        stripePaymentIntentId: paymentIntentId,
        paidAt: now,
        refundRequired: true,
        failureReason: `${reason} Automatic refund failed: ${refund.error}`.slice(0, 400),
        updatedAt: new Date(),
      },
      $addToSet: { eventIds: eventId },
    },
  );

  if (options.overwriteAppointment) {
    await appointmentsCollection().updateOne(
      { _id: payment.appointmentId, paymentId: payment._id },
      {
        $set: {
          paymentStatus: 'PAID',
          amountPaid: payment.amount,
          paymentReference: payment.bookingRef,
          paidAt: now,
          updatedAt: new Date(),
        },
      },
    );
  }
}

async function handleCheckoutSessionCompleted(
  eventId: string,
  session: Stripe.Checkout.Session,
): Promise<void> {
  const payment = await findPaymentForSession(session);
  const sessionId = session.id ?? 'unknown';

  if (!payment) {
    logger.warn(`Stripe Checkout Session ${sessionId} does not match any CareSync payment.`);
    return;
  }

  if (payment.status === 'PAID' || payment.status === 'REFUNDED') {
    // Duplicate / already-settled delivery — nothing to do.
    return;
  }

  // Delayed payment methods (for example bank debits) complete the session
  // with payment_status "unpaid"; fulfilment waits for async_payment_succeeded.
  if (session.payment_status !== 'paid') {
    return;
  }

  const paymentIntentId =
    paymentIntentIdOf(session.payment_intent) ?? payment.stripePaymentIntentId;
  const now = new Date();
  const appointment = await appointmentsCollection().findOne({ _id: payment.appointmentId });

  if (!appointment) {
    logger.error(
      `Payment ${payment._id} completed for missing appointment ${payment.appointmentId}; flagging for review.`,
    );
    await paymentsCollection().updateOne(
      { _id: payment._id },
      {
        $set: {
          status: 'PAID',
          stripePaymentIntentId: paymentIntentId,
          paidAt: now,
          refundRequired: true,
          failureReason: 'The linked appointment no longer exists — review and refund manually.',
          updatedAt: now,
        },
        $addToSet: { eventIds: eventId },
      },
    );
    return;
  }

  // Webhook-confirmed amount and currency must match the authoritative
  // appointment fee (fee currency, no conversion) AND the payment snapshot.
  // Checking the session against the freshly derived amounts also rejects a
  // session created under the legacy FX rules (a BDT fee charged as USD at a
  // 1:1 "rate"), even though its own stored charge fields agree with each other.
  let expected: ChargeAmounts | null = null;
  try {
    expected = calculateChargeAmounts(appointment.fee);
  } catch {
    expected = null;
  }

  const sessionCurrency = (session.currency ?? '').toLowerCase();
  const sessionMatches =
    expected !== null &&
    typeof session.amount_total === 'number' &&
    session.amount_total === expected.chargeAmountMinor &&
    sessionCurrency === expected.chargeCurrency;
  const pricingMatches =
    expected !== null && sessionMatches && paymentPricingMatches(payment, expected);

  if (!pricingMatches) {
    logger.error(
      `Stripe session ${sessionId} amount/currency does not match the consultation fee for payment ${payment._id}; refusing to mark it paid and refunding the charge.`,
    );
    await settleLatePaymentWithRefund(
      eventId,
      payment,
      paymentIntentId,
      'Stripe reported an amount or currency that does not match this consultation fee; payment refunded automatically.',
      { overwriteAppointment: true },
    );
    return;
  }

  // Money arrived after cancellation — never mark a cancelled appointment paid.
  if (appointment.status === 'CANCELLED') {
    await settleLatePaymentWithRefund(
      eventId,
      payment,
      paymentIntentId,
      'Appointment was cancelled before payment completed; payment refunded automatically.',
      { overwriteAppointment: true },
    );
    return;
  }

  // Double-payment guard: another payment already settled this appointment.
  if (appointment.paymentStatus === 'PAID' && appointment.paymentId !== payment._id) {
    await settleLatePaymentWithRefund(
      eventId,
      payment,
      paymentIntentId,
      'A different payment had already been confirmed for this appointment; duplicate payment refunded automatically.',
      { overwriteAppointment: false },
    );
    return;
  }

  const markedPaid = await paymentsCollection().findOneAndUpdate(
    { _id: payment._id, status: { $ne: 'PAID' } },
    {
      $set: {
        status: 'PAID',
        stripePaymentIntentId: paymentIntentId,
        paidAt: now,
        failureReason: null,
        refundRequired: false,
        updatedAt: now,
      },
      $addToSet: { eventIds: eventId },
    },
    { returnDocument: 'after' },
  );

  if (!markedPaid) return;

  const appointmentUpdate = await appointmentsCollection().updateOne(
    {
      _id: appointment._id,
      $or: [{ paymentStatus: { $ne: 'PAID' } }, { paymentId: payment._id }],
    },
    {
      $set: {
        paymentStatus: 'PAID',
        amountPaid: payment.amount,
        paymentId: payment._id,
        paymentReference: payment.bookingRef,
        paidAt: now,
        updatedAt: now,
      },
    },
  );

  if (appointmentUpdate.matchedCount === 0) {
    const current = await appointmentsCollection().findOne({ _id: appointment._id });
    if (current && current.paymentStatus === 'PAID' && current.paymentId !== payment._id) {
      await settleLatePaymentWithRefund(
        eventId,
        payment,
        paymentIntentId,
        'A different payment had already been confirmed for this appointment; duplicate payment refunded automatically.',
        { overwriteAppointment: false },
      );
    }
  }
}

async function handleCheckoutSessionFailed(
  eventId: string,
  session: Stripe.Checkout.Session,
): Promise<void> {
  const payment = await findPaymentForSession(session);
  if (!payment || payment.status !== 'PENDING') return;

  const now = new Date();
  const paymentIntentId = paymentIntentIdOf(session.payment_intent);
  const updated = await paymentsCollection().findOneAndUpdate(
    { _id: payment._id, status: 'PENDING' },
    {
      $set: {
        status: 'FAILED',
        failedAt: now,
        failureReason: 'Payment failed at Stripe Checkout.',
        ...(paymentIntentId ? { stripePaymentIntentId: paymentIntentId } : {}),
        updatedAt: now,
      },
      $addToSet: { eventIds: eventId },
    },
    { returnDocument: 'after' },
  );

  if (!updated) return;

  await appointmentsCollection().updateOne(
    { _id: payment.appointmentId, paymentId: payment._id, paymentStatus: 'PENDING' },
    { $set: { paymentStatus: 'FAILED', updatedAt: now } },
  );
}

async function handlePaymentIntentFailed(
  eventId: string,
  paymentIntent: Stripe.PaymentIntent,
): Promise<void> {
  const metadataPaymentId = paymentIntent.metadata?.paymentId;
  let payment = metadataPaymentId
    ? await paymentsCollection().findOne({ _id: metadataPaymentId })
    : null;
  if (!payment) {
    payment = await paymentsCollection().findOne({ stripePaymentIntentId: paymentIntent.id });
  }

  if (!payment || payment.status !== 'PENDING') return;

  const now = new Date();
  const reason = paymentIntent.last_payment_error?.message || 'The payment attempt failed.';
  const updated = await paymentsCollection().findOneAndUpdate(
    { _id: payment._id, status: 'PENDING' },
    {
      $set: {
        status: 'FAILED',
        failedAt: now,
        failureReason: reason.slice(0, 300),
        stripePaymentIntentId: paymentIntent.id,
        updatedAt: now,
      },
      $addToSet: { eventIds: eventId },
    },
    { returnDocument: 'after' },
  );

  if (!updated) return;

  await appointmentsCollection().updateOne(
    { _id: payment.appointmentId, paymentId: payment._id, paymentStatus: 'PENDING' },
    { $set: { paymentStatus: 'FAILED', updatedAt: now } },
  );
}

async function handleCheckoutSessionExpired(
  eventId: string,
  session: Stripe.Checkout.Session,
): Promise<void> {
  const payment = await findPaymentForSession(session);
  if (!payment || payment.status !== 'PENDING') return;

  const now = new Date();
  const updated = await paymentsCollection().findOneAndUpdate(
    { _id: payment._id, status: 'PENDING' },
    {
      $set: {
        status: 'EXPIRED',
        expiredAt: now,
        failureReason: 'Checkout session expired before payment was completed.',
        updatedAt: now,
      },
      $addToSet: { eventIds: eventId },
    },
    { returnDocument: 'after' },
  );

  if (!updated) return;

  await appointmentsCollection().updateOne(
    { _id: payment.appointmentId, paymentId: payment._id, paymentStatus: 'PENDING' },
    { $set: { paymentStatus: 'UNPAID', updatedAt: now } },
  );
}

async function handleChargeRefunded(eventId: string, charge: Stripe.Charge): Promise<void> {
  const paymentIntentId = paymentIntentIdOf(charge.payment_intent);
  if (!paymentIntentId) return;

  const payment = await paymentsCollection().findOne({ stripePaymentIntentId: paymentIntentId });
  if (!payment) return;

  const fullyRefunded =
    charge.refunded === true ||
    (typeof charge.amount_refunded === 'number' && charge.amount_refunded >= charge.amount);
  const now = new Date();

  if (!fullyRefunded) {
    await paymentsCollection().updateOne(
      { _id: payment._id },
      {
        $set: { refundedAmountMinor: charge.amount_refunded ?? 0, updatedAt: now },
        $addToSet: { eventIds: eventId },
      },
    );
    return;
  }

  const updated = await paymentsCollection().findOneAndUpdate(
    { _id: payment._id, status: { $ne: 'REFUNDED' } },
    {
      $set: {
        status: 'REFUNDED',
        refundedAt: now,
        refundedAmountMinor: charge.amount_refunded ?? payment.chargeAmountMinor,
        refundRequired: false,
        updatedAt: now,
      },
      $addToSet: { eventIds: eventId },
    },
    { returnDocument: 'after' },
  );

  if (!updated) return;

  await appointmentsCollection().updateOne(
    { _id: payment.appointmentId, paymentId: payment._id },
    { $set: { paymentStatus: 'REFUNDED', amountPaid: null, updatedAt: now } },
  );
}

async function dispatchStripeEvent(event: Stripe.Event): Promise<void> {
  switch (event.type) {
    case 'checkout.session.completed':
    case 'checkout.session.async_payment_succeeded':
      await handleCheckoutSessionCompleted(event.id, event.data.object as Stripe.Checkout.Session);
      break;
    case 'checkout.session.async_payment_failed':
      await handleCheckoutSessionFailed(event.id, event.data.object as Stripe.Checkout.Session);
      break;
    case 'checkout.session.expired':
      await handleCheckoutSessionExpired(event.id, event.data.object as Stripe.Checkout.Session);
      break;
    case 'payment_intent.payment_failed':
      await handlePaymentIntentFailed(event.id, event.data.object as Stripe.PaymentIntent);
      break;
    case 'charge.refunded':
      await handleChargeRefunded(event.id, event.data.object as Stripe.Charge);
      break;
    default:
      break;
  }
}

/**
 * Processes a signature-verified Stripe event.
 *
 * Idempotency: the Stripe event id is inserted into `paymentWebhookEvents`
 * (unique `_id`). A processed event is acknowledged as a duplicate; a failed
 * event can be reclaimed on Stripe's retry. State transitions themselves are
 * conditional writes, so concurrent duplicate deliveries are also safe.
 */
export async function processStripeWebhookEvent(event: Stripe.Event): Promise<WebhookResult> {
  if (!HANDLED_STRIPE_EVENTS.has(event.type)) {
    return {
      status: 'ignored',
      message: `Unhandled event type ${event.type}.`,
      eventId: event.id,
    };
  }

  const events = webhookEventsCollection();

  try {
    await events.insertOne({
      _id: event.id,
      eventId: event.id,
      type: event.type,
      status: 'processing',
      attempts: 1,
      error: null,
      receivedAt: new Date(),
      processedAt: null,
    });
  } catch (error) {
    if (!isDuplicateKeyError(error)) throw error;

    const existing = await events.findOne({ _id: event.id });
    if (!existing) throw error;

    if (existing.status === 'processed') {
      return { status: 'duplicate', message: 'Event already processed.', eventId: event.id };
    }

    if (existing.status === 'failed') {
      const reclaimed = await events.findOneAndUpdate(
        { _id: event.id, status: 'failed' },
        {
          $set: { status: 'processing', error: null, processedAt: null },
          $inc: { attempts: 1 },
        },
        { returnDocument: 'after' },
      );
      if (!reclaimed) {
        return { status: 'duplicate', message: 'Event is already being processed.', eventId: event.id };
      }
    } else {
      return { status: 'duplicate', message: 'Event is already being processed.', eventId: event.id };
    }
  }

  try {
    await dispatchStripeEvent(event);
    await events.updateOne(
      { _id: event.id },
      { $set: { status: 'processed', processedAt: new Date(), error: null } },
    );
    return { status: 'processed', message: 'Event processed.', eventId: event.id };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown webhook processing error';
    await events
      .updateOne({ _id: event.id }, { $set: { status: 'failed', error: message.slice(0, 500) } })
      .catch(() => undefined);
    throw error;
  }
}

/* -------------------------------------------------------------------------- */
/* Stripe session reconciliation safety net                                  */
/* -------------------------------------------------------------------------- */

const STRIPE_SYNC_THROTTLE_MS = 3000;

/**
 * Server-side Stripe verification fallback.
 *
 * If a valid webhook is delayed or temporarily misrouted, the payment-status
 * polling endpoint can ask Stripe directly (authenticated with the server's
 * secret key) whether the linked Checkout Session is paid and complete. The
 * same amount/currency/appointment safeguards as the webhook handler apply.
 * This never reads the browser's success URL or client-supplied state.
 */
async function reconcilePendingPaymentWithStripe(
  payment: PaymentDocument,
): Promise<PaymentDocument | null> {
  if (payment.status !== 'PENDING' || !payment.stripeSessionId || !env.stripeEnabled) return null;

  const now = new Date();
  if (
    payment.lastStripeSyncAt &&
    now.getTime() - payment.lastStripeSyncAt.getTime() < STRIPE_SYNC_THROTTLE_MS
  ) {
    return null;
  }

  await paymentsCollection().updateOne(
    { _id: payment._id, status: 'PENDING' },
    { $set: { lastStripeSyncAt: now } },
  );

  try {
    const stripe = getStripeClient();
    const session = await stripe.checkout.sessions.retrieve(payment.stripeSessionId);

    if (
      session.id === payment.stripeSessionId &&
      session.status === 'complete' &&
      session.payment_status === 'paid'
    ) {
      await handleCheckoutSessionCompleted(`stripe-sync:${session.id}`, session);
    }

    return await paymentsCollection().findOne({ _id: payment._id });
  } catch (error) {
    logger.warn(
      `Stripe session reconciliation failed for payment ${payment._id}`,
      error instanceof Error ? error.message : error,
    );
    return null;
  }
}

/* -------------------------------------------------------------------------- */
/* Queries                                                                    */
/* -------------------------------------------------------------------------- */

async function listPayments(
  filter: Filter<PaymentDocument>,
  query: { page: number; limit: number },
): Promise<Paginated<PaymentView>> {
  const [items, total] = await Promise.all([
    paymentsCollection()
      .find(filter)
      .sort({ createdAt: -1 })
      .skip(skipOf(query.page, query.limit))
      .limit(query.limit)
      .toArray(),
    paymentsCollection().countDocuments(filter),
  ]);

  return paginate(
    items.map(toPaymentView),
    query.page,
    query.limit,
    total,
  );
}

/** `GET /api/payments/me` — the authenticated patient's transaction history. */
export async function listPatientPayments(
  patientId: string,
  query: PaymentListQuery,
): Promise<Paginated<PaymentView>> {
  const filter: Filter<PaymentDocument> = { patientId };
  if (query.status) filter.status = query.status;
  return listPayments(filter, query);
}

/** `GET /api/payments/admin` — platform-wide transaction audit for admins. */
export async function listAllPayments(
  query: AdminPaymentListQuery,
): Promise<Paginated<PaymentView>> {
  const filter: Filter<PaymentDocument> = {};

  if (query.status) filter.status = query.status;
  if (query.appointmentId) filter.appointmentId = query.appointmentId;
  if (query.patientId) filter.patientId = query.patientId;

  if (query.q) {
    const safe = query.q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = { $regex: safe, $options: 'i' };
    filter.$or = [
      { bookingRef: pattern },
      { appointmentId: pattern },
      { patientName: pattern },
      { patientEmail: pattern },
      { doctorName: pattern },
      { stripeSessionId: pattern },
      { stripePaymentIntentId: pattern },
    ];
  }

  return listPayments(filter, query);
}

async function canViewAppointmentPayments(
  appointment: AppointmentDocument,
  actor: Actor,
): Promise<boolean> {
  if (actor.role === 'ADMIN') return true;
  if (appointment.patientId === actor.userId) return true;

  if (actor.role === 'OPERATOR') {
    const doctor = await getDoctorByUserId(actor.userId);
    if (doctor && doctor._id === appointment.doctorId) return true;
  }

  return false;
}

/** `GET /api/payments/appointment/:appointmentId` — appointment + its attempts. */
export async function listPaymentsForAppointment(
  appointmentId: string,
  actor: Actor,
): Promise<AppointmentPaymentsResult> {
  const appointment = await appointmentsCollection().findOne({ _id: appointmentId });
  if (!appointment) throw ApiError.notFound('Appointment not found.');

  const allowed = await canViewAppointmentPayments(appointment, actor);
  if (!allowed) throw ApiError.notFound('Appointment not found.');

  const pending = await paymentsCollection()
    .find({ appointmentId, status: 'PENDING', stripeSessionId: { $exists: true } })
    .toArray();
  for (const payment of pending) {
    await reconcilePendingPaymentWithStripe(payment);
  }

  const docs = await paymentsCollection()
    .find({ appointmentId })
    .sort({ createdAt: -1 })
    .toArray();
  const items = docs.map(toPaymentView);

  let chargePreview: AppointmentPaymentsResult['chargePreview'] = null;
  if (Number.isFinite(appointment.fee) && appointment.fee > 0) {
    try {
      const amounts = calculateChargeAmounts(appointment.fee);
      chargePreview = {
        amountMinor: amounts.chargeAmountMinor,
        currency: amounts.chargeCurrency,
        fxRate: amounts.fxRate,
        feeAmount: amounts.amount,
        feeCurrency: amounts.currency,
      };
    } catch {
      chargePreview = null;
    }
  }

  return {
    chargePreview,
    appointment: {
      _id: appointment._id,
      patientId: appointment.patientId,
      doctorId: appointment.doctorId,
      doctorName: appointment.doctorName,
      doctorDepartmentSlug: appointment.doctorDepartmentSlug,
      bookingRef: appointment.bookingRef || appointment._id,
      scheduledAt: appointment.scheduledAt,
      endAt: appointment.endAt,
      mode: appointment.mode,
      fee: appointment.fee,
      status: appointment.status,
      paymentStatus: appointment.paymentStatus,
      amountPaid: appointment.amountPaid ?? null,
      paymentId: appointment.paymentId ?? null,
      paymentReference: appointment.paymentReference ?? null,
      paidAt: appointment.paidAt ?? null,
      cancellationReason: appointment.cancellationReason ?? null,
      cancelledBy: appointment.cancelledBy ?? null,
    },
    items,
    latest: items[0] ?? null,
  };
}

/** `GET /api/payments/:id` — one transaction (owner, treating doctor, admin). */
export async function getPaymentById(id: string, actor: Actor): Promise<PaymentView> {
  const payment = await paymentsCollection().findOne({ _id: id });
  if (!payment) throw ApiError.notFound('Payment not found.');

  let allowed = actor.role === 'ADMIN' || payment.patientId === actor.userId;

  if (!allowed && actor.role === 'OPERATOR') {
    const doctor = await getDoctorByUserId(actor.userId);
    allowed = Boolean(doctor && doctor._id === payment.doctorId);
  }

  if (!allowed) throw ApiError.notFound('Payment not found.');

  if (payment.status === 'PENDING') {
    const refreshed = await reconcilePendingPaymentWithStripe(payment);
    if (refreshed) return toPaymentView(refreshed);
  }

  return toPaymentView(payment);
}

export { PAYMENT_STATUSES };
export type { PaymentStatus };
