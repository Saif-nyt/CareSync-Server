#!/usr/bin/env node
/**
 * CareSync verification: doctor-scoped patient medical history + explicit
 * attendance check-in, run against the real Express API on an isolated test
 * database (never touches the production database).
 */

import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import dotenv from 'dotenv';
import { MongoClient } from 'mongodb';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const parsedEnv = dotenv.config({ path: path.join(root, '.env'), quiet: true }).parsed ?? {};

const PORT = 5110;
const BASE = `http://127.0.0.1:${PORT}`;
const ORIGIN = 'http://localhost:3000';
const TEST_DB = `caresync_history_attendance_verify_${Date.now()}`;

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

function futureSlotBody(offsetDays, startTime = '09:00', endTime = '09:30', fee = 1200) {
  const day = new Date();
  day.setUTCDate(day.getUTCDate() + offsetDays);
  const date = `${day.getUTCFullYear()}-${String(day.getUTCMonth() + 1).padStart(2, '0')}-${String(day.getUTCDate()).padStart(2, '0')}`;
  return { date, startTime, endTime, fee, mode: 'ONLINE' };
}

const logs = [];
let backend;
let mongoClient;

try {
  backend = await startBackend(logs);
  mongoClient = new MongoClient(TEST_URI);
  await mongoClient.connect();
  const mdb = mongoClient.db();

  const admin = client();
  const docA = client();
  const docB = client();
  const clinic = client();
  const patientA = client();
  const patientB = client();
  const guest = client();
  const anon = client();

  const adminEmail = parsedEnv.ADMIN_EMAIL || 'admin@caresync.com';
  const adminPassword = parsedEnv.ADMIN_PASSWORD;
  const adminLogin = await admin('POST', '/api/auth/sign-in/email', { email: adminEmail, password: adminPassword });
  check('admin signs in', adminLogin.status, 200);

  const stamp = `${Date.now()}${Math.floor(Math.random() * 1000)}`;

  async function signUp(c, name, email, providerType) {
    const res = await c('POST', '/api/auth/sign-up/email', {
      name, email, password: 'Password123', providerType,
    });
    if (res.status !== 200 && res.status !== 201) throw new Error(`signup failed for ${email}: ${res.text}`);
    return res.json.user;
  }

  async function makeDoctor(c, name, reg, email) {
    const user = await signUp(c, name, email, 'DOCTOR');
    const saved = await c('PUT', '/api/doctors/me/profile', {
      headline: 'Consultant Cardiologist',
      departmentSlug: 'cardiology',
      specialty: 'Cardiology',
      qualifications: ['MBBS', 'FCPS'],
      registrationNumber: reg,
      experienceYears: 10,
      consultationFee: 1200,
      bio: 'Experienced consultant providing thorough in-person and online consultations for adults with complex conditions.',
      city: 'Dhaka', area: 'Gulshan 2', modes: ['ONLINE', 'IN_PERSON'], languages: ['Bangla', 'English'],
    });
    if (saved.status !== 200) throw new Error(`doctor profile failed: ${saved.text}`);
    const verify = await admin('POST', `/api/admin/doctors/${saved.json.data._id}/verify`, {
      decision: 'VERIFIED', notes: 'Verified for history/attendance test',
    });
    if (verify.status !== 200) throw new Error(`doctor verify failed: ${verify.text}`);
    return { userId: user.id, doctorId: saved.json.data._id };
  }

  /* -------------------------------------------------------------- fixtures */
  section('Fixture setup');

  const dA = await makeDoctor(docA, 'Dr History One', `BMDC-H1-${stamp}`, `doc.history.a.${stamp}@example.com`);
  const dB = await makeDoctor(docB, 'Dr History Two', `BMDC-H2-${stamp}`, `doc.history.b.${stamp}@example.com`);
  check('two verified doctors created', [dA.doctorId.length > 0, dB.doctorId.length > 0], [true, true]);

  const clinicUser = await signUp(clinic, 'Verified Clinic Owner', `clinic.history.${stamp}@example.com`, 'CLINIC');
  const clinicSave = await clinic('PUT', '/api/clinics/me/profile', {
    name: 'History Test Clinic',
    description: 'A verified outpatient clinic used only for authorisation boundary testing in an isolated database.',
    address: 'House 1, Road 2, Gulshan 1', city: 'Dhaka', area: 'Gulshan 1',
    phone: '+8801711000222', email: `clinic.contact.${stamp}@example.com`, hours: 'Daily 9:00-21:00', facilities: ['ECG'],
  });
  check('clinic owner saves clinic profile', clinicSave.status, 200);
  const clinicVerify = await admin('POST', `/api/admin/clinics/${clinicSave.json.data._id}/verify`, {
    decision: 'VERIFIED', notes: 'Verified for authorisation boundary test',
  });
  check('clinic owner profile verified', clinicVerify.status, 200);

  const userA = await signUp(patientA, 'Amina History', `patient.history.a.${stamp}@example.com`, 'PATIENT');
  const userB = await signUp(patientB, 'Bashir History', `patient.history.b.${stamp}@example.com`, 'PATIENT');
  const patientC = client();
  const userC = await signUp(patientC, 'Chandni Pending', `patient.history.c.${stamp}@example.com`, 'PATIENT');
  check('three patients created', [userA.id.length > 0, userB.id.length > 0, userC.id.length > 0], [true, true, true]);

  // Patient A shares a medical profile and symptom log.
  const saveProfile = await patientA('PUT', '/api/records/me/profile', {
    bloodGroup: 'B+',
    allergies: ['Penicillin', 'Peanuts'],
    conditions: ['Hypertension'],
    medications: ['Amlodipine 5mg'],
    emergencyContact: '+8801700000000',
  });
  check('patient A saves medical profile', saveProfile.status, 200);
  const symptom1 = await patientA('POST', '/api/records/me/symptoms', {
    symptoms: 'Intermittent chest tightness', severity: 'MODERATE', notes: 'Started after climbing stairs',
  });
  const symptom2 = await patientA('POST', '/api/records/me/symptoms', {
    symptoms: 'Mild dizziness in the morning', severity: 'MILD',
  });
  check('patient A logs two symptoms', [symptom1.status, symptom2.status], [201, 201]);

  /* ------------------------------------------------- booking appointments */
  section('Appointment setup');

  async function createSlotAndBook(doctorClient, patientClient, dayOffset, reason) {
    const slot = await doctorClient('POST', '/api/slots', futureSlotBody(dayOffset));
    if (slot.status !== 201) throw new Error(`slot creation failed: ${slot.text}`);
    const booked = await patientClient('POST', '/api/appointments', {
      slotId: slot.json.data._id, mode: 'ONLINE', reason,
    });
    if (booked.status !== 201) throw new Error(`booking failed: ${booked.text}`);
    return booked.json.data;
  }

  const apptA = await createSlotAndBook(docA, patientA, 14, 'Cardiology review for chest discomfort');
  const apptB = await createSlotAndBook(docA, patientB, 15, 'Attendance check-in verification visit');
  const apptPending = await createSlotAndBook(docA, patientA, 16, 'Pending appointment attendance guard');
  const apptPendingPatientC = await createSlotAndBook(docA, patientC, 18, 'Pending-only patient history guard');

  check('appointment A starts PENDING', apptA.status, 'PENDING');
  check('patient C appointment remains PENDING', apptPendingPatientC.status, 'PENDING');
  const confirmA = await docA('PATCH', `/api/appointments/${apptA._id}/status`, { status: 'CONFIRMED' });
  check('doctor A confirms appointment A', confirmA.status, 200);
  const confirmB = await docA('PATCH', `/api/appointments/${apptB._id}/status`, { status: 'CONFIRMED' });
  check('doctor A confirms appointment B', confirmB.status, 200);

  /* -------------------------------------------- doctor medical history */
  section('Doctor-scoped patient medical history');

  const historyUrl = (patientId, query = '') =>
    `/api/records/doctor/patient/${encodeURIComponent(patientId)}/history${query}`;

  const historyUnauth = await anon('GET', historyUrl(userA.id));
  check('unauthenticated history request -> 401', historyUnauth.status, 401);

  const historyPatient = await patientA('GET', historyUrl(userA.id));
  check('patient cannot use doctor history endpoint -> 403', historyPatient.status, 403);

  const historyPatientOther = await patientB('GET', historyUrl(userA.id));
  check('another patient cannot read patient A history -> 403', historyPatientOther.status, 403);

  const historyClinic = await clinic('GET', historyUrl(userA.id));
  check('verified clinic operator denied doctor history -> 403', historyClinic.status, 403);

  const historyAdmin = await admin('GET', historyUrl(userA.id));
  check('admin denied doctor history endpoint (operator-only) -> 403', historyAdmin.status, 403);

  const historyPending = await docA('GET', historyUrl(userC.id));
  check('doctor blocked for patient whose only appointment is PENDING -> 404', historyPending.status, 404);

  const historyUnrelated = await docB('GET', historyUrl(userA.id));
  check('unrelated verified doctor denied -> 404', historyUnrelated.status, 404);

  const historySpoofDoctor = await docB('GET', historyUrl(userA.id, `?doctorId=${dA.userId}`));
  check('client-supplied doctorId is ignored for unrelated doctor -> 404', historySpoofDoctor.status, 404);

  const historySpoofPatient = await docB('GET', historyUrl(userB.id, `?patientId=${userA.id}`));
  check('client-supplied patientId is ignored for unrelated doctor -> 404', historySpoofPatient.status, 404);

  const historyUnknown = await docA('GET', historyUrl('missing-patient-id'));
  check('unknown patient reference -> 404', historyUnknown.status, 404);

  const historyOk = await docA('GET', historyUrl(userA.id));
  check('treating doctor with CONFIRMED appointment allowed -> 200', historyOk.status, 200);
  const profile = historyOk.json?.data?.profile;
  const symptoms = historyOk.json?.data?.symptoms ?? [];
  check('history returns shared medical profile fields', [
    profile?.bloodGroup,
    profile?.allergies,
    profile?.conditions,
    profile?.medications,
  ], ['B+', ['Penicillin', 'Peanuts'], ['Hypertension'], ['Amlodipine 5mg']]);
  check('history strips patient identifiers and emergency contact', [
    'userId' in (profile ?? {}),
    '_id' in (profile ?? {}),
    'emergencyContact' in (profile ?? {}),
    'patientName' in (historyOk.json?.data ?? {}),
    'email' in (historyOk.json?.data ?? {}),
  ], [false, false, false, false, false]);
  check('history returns both symptom entries with details', [
    symptoms.length,
    symptoms.some((s) => s.symptoms === 'Intermittent chest tightness' && s.severity === 'MODERATE' && s.notes === 'Started after climbing stairs'),
    symptoms.some((s) => s.symptoms === 'Mild dizziness in the morning' && s.severity === 'MILD'),
  ], [2, true, true]);
  check('symptom entries expose no owning patientId', symptoms.every((s) => !('patientId' in s)), true);

  const auditAfterHistory = await admin('GET', '/api/admin/audit-logs?limit=200');
  const historyAudits = (auditAfterHistory.json?.data?.items ?? []).filter(
    (entry) => entry.action === 'PATIENT_HISTORY_VIEWED' && entry.targetId === userA.id,
  );
  check('authorized history access is audit-logged once', [
    auditAfterHistory.status,
    historyAudits.length,
    historyAudits[0]?.actorId,
    historyAudits[0]?.meta?.appointmentId,
  ], [200, 1, dA.userId, apptA._id]);

  // Denied attempts must not write audit logs.
  const deniedAudits = (auditAfterHistory.json?.data?.items ?? []).filter(
    (entry) => entry.action === 'PATIENT_HISTORY_VIEWED' && entry.actorId === dB.userId,
  );
  check('denied history attempts do not create access audit entries', deniedAudits.length, 0);

  // History remains accessible during IN_PROGRESS and after COMPLETED.
  await docA('PATCH', `/api/appointments/${apptA._id}/status`, { status: 'IN_PROGRESS' });
  check('treating doctor history allowed during IN_PROGRESS', (await docA('GET', historyUrl(userA.id))).status, 200);
  await docA('PATCH', `/api/appointments/${apptA._id}/status`, { status: 'COMPLETED' });
  check('treating doctor history allowed after COMPLETED', (await docA('GET', historyUrl(userA.id))).status, 200);

  // Existing patient endpoints are unchanged.
  section('Existing patient endpoints unchanged');
  const myProfile = await patientA('GET', '/api/records/me/profile');
  check('patient still reads own medical profile', [myProfile.status, myProfile.json?.data?.bloodGroup, myProfile.json?.data?.emergencyContact], [200, 'B+', '+8801700000000']);
  const mySymptoms = await patientA('GET', '/api/records/me/symptoms');
  check('patient still reads own symptom log', [mySymptoms.status, mySymptoms.json?.data?.items?.length], [200, 2]);
  const apptRecordsForDoctor = await docA('GET', `/api/records/appointment/${apptA._id}`);
  check('treating doctor still reads appointment records', apptRecordsForDoctor.status, 200);
  const apptRecordsOtherPatient = await patientB('GET', `/api/records/appointment/${apptA._id}`);
  check('another patient still cannot read appointment records -> 404', apptRecordsOtherPatient.status, 404);

  /* ------------------------------------------------- explicit attendance */
  section('Explicit idempotent attendance');

  const attendanceUrl = (id) => `/api/appointments/${id}/attendance`;

  const attendanceUnauth = await anon('POST', attendanceUrl(apptB._id));
  check('unauthenticated attendance request -> 401', attendanceUnauth.status, 401);
  const attendancePatient = await patientB('POST', attendanceUrl(apptB._id));
  check('patient cannot mark attendance -> 403', attendancePatient.status, 403);
  const attendanceClinic = await clinic('POST', attendanceUrl(apptB._id));
  check('clinic operator cannot mark attendance -> 403', attendanceClinic.status, 403);
  const attendanceAdmin = await admin('POST', attendanceUrl(apptB._id));
  check('admin cannot mark attendance through practitioner action -> 403', attendanceAdmin.status, 403);
  const attendanceOtherDoctor = await docB('POST', attendanceUrl(apptB._id));
  check('unrelated doctor cannot mark attendance -> 403', attendanceOtherDoctor.status, 403);

  const afterDenied = await mdb.collection('appointments').findOne({ _id: apptB._id });
  check('denied attendance calls do not write attendanceMarkedAt', afterDenied?.attendanceMarkedAt ?? null, null);

  const attendancePending = await docA('POST', attendanceUrl(apptPending._id));
  check('attendance cannot be marked on PENDING appointment -> 409', attendancePending.status, 409);
  const pendingAfter = await mdb.collection('appointments').findOne({ _id: apptPending._id });
  check('PENDING appointment remains unmarked after conflict', pendingAfter?.attendanceMarkedAt ?? null, null);

  const attendanceUnknown = await docA('POST', attendanceUrl('missing-appointment-id'));
  check('attendance on unknown appointment -> 404', attendanceUnknown.status, 404);

  const beforeMark = Date.now();
  const markFirst = await docA('POST', attendanceUrl(apptB._id));
  const afterMark = Date.now();
  const firstMarkedAt = markFirst.json?.data?.attendanceMarkedAt;
  check('treating doctor marks attendance -> 200', markFirst.status, 200);
  check('explicit attendance records correct timestamp', [
    typeof firstMarkedAt,
    Date.parse(firstMarkedAt) >= beforeMark - 1000 && Date.parse(firstMarkedAt) <= afterMark + 1000,
  ], ['string', true]);
  check('attendance does not change CONFIRMED status', markFirst.json?.data?.status, 'CONFIRMED');
  check('attendance returns same appointment id', markFirst.json?.data?._id, apptB._id);

  await sleep(50);
  const markRepeat = await docA('POST', attendanceUrl(apptB._id));
  check('repeat attendance call succeeds idempotently -> 200', markRepeat.status, 200);
  check('repeat call returns original timestamp', markRepeat.json?.data?.attendanceMarkedAt, firstMarkedAt);
  check('repeat call keeps status CONFIRMED', markRepeat.json?.data?.status, 'CONFIRMED');

  const attendAudit = await admin('GET', '/api/admin/audit-logs?limit=200');
  const attendanceAudits = (attendAudit.json?.data?.items ?? []).filter(
    (entry) => entry.action === 'APPOINTMENT_ATTENDANCE_MARKED' && entry.targetId === apptB._id,
  );
  check('attendance audit entry written exactly once', [
    attendanceAudits.length,
    attendanceAudits[0]?.actorId,
    attendanceAudits[0]?.targetType,
  ], [1, dA.userId, 'APPOINTMENT']);

  // Existing lifecycle still works and preserves the explicit timestamp.
  const startConsult = await docA('PATCH', `/api/appointments/${apptB._id}/status`, { status: 'IN_PROGRESS' });
  check('CONFIRMED -> IN_PROGRESS still works', [startConsult.status, startConsult.json?.data?.status], [200, 'IN_PROGRESS']);
  check('IN_PROGRESS preserves explicit attendance timestamp', startConsult.json?.data?.attendanceMarkedAt, firstMarkedAt);
  const completeConsult = await docA('PATCH', `/api/appointments/${apptB._id}/status`, { status: 'COMPLETED' });
  check('IN_PROGRESS -> COMPLETED still works', [completeConsult.status, completeConsult.json?.data?.status], [200, 'COMPLETED']);
  check('COMPLETED keeps explicit attendance timestamp', completeConsult.json?.data?.attendanceMarkedAt, firstMarkedAt);

  const attendAuditAfterComplete = await admin('GET', '/api/admin/audit-logs?limit=200');
  const attendanceAuditsAfterComplete = (attendAuditAfterComplete.json?.data?.items ?? []).filter(
    (entry) => entry.action === 'APPOINTMENT_ATTENDANCE_MARKED' && entry.targetId === apptB._id,
  );
  check('no duplicate attendance audit entry after lifecycle transitions', attendanceAuditsAfterComplete.length, 1);

  // Transitioning to IN_PROGRESS without explicit check-in still fills attendance.
  const apptAuto = await createSlotAndBook(docA, patientA, 17, 'Implicit attendance preservation check');
  await docA('PATCH', `/api/appointments/${apptAuto._id}/status`, { status: 'CONFIRMED' });
  const autoStart = await docA('PATCH', `/api/appointments/${apptAuto._id}/status`, { status: 'IN_PROGRESS' });
  check('starting consultation without explicit check-in still sets attendance', [
    autoStart.status,
    typeof autoStart.json?.data?.attendanceMarkedAt,
  ], [200, 'string']);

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
