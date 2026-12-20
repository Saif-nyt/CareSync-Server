#!/usr/bin/env node
/**
 * CareSync payments end-to-end verification.
 *
 * Runs the real Express API on a test port against the configured MongoDB,
 * with a local mock Stripe API (no real network calls or charges) and
 * cryptographically signed webhook events generated with the Stripe SDK's
 * `webhooks.generateTestHeaderString`.
 *
 * Covers: successful payment, failed payment, cancellation, expiry, invalid
 * webhook signatures, duplicate deliveries, duplicate/parallel checkout
 * attempts, role & ownership checks, manipulated amounts, amount mismatch,
 * appointment cancellation consistency, automatic refunds and analytics.
 */

import { spawn } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import dotenv from 'dotenv';
import { MongoClient } from 'mongodb';
import Stripe from 'stripe';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const parsedEnv = dotenv.config({ path: path.join(root, '.env'), quiet: true }).parsed ?? {};

const WEBHOOK_SECRET = 'whsec_caresync_e2e_test_secret';
const TEST_PORT = 5107;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const FRONTEND_ORIGIN = 'http://localhost:3000';

/** Isolated database so repeated runs are deterministic and never touch dev data. */
const TEST_DB_NAME = `caresync_payments_verify_${Date.now()}`;
function withDatabaseName(uri, name) {
  const url = new URL(uri);
  url.pathname = `/${name}`;
  return url.toString();
}
const TEST_MONGODB_URI = withDatabaseName(parsedEnv.MONGODB_URI, TEST_DB_NAME);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* -------------------------------------------------------------------------- */
/* Assertions                                                                 */
/* -------------------------------------------------------------------------- */

let passed = 0;
let failed = 0;

function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name} — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

function section(title) {
  console.log(`\n=== ${title} ===`);
}

/* -------------------------------------------------------------------------- */
/* Mock Stripe API                                                            */
/* -------------------------------------------------------------------------- */

const mock = {
  sessions: [],
  expiries: [],
  refunds: [],
  nextId: 0,
};

function startMockStripeServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (chunk) => {
        raw += chunk;
      });
      req.on('end', () => {
        const url = req.url ?? '';
        const respond = (status, body) => {
          res.writeHead(status, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(body));
        };

        if (req.method === 'POST' && url === '/v1/checkout/sessions') {
          const params = new URLSearchParams(raw);
          const id = `cs_test_mock_${Date.now()}_${++mock.nextId}`;
          const unitAmount = Number(params.get('line_items[0][price_data][unit_amount]'));
          const currency = params.get('line_items[0][price_data][currency]');
          const metadata = {};
          for (const [key, value] of params.entries()) {
            const match = key.match(/^metadata\[(.+)\]$/);
            if (match) metadata[match[1]] = value;
          }
          const expiresAt = Math.floor(Date.now() / 1000) + 3600;
          const expiresAtOverride = params.get('expires_at');
          const finalExpiresAt = expiresAtOverride ? Number(expiresAtOverride) : expiresAt;
          const record = {
            id,
            unitAmount,
            currency,
            adaptivePricing: params.get('adaptive_pricing[enabled]'),
            customerEmail: params.get('customer_email') ?? null,
            successUrl: params.get('success_url') ?? null,
            cancelUrl: params.get('cancel_url') ?? null,
            metadata,
            rawParams: Object.fromEntries(params.entries()),
            expiresAt: finalExpiresAt,
          };
          mock.sessions.push(record);

          respond(200, {
            id,
            object: 'checkout.session',
            amount_total: unitAmount,
            currency,
            customer_email: record.customerEmail,
            metadata,
            payment_status: 'unpaid',
            status: 'open',
            mode: 'payment',
            url: `http://127.0.0.1:${server.address().port}/mock-checkout/${id}`,
            expires_at: finalExpiresAt,
            created: Math.floor(Date.now() / 1000),
            payment_intent: null,
            client_reference_id: params.get('client_reference_id'),
          });
          return;
        }

        const expireMatch = url.match(/^\/v1\/checkout\/sessions\/([^/]+)\/expire$/);
        if (req.method === 'POST' && expireMatch) {
          mock.expiries.push({ sessionId: expireMatch[1] });
          respond(200, {
            id: expireMatch[1],
            object: 'checkout.session',
            status: 'expired',
            expires_at: Math.floor(Date.now() / 1000) - 1,
          });
          return;
        }

        if (req.method === 'POST' && url === '/v1/refunds') {
          const params = new URLSearchParams(raw);
          const record = {
            id: `re_test_mock_${Date.now()}_${mock.refunds.length + 1}`,
            paymentIntent: params.get('payment_intent'),
            metadata: Object.fromEntries(
              [...params.entries()]
                .filter(([key]) => key.startsWith('metadata['))
                .map(([key, value]) => [key.replace(/^metadata\[(.+)\]$/, '$1'), value]),
            ),
          };
          mock.refunds.push(record);
          respond(200, {
            id: record.id,
            object: 'refund',
            status: 'succeeded',
            payment_intent: record.paymentIntent,
            amount: 1,
            currency: 'bdt',
          });
          return;
        }

        respond(404, { error: { message: `Mock Stripe route not implemented: ${req.method} ${url}` } });
      });
    });

    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

/* -------------------------------------------------------------------------- */
/* Backend process                                                            */
/* -------------------------------------------------------------------------- */

async function startBackend(mockPort, logs) {
  const env = {
    ...process.env,
    ...parsedEnv,
    NODE_ENV: 'development',
    PORT: String(TEST_PORT),
    MONGODB_URI: TEST_MONGODB_URI,
    BETTER_AUTH_URL: BASE,
    STRIPE_SECRET_KEY: 'sk_test_caresync_mock_key',
    STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET,
    PAYMENT_FEE_CURRENCY: 'BDT',
    // Stale variables from the old FX-conversion model (as found in deployed
    // environments). The API must ignore them and never convert BDT fees.
    PAYMENT_CURRENCY: 'usd',
    PAYMENT_FX_RATE: '1',
    STRIPE_API_BASE_URL: `http://127.0.0.1:${mockPort}`,
    RATE_LIMIT_MAX: '100000',
    AUTH_RATE_LIMIT_MAX: '1000',
  };

  const child = spawn(path.join(root, 'node_modules', '.bin', 'tsx'), ['index.ts'], {
    cwd: root,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  child.stdout.on('data', (chunk) => logs.push(chunk.toString()));
  child.stderr.on('data', (chunk) => logs.push(chunk.toString()));

  for (let attempt = 0; attempt < 120; attempt += 1) {
    if (child.exitCode !== null) break;
    try {
      const res = await fetch(`${BASE}/api/health`);
      if (res.ok) return child;
    } catch {
      // not ready yet
    }
    await sleep(250);
  }

  throw new Error(`Test API did not start on port ${TEST_PORT}.\n${logs.join('').slice(-3000)}`);
}

/* -------------------------------------------------------------------------- */
/* HTTP client with cookie jar                                                */
/* -------------------------------------------------------------------------- */

function makeClient() {
  const cookies = new Map();

  return async function request(method, pathname, options = {}) {
    const headers = {
      Origin: FRONTEND_ORIGIN,
      ...(options.headers ?? {}),
    };
    if (options.body !== undefined) headers['Content-Type'] = 'application/json';
    if (cookies.size > 0 && !headers.Cookie) {
      headers.Cookie = [...cookies.entries()].map(([key, value]) => `${key}=${value}`).join('; ');
    }

    const res = await fetch(`${BASE}${pathname}`, {
      method,
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });

    const setCookies = res.headers.getSetCookie?.() ?? [];
    for (const rawCookie of setCookies) {
      const pair = rawCookie.split(';')[0];
      const index = pair.indexOf('=');
      if (index > 0) cookies.set(pair.slice(0, index), pair.slice(index + 1));
    }

    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return { status: res.status, json, text };
  };
}

/* -------------------------------------------------------------------------- */
/* Event helpers                                                              */
/* -------------------------------------------------------------------------- */

let eventCounter = 0;
const RUN_ID = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
const pi = (label) => `pi_test_${label}_${RUN_ID}`;

function makeEvent(type, object, id) {
  return {
    id: `${id ?? `evt_test_${++eventCounter}`}_${RUN_ID}`,
    object: 'event',
    api_version: '2025-01-01',
    created: Math.floor(Date.now() / 1000),
    data: { object },
    livemode: false,
    pending_webhooks: 1,
    request: { id: null, idempotency_key: null },
    type,
  };
}

function sessionObject({
  sessionId,
  paymentId,
  appointmentId,
  bookingRef,
  amountMinor,
  currency = 'bdt',
  paymentStatus = 'paid',
  status = 'complete',
  paymentIntent = null,
}) {
  return {
    id: sessionId,
    object: 'checkout.session',
    amount_total: amountMinor,
    currency,
    payment_status: paymentStatus,
    status,
    payment_intent: paymentIntent,
    metadata: { paymentId, appointmentId, bookingRef },
    mode: 'payment',
  };
}

const webhookClient = makeClient();

async function sendWebhook(event, options = {}) {
  const payload = JSON.stringify(event);
  const signature =
    options.signature ??
    Stripe.webhooks.generateTestHeaderString({
      payload,
      secret: options.secret ?? WEBHOOK_SECRET,
    });

  const res = await fetch(`${BASE}/api/webhooks/stripe`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Stripe-Signature': signature,
    },
    body: payload,
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, json, text };
}

/* -------------------------------------------------------------------------- */
/* Main                                                                       */
/* -------------------------------------------------------------------------- */

const logs = [];
let mockServer;
let backend;
let mongoClient;

try {
  const adminEmail = parsedEnv.ADMIN_EMAIL || 'admin@caresync.com';
  const adminPassword = parsedEnv.ADMIN_PASSWORD;
  if (!adminPassword) throw new Error('ADMIN_PASSWORD is required in backend .env for verification.');

  mockServer = await startMockStripeServer();
  const mockPort = mockServer.address().port;
  console.log(`Mock Stripe API listening on http://127.0.0.1:${mockPort}`);

  backend = await startBackend(mockPort, logs);
  console.log(`Test CareSync API listening on ${BASE}`);

  const admin = makeClient();
  const doctor = makeClient();
  const doctorB = makeClient();
  const patientA = makeClient();
  const patientB = makeClient();

  /* ------------------------------------------------------------------ setup */
  section('Setup — accounts, doctor verification and slots');

  const adminSignIn = await admin('POST', '/api/auth/sign-in/email', {
    body: { email: adminEmail, password: adminPassword },
  });
  check('admin signs in', adminSignIn.status, 200);

  const stamp = `${Date.now()}${Math.floor(Math.random() * 1000)}`;

  const doctorSignup = await doctor('POST', '/api/auth/sign-up/email', {
    body: {
      name: 'Dr Payment Verifier',
      email: `pay.doc.${stamp}@example.com`,
      password: 'Password123',
      providerType: 'DOCTOR',
    },
  });
  check('doctor account created', doctorSignup.status, 200);
  const doctorUserId = doctorSignup.json?.user?.id;

  const profileSave = await doctor('PUT', '/api/doctors/me/profile', {
    body: {
      headline: 'Consultant Cardiologist',
      departmentSlug: 'cardiology',
      specialty: 'Cardiology',
      qualifications: ['MBBS', 'FCPS (Cardiology)'],
      registrationNumber: `BMDC-PAY-${stamp}`,
      experienceYears: 12,
      consultationFee: 1500,
      bio: 'Treats coronary artery disease and runs a preventive cardiology clinic for high-risk families.',
      city: 'Dhaka',
      area: 'Gulshan 2',
      modes: ['ONLINE', 'IN_PERSON'],
      languages: ['Bangla', 'English'],
    },
  });
  check('doctor profile saved', profileSave.status, 200);

  const pending = await admin('GET', '/api/admin/doctors/pending');
  const doctorId = pending.json?.data?.items?.find((item) => item.userId === doctorUserId)?._id;
  check('doctor appears in verification queue', Boolean(doctorId), true);

  const markFixture = await admin('PATCH', `/api/admin/doctors/${doctorId}/fixture`, {
    body: { isTestFixture: true },
  });
  check('test doctor flagged as fixture', markFixture.status, 200);

  const approve = await admin('POST', `/api/admin/doctors/${doctorId}/verify`, {
    body: { decision: 'VERIFIED', notes: 'Verified for payment testing' },
  });
  check('admin verifies doctor', approve.status, 200);

  // Second practitioner with a different consultation fee: each appointment
  // must be priced from its own doctor's/appointment's fee.
  const doctorBSignup = await doctorB('POST', '/api/auth/sign-up/email', {
    body: {
      name: 'Dr Fee Matrix',
      email: `pay.doc2.${stamp}@example.com`,
      password: 'Password123',
      providerType: 'DOCTOR',
    },
  });
  check('second doctor account created', doctorBSignup.status, 200);
  const doctorBUserId = doctorBSignup.json?.user?.id;
  const doctorBProfile = await doctorB('PUT', '/api/doctors/me/profile', {
    body: {
      headline: 'Consultant Dermatologist',
      departmentSlug: 'dermatology',
      specialty: 'Dermatology',
      qualifications: ['MBBS', 'FCPS (Dermatology)'],
      registrationNumber: `BMDC-PAY2-${stamp}`,
      experienceYears: 9,
      consultationFee: 900,
      bio: 'Treats chronic skin conditions and runs a general dermatology clinic for adults and children.',
      city: 'Dhaka',
      area: 'Dhanmondi',
      modes: ['ONLINE', 'IN_PERSON'],
      languages: ['Bangla', 'English'],
    },
  });
  check('second doctor profile saved', doctorBProfile.status, 200);
  const pendingB = await admin('GET', '/api/admin/doctors/pending');
  const doctorBId = pendingB.json?.data?.items?.find((item) => item.userId === doctorBUserId)?._id;
  await admin('PATCH', `/api/admin/doctors/${doctorBId}/fixture`, { body: { isTestFixture: true } });
  const approveB = await admin('POST', `/api/admin/doctors/${doctorBId}/verify`, {
    body: { decision: 'VERIFIED', notes: 'Verified for fee matrix testing' },
  });
  check('admin verifies second doctor', approveB.status, 200);

  const patientASignup = await patientA('POST', '/api/auth/sign-up/email', {
    body: {
      name: 'Amina Payment',
      email: `pay.a.${stamp}@example.com`,
      password: 'Password123',
      providerType: 'PATIENT',
    },
  });
  check('patient A account created', patientASignup.status, 200);

  const patientBSignup = await patientB('POST', '/api/auth/sign-up/email', {
    body: {
      name: 'Bashir Other',
      email: `pay.b.${stamp}@example.com`,
      password: 'Password123',
      providerType: 'PATIENT',
    },
  });
  check('patient B account created', patientBSignup.status, 200);

  let slotOffset = 0;

  async function createAppointment(patient, fee = 1500, doctorClient = doctor) {
    slotOffset += 1;
    const day = new Date();
    day.setDate(day.getDate() + 30 + slotOffset);
    const date = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;

    const slot = await doctorClient('POST', '/api/slots', {
      body: { date, startTime: '10:00', endTime: '10:30', fee, mode: 'ONLINE' },
    });
    if (slot.status !== 201) throw new Error(`Slot creation failed: ${slot.text}`);

    const appointment = await patient('POST', '/api/appointments', {
      body: { slotId: slot.json.data._id, mode: 'ONLINE', reason: 'Payment verification appointment' },
    });
    if (appointment.status !== 201) throw new Error(`Booking failed: ${appointment.text}`);
    return appointment.json.data;
  }

  async function startCheckout(patient, appointmentId, extra = {}) {
    return patient('POST', '/api/payments/checkout', { body: { appointmentId, ...extra } });
  }

  async function getPayment(patient, paymentId) {
    return patient('GET', `/api/payments/${paymentId}`);
  }

  async function getAppointmentPayments(patient, appointmentId) {
    return patient('GET', `/api/payments/appointment/${appointmentId}`);
  }

  const apptSuccess = await createAppointment(patientA, 1500);
  const apptInvalidSig = await createAppointment(patientA, 1500);
  const apptFail = await createAppointment(patientA, 1500);
  const apptExpire = await createAppointment(patientA, 1500);
  const apptCancel = await createAppointment(patientA, 1500);
  const apptTamper = await createAppointment(patientA, 1500);
  const apptRefund = await createAppointment(patientA, 1500);
  const apptAsync = await createAppointment(patientA, 1500);
  const apptManip = await createAppointment(patientA, 2300);
  const apptConcurrent = await createAppointment(patientA, 1500);
  const apptOwnership = await createAppointment(patientA, 1500);
  const apptCurrencyTamper = await createAppointment(patientA, 1500);
  const apptFee1200 = await createAppointment(patientA, 1200);
  const apptFee800 = await createAppointment(patientA, 800);
  const apptFee2500 = await createAppointment(patientA, 2500);
  const apptDoctorB900 = await createAppointment(patientA, 900, doctorB);
  const apptLegacyReplace = await createAppointment(patientA, 1200);
  const apptLegacyComplete = await createAppointment(patientA, 1200);

  check('new booking starts UNPAID with a booking reference', /^CS-[A-Z0-9]{8}$/.test(apptSuccess.bookingRef ?? ''), true);
  check('new booking paymentStatus is UNPAID', apptSuccess.paymentStatus, 'UNPAID');

  /* --------------------------------------------------------- access control */
  section('Authorization & ownership');

  const guest = makeClient();
  const unauthCheckout = await guest('POST', '/api/payments/checkout', {
    body: { appointmentId: apptOwnership._id },
  });
  check('unauthenticated checkout -> 401', unauthCheckout.status, 401);

  const unauthHistory = await guest('GET', '/api/payments/me');
  check('unauthenticated payment history -> 401', unauthHistory.status, 401);

  const doctorCheckout = await startCheckout(doctor, apptOwnership._id);
  check('doctor attempting checkout -> 403', doctorCheckout.status, 403);

  const adminCheckout = await startCheckout(admin, apptOwnership._id);
  check('admin attempting checkout -> 403', adminCheckout.status, 403);

  const patientAdminList = await patientA('GET', '/api/payments/admin');
  check('patient accessing admin transaction audit -> 403', patientAdminList.status, 403);

  const adminList = await admin('GET', '/api/payments/admin');
  check('admin lists transactions -> 200', adminList.status, 200);

  const otherPatientCheckout = await startCheckout(patientB, apptOwnership._id);
  check("patient B paying patient A's appointment -> 404", otherPatientCheckout.status, 404);

  const otherPatientView = await getAppointmentPayments(patientB, apptOwnership._id);
  check("patient B viewing patient A's appointment payments -> 404", otherPatientView.status, 404);

  /* ------------------------------------------------------- session creation */
  section('Checkout Session creation & duplicate attempts');

  const sessionsBeforeSuccess = mock.sessions.length;
  const checkoutSuccess = await startCheckout(patientA, apptSuccess._id);
  check('patient creates checkout session -> 201', checkoutSuccess.status, 201);
  const paySuccess = checkoutSuccess.json?.data;
  check('checkout returns hosted Stripe URL', typeof paySuccess?.url === 'string' && paySuccess.url.includes('/mock-checkout/cs_test_'), true);
  check('checkout status PENDING', paySuccess?.status, 'PENDING');
  check('server-derived charge amount in BDT minor units (1500 BDT -> 150000)', paySuccess?.chargeAmountMinor, 150000);
  check('server-derived charge currency is BDT', paySuccess?.chargeCurrency, 'bdt');
  check('platform fee amount preserved in BDT', [paySuccess?.amount, paySuccess?.currency], [1500, 'BDT']);

  const sessionForSuccess = mock.sessions[mock.sessions.length - 1];
  check('exactly one Stripe session created', mock.sessions.length - sessionsBeforeSuccess, 1);
  check('Stripe session sent trusted server amount in BDT minor units', sessionForSuccess.unitAmount, 150000);
  check('Stripe session sent BDT as presentment currency', sessionForSuccess.currency, 'bdt');
  check('Stripe Adaptive Pricing explicitly disabled', sessionForSuccess.adaptivePricing, 'false');
  check('stale PAYMENT_CURRENCY=usd / PAYMENT_FX_RATE=1 env ignored', [sessionForSuccess.currency, sessionForSuccess.unitAmount], ['bdt', 150000]);
  check('Stripe metadata links payment & appointment', [sessionForSuccess.metadata.paymentId, sessionForSuccess.metadata.appointmentId], [paySuccess.paymentId, apptSuccess._id]);
  check('success_url points at /payment/success', sessionForSuccess.successUrl?.includes('/payment/success?session_id=%7BCHECKOUT_SESSION_ID%7D') || sessionForSuccess.successUrl?.includes('/payment/success'), true);
  check('cancel_url points at /payment/cancel', sessionForSuccess.cancelUrl?.includes('/payment/cancel'), true);
  check('customer email prefilled from session', sessionForSuccess.customerEmail, `pay.a.${stamp}@example.com`);

  const apptAfterCheckout = await patientA('GET', `/api/appointments/${apptSuccess._id}`);
  check('appointment marked payment PENDING', apptAfterCheckout.json?.data?.paymentStatus, 'PENDING');
  check('appointment stores payment id', apptAfterCheckout.json?.data?.paymentId, paySuccess.paymentId);
  check('appointment stores payment reference', apptAfterCheckout.json?.data?.paymentReference, apptSuccess.bookingRef);

  const duplicateAttempt = await startCheckout(patientA, apptSuccess._id);
  check('second checkout while pending reuses session -> 200', duplicateAttempt.status, 200);
  check('reused flag set', duplicateAttempt.json?.data?.reused, true);
  check('same payment id reused', duplicateAttempt.json?.data?.paymentId, paySuccess.paymentId);
  check('same session URL reused', duplicateAttempt.json?.data?.url, paySuccess.url);
  check('no extra Stripe session created', mock.sessions.length - sessionsBeforeSuccess, 1);

  const paymentStatusView = await getPayment(patientA, paySuccess.paymentId);
  check('patient reads own payment status -> 200', paymentStatusView.status, 200);
  check('payment status is PENDING before webhook', paymentStatusView.json?.data?.status, 'PENDING');
  check('no FX conversion recorded on the payment (fxRate 1)', paymentStatusView.json?.data?.fxRate, 1);
  check('payment snapshot stores BDT charged in BDT', [paymentStatusView.json?.data?.chargeCurrency, paymentStatusView.json?.data?.chargeAmountMinor, paymentStatusView.json?.data?.currency, paymentStatusView.json?.data?.amount], ['bdt', 150000, 'BDT', 1500]);

  const appointmentPaymentsView = await getAppointmentPayments(patientA, apptSuccess._id);
  check('patient reads appointment payments -> 200', appointmentPaymentsView.status, 200);
  check('appointment payments lists one pending attempt', appointmentPaymentsView.json?.data?.items?.length, 1);
  check('appointment payments contains appointment summary', appointmentPaymentsView.json?.data?.appointment?.bookingRef, apptSuccess.bookingRef);

  const doctorViewsAppointmentPayments = await getAppointmentPayments(doctor, apptSuccess._id);
  check('treating doctor can view appointment payments -> 200', doctorViewsAppointmentPayments.status, 200);

  const otherPatientSeesPayment = await getPayment(patientB, paySuccess.paymentId);
  check("patient B cannot read patient A's payment -> 404", otherPatientSeesPayment.status, 404);

  /* ------------------------------------------------------- manipulated input */
  section('Manipulated amount / input validation');

  const sessionsBeforeManip = mock.sessions.length;
  const manip1 = await startCheckout(patientA, apptManip._id, { amount: 1 });
  check('checkout body with client amount rejected -> 400', manip1.status, 400);

  const manip2 = await startCheckout(patientA, apptManip._id, { fee: 1, currency: 'jpy', status: 'PAID' });
  check('checkout body with fee/currency/status rejected -> 400', manip2.status, 400);
  check('no Stripe session created by rejected requests', mock.sessions.length - sessionsBeforeManip, 0);

  const badIdCheckout = await startCheckout(patientA, 'does-not-exist');
  check('unknown appointment id -> 404', badIdCheckout.status, 404);

  const emptyBody = await patientA('POST', '/api/payments/checkout', { body: {} });
  check('missing appointmentId rejected -> 400', emptyBody.status, 400);

  const validManip = await startCheckout(patientA, apptManip._id);
  check('legitimate checkout for 2300 BDT appointment -> 201', validManip.status, 201);
  check('charge derived from appointment fee (2300 BDT -> 230000 minor units)', validManip.json?.data?.chargeAmountMinor, 230000);
  check('2300 BDT checkout charges in BDT', validManip.json?.data?.chargeCurrency, 'bdt');
  const manipSession = mock.sessions[mock.sessions.length - 1];
  check('Stripe received appointment-derived amount only', manipSession.unitAmount, 230000);
  check('Stripe received BDT currency for 2300 fee', manipSession.currency, 'bdt');

  /* ---------------------------------------------------- BDT fee matrix */
  section('BDT consultation fee matrix (no FX conversion)');

  const feeCases = [
    { label: '৳1,200', appointment: apptFee1200, fee: 1200, minor: 120000 },
    { label: '৳800', appointment: apptFee800, fee: 800, minor: 80000 },
    { label: '৳2,500', appointment: apptFee2500, fee: 2500, minor: 250000 },
  ];

  for (const feeCase of feeCases) {
    const before = mock.sessions.length;
    const checkout = await startCheckout(patientA, feeCase.appointment._id);
    const data = checkout.json?.data;
    const session = mock.sessions[mock.sessions.length - 1];
    check(`${feeCase.label} consultation -> checkout 201`, checkout.status, 201);
    check(`${feeCase.label} consultation -> ${feeCase.minor} BDT minor units`, data?.chargeAmountMinor, feeCase.minor);
    check(`${feeCase.label} consultation -> charged in BDT (never USD)`, data?.chargeCurrency, 'bdt');
    check(`${feeCase.label} consultation -> fee snapshot stays ${feeCase.fee} BDT`, [data?.amount, data?.currency], [feeCase.fee, 'BDT']);
    check(`${feeCase.label} consultation -> exactly one Stripe session`, mock.sessions.length - before, 1);
    check(`${feeCase.label} Stripe session unit_amount`, session.unitAmount, feeCase.minor);
    check(`${feeCase.label} Stripe session currency`, session.currency, 'bdt');
    check(`${feeCase.label} Adaptive Pricing disabled`, session.adaptivePricing, 'false');
  }

  const doctorBCheckout = await startCheckout(patientA, apptDoctorB900._id);
  const doctorBData = doctorBCheckout.json?.data;
  const doctorBSession = mock.sessions[mock.sessions.length - 1];
  check('second doctor (৳900) checkout -> 201', doctorBCheckout.status, 201);
  check('second doctor fee 900 BDT -> 90000 minor units', doctorBData?.chargeAmountMinor, 90000);
  check('second doctor session uses its own fee, not the first doctor fee', [doctorBSession.unitAmount, doctorBSession.currency], [90000, 'bdt']);
  check('second doctor appointment snapshot keeps 900 BDT', [doctorBData?.amount, doctorBData?.currency], [900, 'BDT']);
  const firstDoctorPreview = await getAppointmentPayments(patientA, apptFee1200._id);
  check('charge preview for 1200 BDT appointment is BDT with no conversion', [firstDoctorPreview.json?.data?.chargePreview?.amountMinor, firstDoctorPreview.json?.data?.chargePreview?.currency, firstDoctorPreview.json?.data?.chargePreview?.fxRate], [120000, 'bdt', 1]);

  /* ------------------------------------- legacy mispriced pending payments */
  section('Legacy mispriced pending payments (old USD-at-1:1 sessions)');

  mongoClient = new MongoClient(TEST_MONGODB_URI);
  await mongoClient.connect();
  const mdb = mongoClient.db();
  const patientAId = patientASignup.json.user.id;

  function legacyPaymentDoc(appointment, overrides = {}) {
    const now = new Date();
    return {
      _id: `legacy-pay-${appointment._id}`,
      appointmentId: appointment._id,
      bookingRef: appointment.bookingRef,
      patientId: patientAId,
      patientName: 'Amina Payment',
      patientEmail: `pay.a.${stamp}@example.com`,
      doctorId: appointment.doctorId,
      doctorName: appointment.doctorName,
      doctorDepartmentSlug: appointment.doctorDepartmentSlug,
      appointmentScheduledAt: new Date(appointment.scheduledAt),
      appointmentEndAt: new Date(appointment.endAt),
      appointmentMode: appointment.mode,
      amount: appointment.fee,
      currency: 'BDT',
      chargeAmountMinor: appointment.fee * 100,
      chargeCurrency: 'usd',
      fxRate: 1,
      provider: 'stripe',
      status: 'PENDING',
      stripeSessionId: `cs_test_legacy_${appointment._id}`,
      checkoutUrl: `https://checkout.stripe.com/c/pay/cs_test_legacy_${appointment._id}`,
      sessionExpiresAt: new Date(now.getTime() + 24 * 60 * 60 * 1000),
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
      ...overrides,
    };
  }

  // (a) A pending legacy payment is expired at Stripe and replaced by a BDT session on checkout.
  await mdb.collection('payments').insertOne(legacyPaymentDoc(apptLegacyReplace));
  await mdb.collection('appointments').updateOne(
    { _id: apptLegacyReplace._id },
    { $set: { paymentStatus: 'PENDING', paymentId: `legacy-pay-${apptLegacyReplace._id}`, paymentReference: apptLegacyReplace.bookingRef } },
  );
  const expiriesBeforeLegacy = mock.expiries.length;
  const legacyCheckout = await startCheckout(patientA, apptLegacyReplace._id);
  const legacyCheckoutData = legacyCheckout.json?.data;
  check('checkout with legacy USD pending session -> new session 201', legacyCheckout.status, 201);
  check('legacy payment replaced (new payment id)', legacyCheckoutData?.paymentId !== `legacy-pay-${apptLegacyReplace._id}`, true);
  check('replacement session is priced in BDT (120000 minor units)', [legacyCheckoutData?.chargeAmountMinor, legacyCheckoutData?.chargeCurrency], [120000, 'bdt']);
  check('legacy Stripe session was expired', mock.expiries.length - expiriesBeforeLegacy, 1);
  check('expired the legacy session id', mock.expiries[mock.expiries.length - 1]?.sessionId, `cs_test_legacy_${apptLegacyReplace._id}`);
  const legacyOldDoc = await mdb.collection('payments').findOne({ _id: `legacy-pay-${apptLegacyReplace._id}` });
  check('legacy pending payment marked EXPIRED', legacyOldDoc?.status, 'EXPIRED');
  check('legacy payment amount snapshot preserved untouched', [legacyOldDoc?.amount, legacyOldDoc?.currency, legacyOldDoc?.chargeCurrency, legacyOldDoc?.chargeAmountMinor], [1200, 'BDT', 'usd', 120000]);
  const legacyReplacementDoc = await mdb.collection('payments').findOne({ _id: legacyCheckoutData?.paymentId });
  check('replacement payment stored as BDT at 1:1', [legacyReplacementDoc?.chargeCurrency, legacyReplacementDoc?.chargeAmountMinor, legacyReplacementDoc?.fxRate], ['bdt', 120000, 1]);

  // (b) If a legacy USD session somehow completes, it is never marked PAID — it is auto-refunded.
  await mdb.collection('payments').insertOne(legacyPaymentDoc(apptLegacyComplete));
  await mdb.collection('appointments').updateOne(
    { _id: apptLegacyComplete._id },
    { $set: { paymentStatus: 'PENDING', paymentId: `legacy-pay-${apptLegacyComplete._id}`, paymentReference: apptLegacyComplete.bookingRef } },
  );
  const refundsBeforeLegacyComplete = mock.refunds.length;
  const legacyPi = pi('legacy_usd');
  const legacyCompleteEvent = makeEvent(
    'checkout.session.completed',
    sessionObject({
      sessionId: `cs_test_legacy_${apptLegacyComplete._id}`,
      paymentId: `legacy-pay-${apptLegacyComplete._id}`,
      appointmentId: apptLegacyComplete._id,
      bookingRef: apptLegacyComplete.bookingRef,
      amountMinor: 120000,
      currency: 'usd',
      paymentIntent: legacyPi,
    }),
    'evt_test_legacy_usd_completed',
  );
  const legacyCompleteDelivery = await sendWebhook(legacyCompleteEvent);
  check('legacy USD session webhook acknowledged -> 200', legacyCompleteDelivery.status, 200);
  check('legacy USD completion triggers automatic refund', mock.refunds.length - refundsBeforeLegacyComplete, 1);
  check('refund targets the legacy PaymentIntent', mock.refunds[mock.refunds.length - 1]?.paymentIntent, legacyPi);
  const legacyCompletedDoc = await admin('GET', `/api/payments/legacy-pay-${apptLegacyComplete._id}`);
  check('legacy USD payment recorded REFUNDED, never PAID', legacyCompletedDoc.json?.data?.status, 'REFUNDED');
  const legacyCompletedAppt = await patientA('GET', `/api/appointments/${apptLegacyComplete._id}`);
  check('legacy USD appointment never marked PAID', legacyCompletedAppt.json?.data?.paymentStatus, 'REFUNDED');
  check('legacy USD appointment amountPaid stays empty', legacyCompletedAppt.json?.data?.amountPaid ?? null, null);

  /* ------------------------------------------------------------- concurrency */
  section('Concurrent duplicate attempts');

  const sessionsBeforeConcurrent = mock.sessions.length;
  const concurrentResults = await Promise.all([
    startCheckout(patientA, apptConcurrent._id),
    startCheckout(patientA, apptConcurrent._id),
    startCheckout(patientA, apptConcurrent._id),
  ]);
  check('only one Stripe session created under concurrency', mock.sessions.length - sessionsBeforeConcurrent, 1);
  const concurrentOk = concurrentResults.filter((res) => res.status === 200 || res.status === 201);
  check('at least one concurrent attempt succeeds', concurrentOk.length >= 1, true);
  check('concurrent successes share one payment id', new Set(concurrentOk.map((res) => res.json?.data?.paymentId)).size, 1);
  const concurrentView = await getAppointmentPayments(patientA, apptConcurrent._id);
  check('only one PENDING payment row for the appointment', concurrentView.json?.data?.items?.length, 1);

  /* --------------------------------------------------- successful webhook */
  section('Verified successful payment & duplicate delivery');

  const piSuccess = pi('success');
  const successSession = sessionObject({
    sessionId: paySuccess.sessionId,
    paymentId: paySuccess.paymentId,
    appointmentId: apptSuccess._id,
    bookingRef: apptSuccess.bookingRef,
    amountMinor: 150000,
    paymentIntent: piSuccess,
  });
  const successEvent = makeEvent('checkout.session.completed', successSession, 'evt_test_success_1');

  const successDelivery = await sendWebhook(successEvent);
  check('valid signed webhook accepted -> 200', successDelivery.status, 200);
  check('event processed', successDelivery.json?.data?.status, 'processed');

  const paidPayment = await getPayment(patientA, paySuccess.paymentId);
  check('payment marked PAID only after webhook', paidPayment.json?.data?.status, 'PAID');
  check('payment stores Stripe PaymentIntent id', paidPayment.json?.data?.stripePaymentIntentId, piSuccess);
  check('payment stores paidAt timestamp', Boolean(paidPayment.json?.data?.paidAt), true);

  const paidAppointment = await patientA('GET', `/api/appointments/${apptSuccess._id}`);
  check('appointment paymentStatus synchronised to PAID', paidAppointment.json?.data?.paymentStatus, 'PAID');
  check('appointment amountPaid recorded', paidAppointment.json?.data?.amountPaid, 1500);
  check('appointment paidAt recorded', Boolean(paidAppointment.json?.data?.paidAt), true);
  check('appointment workflow status unchanged (PENDING)', paidAppointment.json?.data?.status, 'PENDING');

  const history = await patientA('GET', '/api/payments/me');
  check('patient transaction history includes paid payment -> 200', history.status, 200);
  check('history contains the paid transaction', history.json?.data?.items?.some((item) => item._id === paySuccess.paymentId && item.status === 'PAID'), true);

  const paidCheckoutAgain = await startCheckout(patientA, apptSuccess._id);
  check('paying an already-paid appointment -> 409', paidCheckoutAgain.status, 409);

  const paidAtBeforeDuplicate = paidPayment.json?.data?.paidAt;
  const duplicateWebhook = await sendWebhook(successEvent);
  check('duplicate webhook delivery acknowledged -> 200', duplicateWebhook.status, 200);
  check('duplicate delivery reported as duplicate', duplicateWebhook.json?.data?.status, 'duplicate');
  const paymentAfterDuplicate = await getPayment(patientA, paySuccess.paymentId);
  check('duplicate delivery does not change paidAt', paymentAfterDuplicate.json?.data?.paidAt, paidAtBeforeDuplicate);

  /* ------------------------------------------------------ invalid signature */
  section('Invalid webhook signature');

  const invalidCheckout = await startCheckout(patientA, apptInvalidSig._id);
  check('checkout for signature test -> 201', invalidCheckout.status, 201);
  const payInvalid = invalidCheckout.json.data;
  const invalidSession = sessionObject({
    sessionId: payInvalid.sessionId,
    paymentId: payInvalid.paymentId,
    appointmentId: apptInvalidSig._id,
    bookingRef: apptInvalidSig.bookingRef,
    amountMinor: 150000,
    paymentIntent: pi('invalid_sig'),
  });
  const invalidEvent = makeEvent('checkout.session.completed', invalidSession, 'evt_test_invalid_sig_1');

  const badSignature = await sendWebhook(invalidEvent, { secret: 'whsec_wrong_secret' });
  check('webhook with invalid signature -> 400', badSignature.status, 400);

  const stillPending = await getPayment(patientA, payInvalid.paymentId);
  check('invalid signature does not mark payment paid', stillPending.json?.data?.status, 'PENDING');
  const stillUnpaidAppt = await patientA('GET', `/api/appointments/${apptInvalidSig._id}`);
  check('invalid signature does not change appointment payment status', stillUnpaidAppt.json?.data?.paymentStatus, 'PENDING');

  const validAfterInvalid = await sendWebhook(invalidEvent);
  check('same event with valid signature processes', validAfterInvalid.json?.data?.status, 'processed');
  const invalidNowPaid = await getPayment(patientA, payInvalid.paymentId);
  check('payment marked PAID after valid signed delivery', invalidNowPaid.json?.data?.status, 'PAID');

  /* ------------------------------------------------------------- failed flow */
  section('Failed payment & retry');

  const failCheckout = await startCheckout(patientA, apptFail._id);
  check('checkout for failed payment test -> 201', failCheckout.status, 201);
  const payFail = failCheckout.json.data;

  const piFailEvent = makeEvent(
    'payment_intent.payment_failed',
    {
      id: pi('fail'),
      object: 'payment_intent',
      metadata: { paymentId: payFail.paymentId, appointmentId: apptFail._id },
      last_payment_error: { message: 'Your card was declined.' },
    },
    'evt_test_pi_failed_1',
  );
  const failWebhook = await sendWebhook(piFailEvent);
  check('payment_intent.payment_failed processed -> 200', failWebhook.status, 200);

  const failedPayment = await getPayment(patientA, payFail.paymentId);
  check('payment marked FAILED', failedPayment.json?.data?.status, 'FAILED');
  check('failure reason recorded', failedPayment.json?.data?.failureReason, 'Your card was declined.');
  check('failedAt recorded', Boolean(failedPayment.json?.data?.failedAt), true);

  const failedAppointment = await patientA('GET', `/api/appointments/${apptFail._id}`);
  check('appointment paymentStatus FAILED', failedAppointment.json?.data?.paymentStatus, 'FAILED');

  const retryCheckout = await startCheckout(patientA, apptFail._id);
  check('retry after failed payment creates a new session -> 201', retryCheckout.status, 201);
  check('retry creates a different payment id', retryCheckout.json?.data?.paymentId !== payFail.paymentId, true);

  const asyncFailEvent = makeEvent(
    'checkout.session.async_payment_failed',
    sessionObject({
      sessionId: retryCheckout.json.data.sessionId,
      paymentId: retryCheckout.json.data.paymentId,
      appointmentId: apptFail._id,
      bookingRef: apptFail.bookingRef,
      amountMinor: 150000,
      paymentStatus: 'unpaid',
      status: 'complete',
    }),
    'evt_test_async_failed_1',
  );
  const asyncFailDelivery = await sendWebhook(asyncFailEvent);
  check('checkout.session.async_payment_failed processed -> 200', asyncFailDelivery.status, 200);
  const asyncFailedPayment = await getPayment(patientA, retryCheckout.json.data.paymentId);
  check('retried payment marked FAILED', asyncFailedPayment.json?.data?.status, 'FAILED');

  /* -------------------------------------------------------- expiry & cancel */
  section('Expired checkout session');

  const expireCheckout = await startCheckout(patientA, apptExpire._id);
  check('checkout for expiry test -> 201', expireCheckout.status, 201);
  const payExpire = expireCheckout.json.data;

  const expireEvent = makeEvent(
    'checkout.session.expired',
    sessionObject({
      sessionId: payExpire.sessionId,
      paymentId: payExpire.paymentId,
      appointmentId: apptExpire._id,
      bookingRef: apptExpire.bookingRef,
      amountMinor: 150000,
      paymentStatus: 'unpaid',
      status: 'expired',
    }),
    'evt_test_expired_1',
  );
  const expireDelivery = await sendWebhook(expireEvent);
  check('checkout.session.expired processed -> 200', expireDelivery.status, 200);
  const expiredPayment = await getPayment(patientA, payExpire.paymentId);
  check('payment marked EXPIRED', expiredPayment.json?.data?.status, 'EXPIRED');
  check('expiredAt recorded', Boolean(expiredPayment.json?.data?.expiredAt), true);
  const expiredAppointment = await patientA('GET', `/api/appointments/${apptExpire._id}`);
  check('appointment returns to UNPAID after expiry', expiredAppointment.json?.data?.paymentStatus, 'UNPAID');

  const newAfterExpire = await startCheckout(patientA, apptExpire._id);
  check('new checkout allowed after expiry -> 201', newAfterExpire.status, 201);
  check('new payment id after expiry', newAfterExpire.json?.data?.paymentId !== payExpire.paymentId, true);

  /* ------------------------------------------- appointment cancellation sync */
  section('Appointment cancellation & payment consistency');

  const cancelCheckout = await startCheckout(patientA, apptCancel._id);
  check('checkout before cancellation -> 201', cancelCheckout.status, 201);
  const payCancel = cancelCheckout.json.data;
  const expiriesBeforeCancel = mock.expiries.length;

  const cancelRes = await patientA('POST', `/api/appointments/${apptCancel._id}/cancel`, {
    body: { reason: 'Testing payment cancellation consistency' },
  });
  check('patient cancels appointment -> 200', cancelRes.status, 200);
  check('appointment payment status returns to UNPAID', cancelRes.json?.data?.paymentStatus, 'UNPAID');

  const cancelledPayment = await getPayment(patientA, payCancel.paymentId);
  check('pending payment marked CANCELLED', cancelledPayment.json?.data?.status, 'CANCELLED');
  check('cancelledAt recorded', Boolean(cancelledPayment.json?.data?.cancelledAt), true);
  check('Stripe Checkout Session expired on cancellation', mock.expiries.length - expiriesBeforeCancel, 1);
  check('expired the matching Stripe session', mock.expiries[mock.expiries.length - 1].sessionId, payCancel.sessionId);

  const payCancelled = await startCheckout(patientA, apptCancel._id);
  check('cannot start checkout for a cancelled appointment -> 409', payCancelled.status, 409);

  const refundsBeforeLate = mock.refunds.length;
  const lateSuccessEvent = makeEvent(
    'checkout.session.completed',
    sessionObject({
      sessionId: payCancel.sessionId,
      paymentId: payCancel.paymentId,
      appointmentId: apptCancel._id,
      bookingRef: apptCancel.bookingRef,
      amountMinor: 150000,
      paymentIntent: pi('late_cancel'),
    }),
    'evt_test_late_cancel_1',
  );
  const lateDelivery = await sendWebhook(lateSuccessEvent);
  check('late payment webhook processed -> 200', lateDelivery.status, 200);
  check('late payment automatically refunded via Stripe', mock.refunds.length - refundsBeforeLate, 1);
  check('refund targets the late PaymentIntent', mock.refunds[mock.refunds.length - 1].paymentIntent, pi('late_cancel'));

  const latePayment = await getPayment(patientA, payCancel.paymentId);
  check('late payment recorded as REFUNDED, not PAID', latePayment.json?.data?.status, 'REFUNDED');
  check('late payment stores refund timestamp', Boolean(latePayment.json?.data?.refundedAt), true);

  const cancelledAppointmentAfter = await patientA('GET', `/api/appointments/${apptCancel._id}`);
  check('cancelled appointment is REFUNDED, never PAID', cancelledAppointmentAfter.json?.data?.paymentStatus, 'REFUNDED');
  check('cancelled appointment stays CANCELLED', cancelledAppointmentAfter.json?.data?.status, 'CANCELLED');

  /* -------------------------------------------------------- amount mismatch */
  section('Webhook amount / currency integrity');

  const tamperCheckout = await startCheckout(patientA, apptTamper._id);
  check('checkout for mismatch test -> 201', tamperCheckout.status, 201);
  const payTamper = tamperCheckout.json.data;

  const refundsBeforeTamper = mock.refunds.length;
  const tamperEvent = makeEvent(
    'checkout.session.completed',
    sessionObject({
      sessionId: payTamper.sessionId,
      paymentId: payTamper.paymentId,
      appointmentId: apptTamper._id,
      bookingRef: apptTamper.bookingRef,
      amountMinor: 100,
      currency: 'bdt',
      paymentIntent: pi('tamper'),
    }),
    'evt_test_tamper_1',
  );
  const tamperDelivery = await sendWebhook(tamperEvent);
  check('mismatched amount event acknowledged -> 200', tamperDelivery.status, 200);
  check('mismatched amount triggers automatic refund', mock.refunds.length - refundsBeforeTamper, 1);
  const tamperPayment = await getPayment(patientA, payTamper.paymentId);
  check('mismatched amount does NOT mark payment PAID', tamperPayment.json?.data?.status, 'REFUNDED');
  check('mismatched amount payment carries refund timestamp', Boolean(tamperPayment.json?.data?.refundedAt), true);
  const tamperAppointment = await patientA('GET', `/api/appointments/${apptTamper._id}`);
  check('mismatched amount does not mark appointment PAID', tamperAppointment.json?.data?.paymentStatus, 'REFUNDED');
  check('mismatched amount appointment amountPaid stays empty', tamperAppointment.json?.data?.amountPaid ?? null, null);

  const currencyCheckout = await startCheckout(patientA, apptCurrencyTamper._id);
  check('checkout for currency mismatch test -> 201', currencyCheckout.status, 201);
  const payCurrencyTamper = currencyCheckout.json.data;
  check('currency mismatch fixture session is BDT', [payCurrencyTamper.chargeCurrency, payCurrencyTamper.chargeAmountMinor], ['bdt', 150000]);
  const refundsBeforeCurrencyTamper = mock.refunds.length;
  const currencyTamperEvent = makeEvent(
    'checkout.session.completed',
    sessionObject({
      sessionId: payCurrencyTamper.sessionId,
      paymentId: payCurrencyTamper.paymentId,
      appointmentId: apptCurrencyTamper._id,
      bookingRef: apptCurrencyTamper.bookingRef,
      amountMinor: 150000,
      currency: 'usd',
      paymentIntent: pi('currency_tamper'),
    }),
    'evt_test_currency_tamper_1',
  );
  const currencyTamperDelivery = await sendWebhook(currencyTamperEvent);
  check('currency mismatch event acknowledged -> 200', currencyTamperDelivery.status, 200);
  check('currency mismatch triggers automatic refund', mock.refunds.length - refundsBeforeCurrencyTamper, 1);
  const currencyTamperPayment = await getPayment(patientA, payCurrencyTamper.paymentId);
  check('USD-reported completion never marks BDT payment PAID', currencyTamperPayment.json?.data?.status, 'REFUNDED');
  const currencyTamperAppointment = await patientA('GET', `/api/appointments/${apptCurrencyTamper._id}`);
  check('currency mismatch does not mark appointment PAID', currencyTamperAppointment.json?.data?.paymentStatus, 'REFUNDED');

  /* ---------------------------------------------------- async payment success */
  section('Delayed payment method (completed -> async_payment_succeeded)');

  const asyncCheckout = await startCheckout(patientA, apptAsync._id);
  check('checkout for async payment test -> 201', asyncCheckout.status, 201);
  const payAsync = asyncCheckout.json.data;

  const completedUnpaidEvent = makeEvent(
    'checkout.session.completed',
    sessionObject({
      sessionId: payAsync.sessionId,
      paymentId: payAsync.paymentId,
      appointmentId: apptAsync._id,
      bookingRef: apptAsync.bookingRef,
      amountMinor: 150000,
      paymentStatus: 'unpaid',
      paymentIntent: pi('async_success'),
    }),
    'evt_test_async_completed_unpaid',
  );
  await sendWebhook(completedUnpaidEvent);
  const stillPendingAsync = await getPayment(patientA, payAsync.paymentId);
  check('completed session with unpaid status stays PENDING', stillPendingAsync.json?.data?.status, 'PENDING');

  const asyncSucceededEvent = makeEvent(
    'checkout.session.async_payment_succeeded',
    sessionObject({
      sessionId: payAsync.sessionId,
      paymentId: payAsync.paymentId,
      appointmentId: apptAsync._id,
      bookingRef: apptAsync.bookingRef,
      amountMinor: 150000,
      paymentIntent: pi('async_success'),
    }),
    'evt_test_async_succeeded_1',
  );
  const asyncSucceededDelivery = await sendWebhook(asyncSucceededEvent);
  check('async_payment_succeeded processed -> 200', asyncSucceededDelivery.status, 200);
  const asyncPaid = await getPayment(patientA, payAsync.paymentId);
  check('async payment marked PAID', asyncPaid.json?.data?.status, 'PAID');

  /* ---------------------------------------------------------- refund webhook */
  section('Stripe refund webhook');

  const refundCheckout = await startCheckout(patientA, apptRefund._id);
  check('checkout for refund test -> 201', refundCheckout.status, 201);
  const payRefund = refundCheckout.json.data;
  const refundPaidEvent = makeEvent(
    'checkout.session.completed',
    sessionObject({
      sessionId: payRefund.sessionId,
      paymentId: payRefund.paymentId,
      appointmentId: apptRefund._id,
      bookingRef: apptRefund.bookingRef,
      amountMinor: 150000,
      paymentIntent: pi('refunded'),
    }),
    'evt_test_refund_paid_1',
  );
  await sendWebhook(refundPaidEvent);
  check('payment paid before refund', (await getPayment(patientA, payRefund.paymentId)).json?.data?.status, 'PAID');

  const chargeRefundedEvent = makeEvent(
    'charge.refunded',
    {
      id: `ch_test_refund_${RUN_ID}`,
      object: 'charge',
      payment_intent: pi('refunded'),
      amount: 150000,
      amount_refunded: 150000,
      refunded: true,
      currency: 'bdt',
    },
    'evt_test_charge_refunded_1',
  );
  const refundDelivery = await sendWebhook(chargeRefundedEvent);
  check('charge.refunded processed -> 200', refundDelivery.status, 200);
  const refundedPayment = await getPayment(patientA, payRefund.paymentId);
  check('payment marked REFUNDED', refundedPayment.json?.data?.status, 'REFUNDED');
  const refundedAppointment = await patientA('GET', `/api/appointments/${apptRefund._id}`);
  check('appointment paymentStatus REFUNDED', refundedAppointment.json?.data?.paymentStatus, 'REFUNDED');
  check('refunded appointment amountPaid cleared', refundedAppointment.json?.data?.amountPaid ?? null, null);

  /* --------------------------------------------------------------- analytics */
  section('Analytics & transaction audit use verified payments only');

  const doctorAnalytics = await doctor('GET', '/api/analytics/operator');
  check('operator analytics -> 200', doctorAnalytics.status, 200);
  // Paid: apptSuccess (1500) + apptInvalidSig (1500) + apptAsync (1500) = 4500 BDT.
  check('operator revenue equals verified paid total', doctorAnalytics.json?.data?.totals?.revenue, 4500);
  check('operator paymentAnalyticsAvailable is true', doctorAnalytics.json?.data?.paymentAnalyticsAvailable, true);
  const monthlyRevenue = (doctorAnalytics.json?.data?.months ?? []).reduce((sum, row) => sum + (row.revenue ?? 0), 0);
  check('monthly revenue matches verified total', monthlyRevenue, 4500);

  const platformAnalytics = await admin('GET', '/api/analytics/platform');
  check('platform analytics -> 200', platformAnalytics.status, 200);
  const allPaidForRevenue = await admin('GET', '/api/payments/admin?status=PAID&limit=50');
  const paidSum = (allPaidForRevenue.json?.data?.items ?? []).reduce((sum, item) => sum + item.amount, 0);
  check('platform revenue equals sum of verified PAID transactions', platformAnalytics.json?.data?.revenue, paidSum);
  check('platform revenue includes this run paid appointments', platformAnalytics.json?.data?.revenue >= 4500, true);
  check('platform paymentAnalyticsAvailable is true', platformAnalytics.json?.data?.paymentAnalyticsAvailable, true);

  const adminPaid = await admin('GET', '/api/payments/admin?status=PAID&limit=50');
  check('admin can filter transactions by PAID -> 200', adminPaid.status, 200);
  check('PAID audit list only contains paid rows', adminPaid.json?.data?.items?.every((item) => item.status === 'PAID'), true);
  check('paid transaction visible in admin audit', adminPaid.json?.data?.items?.some((item) => item._id === paySuccess.paymentId), true);

  const adminSearch = await admin('GET', `/api/payments/admin?q=${encodeURIComponent(apptSuccess.bookingRef)}`);
  check('admin transaction search by booking reference', adminSearch.json?.data?.items?.some((item) => item.bookingRef === apptSuccess.bookingRef), true);

  const adminRefunded = await admin('GET', '/api/payments/admin?status=REFUNDED&limit=50');
  check('refunded transactions distinguished from paid', adminRefunded.json?.data?.items?.every((item) => item.status === 'REFUNDED'), true);

  const historyPaidFilter = await patientA('GET', '/api/payments/me?status=FAILED&limit=50');
  check('patient can filter history by status', historyPaidFilter.status, 200);
  check('FAILED history rows are all failed', historyPaidFilter.json?.data?.items?.every((item) => item.status === 'FAILED'), true);

  /* -------------------------------------------------------------- JWT access */
  section('JWT authentication on payment endpoints');

  const tokenRes = await patientA('GET', '/api/auth/token');
  const token = tokenRes.json?.token;
  check('patient can mint a JWT', typeof token === 'string' && token.length > 20, true);

  const jwtHistory = await fetch(`${BASE}/api/payments/me`, {
    headers: { Authorization: `Bearer ${token}`, Origin: FRONTEND_ORIGIN },
  });
  check('bearer JWT authenticates payment history -> 200', jwtHistory.status, 200);

  const jwtOther = await fetch(`${BASE}/api/payments/${paySuccess.paymentId}`, {
    headers: { Authorization: `Bearer ${token}`, Origin: FRONTEND_ORIGIN },
  });
  check('bearer JWT reads own payment -> 200', jwtOther.status, 200);

  /* ------------------------------------------------------------------ report */
  console.log('\n================================');
  console.log(` PASSED: ${passed}    FAILED: ${failed}`);
  console.log('================================');

  if (failed > 0) {
    console.log('\n--- backend log tail ---');
    console.log(logs.join('').slice(-4000));
    process.exitCode = 1;
  }
} catch (error) {
  console.error('\nVERIFICATION SCRIPT ERROR:', error);
  console.error('\n--- backend log tail ---');
  console.error(logs.join('').slice(-4000));
  process.exitCode = 1;
} finally {
  if (backend && backend.exitCode === null) {
    backend.kill('SIGTERM');
    await sleep(400);
    if (backend.exitCode === null) backend.kill('SIGKILL');
  }
  if (mongoClient) {
    await mongoClient.db().dropDatabase().catch(() => undefined);
    await mongoClient.close().catch(() => undefined);
  }
  if (mockServer) mockServer.close();
}
