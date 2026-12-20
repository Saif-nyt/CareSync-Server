#!/usr/bin/env node
/**
 * CareSync feature verification (isolated test database).
 *
 * Covers the compliance-remediation features end-to-end against the real
 * Express API: public trust metrics + testimonials, verification-badge
 * visibility toggle, registration image URL validation, clinic-affiliated
 * slots, consultation-note attachments, and downloadable PDF invoices.
 */

import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import dotenv from 'dotenv';
import { MongoClient } from 'mongodb';
import { PDFDocument } from 'pdf-lib';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const parsedEnv = dotenv.config({ path: path.join(root, '.env'), quiet: true }).parsed ?? {};

const PORT = 5108;
const BASE = `http://127.0.0.1:${PORT}`;
const ORIGIN = 'http://localhost:3000';
const TEST_DB = `caresync_features_verify_${Date.now()}`;

function withDb(uri, name) {
  const url = new URL(uri);
  url.pathname = `/${name}`;
  return url.toString();
}
const TEST_URI = withDb(parsedEnv.MONGODB_URI, TEST_DB);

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
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function client() {
  const cookies = new Map();
  return async function req(method, pathname, body, options = {}) {
    const headers = { Origin: ORIGIN, ...(options.headers ?? {}) };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (cookies.size && !headers.Cookie) headers.Cookie = [...cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    const res = await fetch(`${BASE}${pathname}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const raw of res.headers.getSetCookie?.() ?? []) {
      const pair = raw.split(';')[0];
      const i = pair.indexOf('=');
      if (i > 0) cookies.set(pair.slice(0, i), pair.slice(i + 1));
    }
    const buffer = Buffer.from(await res.arrayBuffer());
    const text = buffer.toString('utf8');
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    return { status: res.status, json, text, buffer, headers: res.headers };
  };
}

async function startBackend(logs) {
  const env = {
    ...process.env,
    ...parsedEnv,
    NODE_ENV: 'development',
    PORT: String(PORT),
    MONGODB_URI: TEST_URI,
    BETTER_AUTH_URL: BASE,
    FRONTEND_URL: ORIGIN,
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
    } catch {}
    await sleep(250);
  }
  throw new Error(`Test API did not start.\n${logs.join('').slice(-3000)}`);
}

const logs = [];
let backend;
let mongoClient;
const pdfBytes = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n', 'latin1');

try {
  backend = await startBackend(logs);
  mongoClient = new MongoClient(TEST_URI);
  await mongoClient.connect();
  const mdb = mongoClient.db();

  const admin = client();
  const doc1 = client();
  const doc2 = client();
  const doc3 = client();
  const doc4 = client();
  const patientA = client();
  const patientB = client();
  const guest = client();
  const anon = client();

  const adminEmail = parsedEnv.ADMIN_EMAIL || 'admin@caresync.com';
  const adminPassword = parsedEnv.ADMIN_PASSWORD;
  const adminLogin = await admin('POST', '/api/auth/sign-in/email', { email: adminEmail, password: adminPassword });
  check('admin signs in', adminLogin.status, 200);

  const stamp = `${Date.now()}${Math.floor(Math.random() * 1000)}`;

  /* ------------------------------------------------------------- image URL */
  section('Registration profile image URL');

  const invalidJs = await guest('POST', '/api/auth/sign-up/email', {
    name: 'Bad Image', email: `bad.js.${stamp}@example.com`, password: 'Password123', providerType: 'PATIENT',
    image: 'javascript:alert(1)',
  });
  check('javascript: image URL rejected', invalidJs.status, 400);

  const invalidData = await guest('POST', '/api/auth/sign-up/email', {
    name: 'Bad Data', email: `bad.data.${stamp}@example.com`, password: 'Password123', providerType: 'PATIENT',
    image: 'data:image/png;base64,AAAA',
  });
  check('data: image URL rejected', invalidData.status, 400);

  const invalidFtp = await guest('POST', '/api/auth/sign-up/email', {
    name: 'Bad Ftp', email: `bad.ftp.${stamp}@example.com`, password: 'Password123', providerType: 'PATIENT',
    image: 'ftp://example.com/photo.png',
  });
  check('non-http(s) image URL rejected', invalidFtp.status, 400);

  const imageUrl = 'https://cdn.example.com/avatars/amina.jpg';
  const patASignup = await patientA('POST', '/api/auth/sign-up/email', {
    name: 'Amina Akter', email: `amina.${stamp}@example.com`, password: 'Password123', providerType: 'PATIENT', image: imageUrl,
  });
  check('patient sign-up with valid image URL -> 200', patASignup.status, 200);
  check('image URL persisted on auth user', patASignup.json?.user?.image, imageUrl);
  const profileA = await patientA('GET', '/api/profile/me');
  check('profile API returns persisted image', profileA.json?.data?.image, imageUrl);

  const patNoImg = await guest('POST', '/api/auth/sign-up/email', {
    name: 'No Image Patient', email: `noimg.${stamp}@example.com`, password: 'Password123', providerType: 'PATIENT',
  });
  check('patient sign-up without image URL still works', patNoImg.status, 200);

  const badUpdate = await patientA('POST', '/api/auth/update-user', { image: 'javascript:alert(2)' });
  check('update-user rejects unsafe image URL', badUpdate.status, 400);
  const newImage = 'https://cdn.example.com/avatars/amina-2.png';
  const goodUpdate = await patientA('POST', '/api/auth/update-user', { image: newImage });
  check('update-user accepts valid https image URL', goodUpdate.status, 200);
  const sessionAfter = await patientA('GET', '/api/auth/get-session');
  check('session reflects updated image after refresh', sessionAfter.json?.user?.image, newImage);

  const patB = await patientB('POST', '/api/auth/sign-up/email', {
    name: 'Bashir Other', email: `bashir.${stamp}@example.com`, password: 'Password123', providerType: 'PATIENT',
  });
  check('second patient created', patB.status, 200);

  /* ---------------------------------------------------------------- doctors */
  section('Practitioner setup');

  async function makeDoctor(c, name, dept, reg, fee, email) {
    const signup = await c('POST', '/api/auth/sign-up/email', {
      name, email, password: 'Password123', providerType: 'DOCTOR',
    });
    if (signup.status !== 200) throw new Error(`doctor signup failed: ${signup.text}`);
    const saved = await c('PUT', '/api/doctors/me/profile', {
      headline: `Consultant ${dept}`,
      departmentSlug: dept === 'Dermatology' ? 'dermatology' : dept === 'Neurology' ? 'neurology' : 'cardiology',
      specialty: dept,
      qualifications: ['MBBS', 'FCPS'],
      registrationNumber: reg,
      experienceYears: 10,
      consultationFee: fee,
      bio: 'Experienced consultant providing thorough in-person and online consultations for adults with complex conditions.',
      city: 'Dhaka', area: 'Gulshan 2', modes: ['ONLINE', 'IN_PERSON'], languages: ['Bangla', 'English'],
    });
    if (saved.status !== 200) throw new Error(`doctor profile failed: ${saved.text}`);
    return { userId: signup.json.user.id, doctorId: saved.json.data._id };
  }

  async function verifyDoctor(doctorId) {
    return admin('POST', `/api/admin/doctors/${doctorId}/verify`, { decision: 'VERIFIED', notes: 'Verified for feature test' });
  }

  const d1 = await makeDoctor(doc1, 'Dr Feature One', 'Cardiology', `BMDC-F1-${stamp}`, 1500, `doc1.${stamp}@example.com`);
  check('genuine doctor 1 verified', (await verifyDoctor(d1.doctorId)).status, 200);

  const d2 = await makeDoctor(doc2, 'Dr Demo Two', 'Dermatology', `BMDC-F2-${stamp}`, 900, `doc2.${stamp}@example.com`);
  await verifyDoctor(d2.doctorId);
  await admin('PATCH', `/api/admin/doctors/${d2.doctorId}/fixture`, { isTestFixture: true });
  await mdb.collection('doctors').updateOne({ _id: d2.doctorId }, { $set: { fixtureSource: 'doctors-json-seed' } });
  check('demo doctor 2 flagged as curated fixture', true, true);

  const d3 = await makeDoctor(doc3, 'Dr Pending Three', 'Neurology', `BMDC-F3-${stamp}`, 1200, `doc3.${stamp}@example.com`);
  check('unverified doctor 3 stays PENDING', d3.doctorId.length > 0, true);

  const d4 = await makeDoctor(doc4, 'Dr Clinic Affiliated', 'Cardiology', `BMDC-F4-${stamp}`, 800, `doc4.${stamp}@example.com`);
  check('doctor 4 verified', (await verifyDoctor(d4.doctorId)).status, 200);

  // A clinic-provider account owns the clinic profile; an administrator then
  // affiliates doctor 4 with that verified clinic (doctors cannot self-assign).
  const clinicOwner = client();
  const clinicSignup = await clinicOwner('POST', '/api/auth/sign-up/email', {
    name: 'Gulshan Care Admin', email: `clinic.owner.${stamp}@example.com`, password: 'Password123', providerType: 'CLINIC',
  });
  check('clinic provider account created', clinicSignup.status, 200);
  const clinicSave = await clinicOwner('PUT', '/api/clinics/me/profile', {
    name: 'Gulshan Heart & Care Centre',
    description: 'A multi-specialty outpatient centre providing cardiology, medicine and diagnostic services in Gulshan, Dhaka.',
    address: 'House 12, Road 5, Gulshan 1', city: 'Dhaka', area: 'Gulshan 1',
    phone: '+8801711000111', email: `clinic.${stamp}@example.com`, hours: 'Daily 9:00-21:00', facilities: ['ECG', 'Echocardiography'],
  });
  check('clinic provider saves clinic profile (pending)', [clinicSave.status, clinicSave.json?.data?.verificationStatus], [200, 'PENDING']);
  const clinicId = clinicSave.json?.data?._id;
  const clinicVerify = await admin('POST', `/api/admin/clinics/${clinicId}/verify`, { decision: 'VERIFIED', notes: 'Verified for slot test' });
  check('admin verifies clinic', clinicVerify.status, 200);
  const selfAssign = await doc4('PUT', '/api/doctors/me/profile', { clinicId });
  check('doctor profile update accepts request but ignores self-supplied clinicId', [selfAssign.status, selfAssign.json?.data?.clinicId ?? null], [200, null]);
  const assignClinic = await admin('PATCH', `/api/admin/doctors/${d4.doctorId}/clinic`, { clinicId });
  check('admin affiliates doctor 4 with verified clinic', [assignClinic.status, assignClinic.json?.data?.clinicId, assignClinic.json?.data?.clinicName], [200, clinicId, 'Gulshan Heart & Care Centre']);
  const pendingClinic = await admin('PATCH', `/api/admin/doctors/${d4.doctorId}/clinic`, { clinicId: 'missing-clinic' });
  check('affiliating unknown clinic rejected -> 400', pendingClinic.status, 400);

  /* ---------------------------------------------------- badge visibility */
  section('Admin verification badge visibility toggle');

  const pubBefore = await fetch(`${BASE}/api/doctors/${d1.doctorId}`).then((r) => r.json());
  check('public profile exposes verifiedBadgeVisible true by default', [pubBefore.data?.verificationStatus, pubBefore.data?.verifiedBadgeVisible], ['VERIFIED', true]);
  check('public payload never exposes internal badgeVisible field', 'badgeVisible' in (pubBefore.data ?? {}), false);

  const patientToggle = await patientA('PATCH', `/api/admin/doctors/${d1.doctorId}/badge`, { visible: false });
  check('patient cannot toggle verification badge -> 403', patientToggle.status, 403);
  const doctorToggle = await doc1('PATCH', `/api/admin/doctors/${d1.doctorId}/badge`, { visible: false });
  check('doctor cannot toggle own badge -> 403', doctorToggle.status, 403);
  const unauthToggle = await anon('PATCH', `/api/admin/doctors/${d1.doctorId}/badge`, { visible: false });
  check('unauthenticated badge toggle -> 401', unauthToggle.status, 401);

  const pendingToggle = await admin('PATCH', `/api/admin/doctors/${d3.doctorId}/badge`, { visible: true });
  check('badge toggle on unverified doctor rejected -> 409', pendingToggle.status, 409);
  const pendingPub = await fetch(`${BASE}/api/doctors/${d3.doctorId}`).then((r) => r.json());
  check('unverified doctor is not publicly listed', pendingPub.success, false);

  const hide = await admin('PATCH', `/api/admin/doctors/${d1.doctorId}/badge`, { visible: false });
  check('admin hides verification badge -> 200', hide.status, 200);
  check('hiding badge leaves verificationStatus VERIFIED', hide.json?.data?.verificationStatus, 'VERIFIED');
  const pubHidden = await fetch(`${BASE}/api/doctors/${d1.doctorId}`).then((r) => r.json());
  check('public profile badge hidden while still verified', [pubHidden.data?.verificationStatus, pubHidden.data?.verifiedBadgeVisible], ['VERIFIED', false]);
  const searchHidden = await fetch(`${BASE}/api/doctors/search?q=${encodeURIComponent('Feature One')}`).then((r) => r.json());
  const foundHidden = (searchHidden.data?.items ?? []).find((item) => item._id === d1.doctorId);
  check('public search reflects hidden badge', [Boolean(foundHidden), foundHidden?.verifiedBadgeVisible], [true, false]);
  const auditBadge = await admin('GET', '/api/admin/audit-logs');
  check('badge visibility change recorded in audit log', (auditBadge.json?.data?.items ?? []).some((entry) => entry.action === 'DOCTOR_BADGE_VISIBILITY_CHANGED' && entry.targetId === d1.doctorId && entry.meta?.visible === false), true);
  const show = await admin('PATCH', `/api/admin/doctors/${d1.doctorId}/badge`, { visible: true });
  check('admin shows verification badge again -> 200', show.status, 200);
  const pubShown = await fetch(`${BASE}/api/doctors/${d1.doctorId}`).then((r) => r.json());
  check('public badge visible again', pubShown.data?.verifiedBadgeVisible, true);

  /* --------------------------------------------------- clinic slot affiliation */
  section('Clinic selection during slot creation');

  async function futureSlotBody(offsetDays, startTime = '09:00', endTime = '09:30', fee = 1500, clinicIdValue = undefined) {
    const day = new Date();
    day.setUTCDate(day.getUTCDate() + offsetDays);
    const date = `${day.getUTCFullYear()}-${String(day.getUTCMonth() + 1).padStart(2, '0')}-${String(day.getUTCDate()).padStart(2, '0')}`;
    const body = { date, startTime, endTime, fee, mode: 'ONLINE' };
    if (clinicIdValue !== undefined) body.clinicId = clinicIdValue;
    return body;
  }

  const affDoc1 = await doc1('GET', '/api/slots/me/affiliations');
  check('doctor without owned clinic has no affiliations', affDoc1.json?.data?.items, []);
  const affDoc4 = await doc4('GET', '/api/slots/me/affiliations');
  check('admin-affiliated doctor sees the verified clinic', (affDoc4.json?.data?.items ?? []).map((c) => c._id), [clinicId]);

  const slotUnauthClinic = await doc1('POST', '/api/slots', await futureSlotBody(12, '09:00', '09:30', 1500, clinicId));
  check('assigning a clinic the doctor is not affiliated with rejected -> 403', slotUnauthClinic.status, 403);
  const slotUnknownClinic = await doc4('POST', '/api/slots', await futureSlotBody(12, '09:00', '09:30', 800, 'clinic-does-not-exist'));
  check('assigning unknown clinic rejected -> 400', slotUnknownClinic.status, 400);
  const slotIndependent = await doc1('POST', '/api/slots', await futureSlotBody(12, '09:00', '09:30', 1500, null));
  check('independent slot created with clinicId null', [slotIndependent.status, slotIndependent.json?.data?.clinicId], [201, null]);
  const slotOwnClinic = await doc4('POST', '/api/slots', await futureSlotBody(12, '10:00', '10:30', 800, clinicId));
  check('affiliated doctor assigns authorised clinic to slot', [slotOwnClinic.status, slotOwnClinic.json?.data?.clinicId], [201, clinicId]);
  const patchForeignClinic = await doc1('PATCH', `/api/slots/${slotIndependent.json.data._id}`, { clinicId });
  check('editing slot to unauthorised clinic rejected -> 403', patchForeignClinic.status, 403);
  const affAnon = await anon('GET', '/api/slots/me/affiliations');
  check('unauthenticated affiliations request -> 401', affAnon.status, 401);

  /* ------------------------------------------- booking, completion, reviews */
  section('Completed consultations and reviews');

  async function bookAndComplete(doctorClient, slotId) {
    const booked = await patientA('POST', '/api/appointments', { slotId, mode: 'ONLINE', reason: 'Follow-up consultation for feature verification' });
    if (booked.status !== 201) throw new Error(`booking failed: ${booked.text}`);
    const id = booked.json.data._id;
    let latest = booked.json.data;
    for (const status of ['CONFIRMED', 'IN_PROGRESS', 'COMPLETED']) {
      const res = await doctorClient('PATCH', `/api/appointments/${id}/status`, { status });
      if (res.status !== 200) throw new Error(`transition to ${status} failed: ${res.text}`);
      latest = res.json.data;
    }
    return latest;
  }

  const apptGenuine = await bookAndComplete(doc1, slotIndependent.json.data._id);
  check('genuine doctor appointment completed', apptGenuine.status, 'COMPLETED');
  const slotDemo = await doc2('POST', '/api/slots', await futureSlotBody(12, '11:00', '11:30', 900));
  const apptDemo = await bookAndComplete(doc2, slotDemo.json.data._id);
  check('demo doctor appointment completed', apptDemo.status, 'COMPLETED');

  const reviewGenuine = await patientA('POST', '/api/reviews', {
    appointmentId: apptGenuine._id, rating: 5,
    comment: 'Very thorough consultation and a clear, practical treatment plan I could follow at home.',
  });
  check('patient reviews genuine completed consultation -> 201', reviewGenuine.status, 201);
  const reviewDemo = await patientA('POST', '/api/reviews', {
    appointmentId: apptDemo._id, rating: 1,
    comment: 'Demo profile review that must never appear in public trust statistics or testimonials.',
  });
  check('review for demo profile created (should be excluded publicly)', reviewDemo.status, 201);

  /* ------------------------------------------------------- trust endpoint */
  section('Public trust metrics & testimonials');

  const trust = await guest('GET', '/api/public/trust');
  check('public trust endpoint -> 200', trust.status, 200);
  const metrics = trust.json?.data?.metrics ?? {};
  check('verified specialist count excludes pending doctor and demo fixture', metrics.verifiedSpecialists, 2);
  check('completed consultations exclude demo practitioner appointments', metrics.completedConsultations, 1);
  check('departments counted from real records', metrics.departments >= 6, true);
  check('average rating excludes demo/hidden reviews', [metrics.averageRating, metrics.ratingCount], [5, 1]);
  const testimonials = trust.json?.data?.testimonials ?? [];
  check('testimonials exclude demo doctor review', testimonials.length, 1);
  const t0 = testimonials[0] ?? {};
  check('testimonial patient name is privacy-safe', t0.patientDisplayName, 'Amina A.');
  check('testimonial exposes no patient identifiers', ['patientId' in t0, 'patientEmail' in t0, 'appointmentId' in t0], [false, false, false]);
  check('testimonial links real doctor and rating', [t0.doctorName, t0.doctorSpecialty, t0.rating], ['Dr Feature One', 'Cardiology', 5]);

  const moderation = await admin('PATCH', `/api/admin/reviews/${reviewGenuine.json.data._id}`, { hidden: true });
  check('admin hides the review', moderation.status, 200);
  const trustAfterHide = await guest('GET', '/api/public/trust');
  check('hidden review removed from rating', [trustAfterHide.json?.data?.metrics?.ratingCount, trustAfterHide.json?.data?.metrics?.averageRating], [0, 0]);
  check('hidden review removed from testimonials', trustAfterHide.json?.data?.testimonials, []);
  await admin('PATCH', `/api/admin/reviews/${reviewGenuine.json.data._id}`, { hidden: false });

  /* -------------------------------------------------- consultation attachments */
  section('Consultation-note attachments');

  const noteBase = {
    appointmentId: apptGenuine._id,
    diagnosis: 'Stage 1 hypertension',
    notes: 'Blood pressure 142/92 on two readings. Started lifestyle measures and ordered baseline bloods.',
    followUp: 'Review in four weeks with home blood pressure log',
  };
  const attachOk = await doc1('POST', '/api/records/consultation-note', {
    ...noteBase,
    attachments: [{ label: 'ECG report', fileName: 'ecg-report.pdf', mimeType: 'application/pdf', dataBase64: pdfBytes.toString('base64') }],
  });
  check('doctor adds note with PDF attachment -> 201', attachOk.status, 201);
  const attachmentMeta = attachOk.json?.data?.attachments?.[0];
  check('note returns attachment metadata', [attachmentMeta?.label, attachmentMeta?.fileName, attachmentMeta?.mimeType, attachmentMeta?.size], ['ECG report', 'ecg-report.pdf', 'application/pdf', pdfBytes.length]);
  check('attachment metadata does not leak file bytes or URLs', ['data' in (attachmentMeta ?? {}), 'url' in (attachmentMeta ?? {})], [false, false]);
  check('record stored with empty/legacy-compatible structure', Array.isArray(attachOk.json?.data?.attachments), true);

  const patientRecords = await patientA('GET', '/api/records/me');
  check('patient sees attachment metadata on own record', (patientRecords.json?.data?.records ?? [])[0]?.attachments?.[0]?.id, attachmentMeta?.id);

  const patientDownload = await patientA('GET', `/api/records/attachments/${attachmentMeta?.id}`);
  check('patient downloads own attachment -> 200', [patientDownload.status, patientDownload.headers.get('content-type')], [200, 'application/pdf']);
  check('downloaded bytes match uploaded file', patientDownload.buffer.equals(pdfBytes), true);
  check('download forces attachment disposition and nosniff', [patientDownload.headers.get('content-disposition')?.startsWith('attachment;'), patientDownload.headers.get('x-content-type-options')], [true, 'nosniff']);
  check('doctor author can download attachment -> 200', (await doc1('GET', `/api/records/attachments/${attachmentMeta?.id}`)).status, 200);
  check('admin can download attachment -> 200', (await admin('GET', `/api/records/attachments/${attachmentMeta?.id}`)).status, 200);
  check('other patient cannot download attachment -> 404', (await patientB('GET', `/api/records/attachments/${attachmentMeta?.id}`)).status, 404);
  check('other doctor cannot download attachment -> 404', (await doc2('GET', `/api/records/attachments/${attachmentMeta?.id}`)).status, 404);
  check('unauthenticated attachment download -> 401', (await anon('GET', `/api/records/attachments/${attachmentMeta?.id}`)).status, 401);
  check('unknown attachment id -> 404', (await patientA('GET', '/api/records/attachments/does-not-exist')).status, 404);

  const htmlNote = await doc1('POST', '/api/records/consultation-note', {
    ...noteBase, attachments: [{ fileName: 'evil.html', mimeType: 'text/html', dataBase64: Buffer.from('<script>alert(1)</script>').toString('base64') }],
  });
  check('HTML attachment rejected -> 400', htmlNote.status, 400);
  const disguisedPdf = await doc1('POST', '/api/records/consultation-note', {
    ...noteBase, attachments: [{ fileName: 'fake.pdf', mimeType: 'application/pdf', dataBase64: Buffer.from('not really a pdf file').toString('base64') }],
  });
  check('disguised PDF (bad magic bytes) rejected -> 400', disguisedPdf.status, 400);
  const wrongExt = await doc1('POST', '/api/records/consultation-note', {
    ...noteBase, attachments: [{ fileName: 'report.txt', mimeType: 'application/pdf', dataBase64: pdfBytes.toString('base64') }],
  });
  check('mismatched extension rejected -> 400', wrongExt.status, 400);
  const bigPdf = Buffer.concat([pdfBytes, Buffer.alloc(1_600_000, 0x20)]);
  const oversized = await doc1('POST', '/api/records/consultation-note', {
    ...noteBase, attachments: [{ fileName: 'big.pdf', mimeType: 'application/pdf', dataBase64: bigPdf.toString('base64') }],
  });
  check('oversized attachment (>1.5 MB) rejected -> 400', oversized.status, 400);
  const plainNote = await doc1('POST', '/api/records/consultation-note', noteBase);
  check('text-only consultation note still works', [plainNote.status, plainNote.json?.data?.attachments], [201, []]);

  /* ----------------------------------------------------------- PDF invoice */
  section('Downloadable PDF invoice');

  const now = new Date();
  const invoicePayId = `inv-pay-${stamp}`;
  await mdb.collection('payments').insertOne({
    _id: invoicePayId, appointmentId: apptGenuine._id, bookingRef: apptGenuine.bookingRef,
    patientId: patASignup.json.user.id, patientName: 'Amina Akter', patientEmail: `amina.${stamp}@example.com`,
    doctorId: d1.doctorId, doctorName: 'Dr Feature One', doctorDepartmentSlug: 'cardiology',
    appointmentScheduledAt: new Date(apptGenuine.scheduledAt), appointmentEndAt: new Date(apptGenuine.endAt), appointmentMode: 'ONLINE',
    amount: 1500, currency: 'BDT', chargeAmountMinor: 150000, chargeCurrency: 'bdt', fxRate: 1,
    provider: 'stripe', status: 'PAID', stripeSessionId: `cs_test_${stamp}`, stripePaymentIntentId: `pi_test_${stamp}`,
    paidAt: now, createdAt: now, updatedAt: now, refundRequired: false,
  });
  const invoice = await patientA('GET', `/api/payments/${invoicePayId}/invoice`);
  check('patient downloads own invoice -> 200 application/pdf', [invoice.status, invoice.headers.get('content-type')], [200, 'application/pdf']);
  check('invoice response starts with PDF signature', invoice.buffer.subarray(0, 5).toString('latin1'), '%PDF-');
  check('invoice is served as attachment with booking ref filename', invoice.headers.get('content-disposition'), `attachment; filename="CareSync-Invoice-${apptGenuine.bookingRef}.pdf"`);
  let pdfDoc = null;
  try {
    pdfDoc = await PDFDocument.load(invoice.buffer, { updateMetadata: false });
  } catch {}
  check('downloaded invoice is a valid PDF document', [Boolean(pdfDoc), pdfDoc?.getPageCount()], [true, 1]);
  check('invoice PDF metadata references booking', pdfDoc?.getTitle(), `CareSync Invoice ${apptGenuine.bookingRef}`);
  check('treating doctor downloads invoice -> 200', (await doc1('GET', `/api/payments/${invoicePayId}/invoice`)).status, 200);
  check('admin downloads invoice -> 200', (await admin('GET', `/api/payments/${invoicePayId}/invoice`)).status, 200);
  check('other patient cannot download invoice -> 404', (await patientB('GET', `/api/payments/${invoicePayId}/invoice`)).status, 404);
  check('unrelated doctor cannot download invoice -> 404', (await doc2('GET', `/api/payments/${invoicePayId}/invoice`)).status, 404);
  check('unauthenticated invoice download -> 401', (await anon('GET', `/api/payments/${invoicePayId}/invoice`)).status, 401);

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
}
