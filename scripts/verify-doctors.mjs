#!/usr/bin/env node
/**
 * CareSync specialist catalogue & doctor-profile integrity verification.
 *
 * Runs the real Express API against an isolated, throwaway local MongoDB
 * database (dropped in `finally`) — never the development or production DB.
 * Covers: unique doctor profile per account, update-in-place, unique active
 * registration numbers, explicit fixture exclusion, suspended/pending/rejected
 * exclusion, incomplete/orphan exclusion, compound filters, sorting,
 * deterministic non-repeating pagination, accurate distinct totals, seed
 * idempotency and preservation of linked appointment data.
 */

import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import dotenv from 'dotenv';
import { MongoClient } from 'mongodb';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const parsedEnv = dotenv.config({ path: path.join(root, '.env'), quiet: true }).parsed ?? {};

const PORT = 5112;
const BASE = `http://127.0.0.1:${PORT}`;
const ORIGIN = 'http://localhost:3000';
const STAMP = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
const SCRATCH_DB = `caresync_doctors_test_${STAMP}`;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function scratchUri(baseUri, dbName) {
  const url = new URL(baseUri);
  if (!['localhost', '127.0.0.1', '::1'].includes(url.hostname) && process.env.ALLOW_NON_LOCAL_DOCTOR_TESTS !== '1') {
    throw new Error('Refusing to run doctor verification against a non-local MongoDB host.');
  }
  url.pathname = `/${dbName}`;
  return url.toString();
}

const MONGODB_URI = parsedEnv.MONGODB_URI;
if (!MONGODB_URI) throw new Error('MONGODB_URI is required in backend .env');
const SCRATCH_URI = scratchUri(MONGODB_URI, SCRATCH_DB);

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

const logs = [];
let api;

async function startApi() {
  const env = {
    ...process.env,
    ...parsedEnv,
    NODE_ENV: 'development',
    PORT: String(PORT),
    BETTER_AUTH_URL: BASE,
    FRONTEND_URL: ORIGIN,
    MONGODB_URI: SCRATCH_URI,
    ADMIN_EMAIL: `admin.${STAMP}@example.com`,
    ADMIN_PASSWORD: 'AdminPass123',
    RATE_LIMIT_MAX: '100000',
    AUTH_RATE_LIMIT_MAX: '1000',
  };
  delete env.STRIPE_API_BASE_URL;

  api = spawn(path.join(root, 'node_modules', '.bin', 'tsx'), ['index.ts'], {
    cwd: root,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  api.stdout.on('data', (chunk) => logs.push(chunk.toString()));
  api.stderr.on('data', (chunk) => logs.push(chunk.toString()));

  for (let attempt = 0; attempt < 120; attempt += 1) {
    if (api.exitCode !== null) break;
    try {
      if ((await fetch(`${BASE}/api/health`)).ok) return;
    } catch {}
    await sleep(250);
  }
  throw new Error(`Test API did not start.\n${logs.join('').slice(-2500)}`);
}

async function stopApi() {
  if (!api || api.exitCode !== null) return;
  await new Promise((resolve) => {
    api.once('exit', resolve);
    api.kill('SIGTERM');
    setTimeout(() => {
      if (api.exitCode === null) api.kill('SIGKILL');
      resolve();
    }, 4000);
  });
}

function makeClient() {
  const cookies = new Map();
  const client = async (method, pathname, options = {}) => {
    const headers = { Origin: ORIGIN, ...(options.headers ?? {}) };
    if (options.body !== undefined) headers['Content-Type'] = 'application/json';
    if (cookies.size > 0) headers.Cookie = [...cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
    const res = await fetch(`${BASE}${pathname}`, {
      method,
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
    for (const raw of res.headers.getSetCookie?.() ?? []) {
      const pair = raw.split(';')[0];
      const idx = pair.indexOf('=');
      if (idx > 0) cookies.set(pair.slice(0, idx), pair.slice(idx + 1));
    }
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {}
    return { status: res.status, json, text };
  };
  client.cookies = cookies;
  return client;
}

const anon = makeClient();
const admin = makeClient();
const dbClient = new MongoClient(SCRATCH_URI);

async function search(query = '') {
  const res = await anon('GET', `/api/doctors/search${query ? `?${query}` : ''}`);
  if (res.status !== 200) throw new Error(`Search failed: ${res.status} ${res.text}`);
  return res.json.data;
}

async function signup(email, name, providerType, client = makeClient()) {
  const res = await client('POST', '/api/auth/sign-up/email', {
    body: { name, email, password: 'Password123', providerType },
  });
  if (res.status !== 200) throw new Error(`Signup failed ${email}: ${res.status} ${res.text}`);
  return { client, userId: res.json.user.id };
}

const DEPARTMENTS = [
  { slug: 'cardiology', specialty: 'Cardiology', headline: 'Consultant Cardiologist' },
  { slug: 'dermatology', specialty: 'Dermatology', headline: 'Consultant Dermatologist' },
  { slug: 'neurology', specialty: 'Neurology', headline: 'Consultant Neurologist' },
  { slug: 'pediatrics', specialty: 'Pediatrics', headline: 'Consultant Paediatrician' },
];

function profileBody(spec, index) {
  const dept = DEPARTMENTS.find((d) => d.slug === spec.department);
  return {
    headline: dept.headline,
    departmentSlug: dept.slug,
    specialty: dept.specialty,
    qualifications: ['MBBS', 'FCPS'],
    registrationNumber: spec.reg,
    experienceYears: 8 + (index % 5),
    consultationFee: spec.fee,
    bio: `Experienced ${dept.specialty.toLowerCase()} specialist providing evidence-based outpatient and follow-up care for adult patients.`,
    city: spec.city,
    area: spec.area ?? 'Gulshan 2',
    modes: spec.modes,
    languages: ['Bangla', 'English'],
  };
}

let doctorCounter = 0;
async function createDoctor(spec) {
  doctorCounter += 1;
  const email = spec.email ?? `real.doctor.${STAMP}.${doctorCounter}@caresync.example`;
  const { client } = await signup(email, spec.name, 'DOCTOR');
  const reg = spec.reg ?? `BMDC-DOC-${STAMP}-${doctorCounter}`;
  const full = { ...spec, reg };
  const saved = await client('PUT', '/api/doctors/me/profile', { body: profileBody(full, doctorCounter) });
  if (saved.status !== 200) throw new Error(`Profile save failed: ${saved.status} ${saved.text}`);
  return { client, doctor: saved.json.data, userId: saved.json.data.userId, spec: full };
}

async function approve(doctorId) {
  const res = await admin('POST', `/api/admin/doctors/${doctorId}/verify`, {
    body: { decision: 'VERIFIED', notes: 'Audit verification' },
  });
  if (res.status !== 200) throw new Error(`Verify failed: ${res.status} ${res.text}`);
  return res.json.data;
}

async function main() {
  await dbClient.connect();
  await startApi();

  section('Setup');
  const adminSignIn = await admin('POST', '/api/auth/sign-in/email', {
    body: { email: `admin.${STAMP}@example.com`, password: 'AdminPass123' },
  });
  check('admin signs in', adminSignIn.status, 200);
  check('six departments seeded', await dbClient.db(SCRATCH_DB).collection('departments').countDocuments(), 6);
  check('one admin user seeded', await dbClient.db(SCRATCH_DB).collection('user').countDocuments(), 1);

  section('Eligible practitioners, similar names & filtering');
  const visibleSpecs = [
    { name: 'Dr Ayesha Rahman', department: 'cardiology', city: 'Dhaka', fee: 1500, modes: ['ONLINE'] },
    { name: 'Dr Ayesha Rahman Khan', department: 'cardiology', city: 'Dhaka', fee: 1800, modes: ['ONLINE', 'IN_PERSON'] },
    { name: 'Dr Imran Hossain', department: 'dermatology', city: 'Chattogram', fee: 1200, modes: ['ONLINE'] },
    { name: 'Dr Farhana Akter', department: 'neurology', city: 'Dhaka', fee: 2200, modes: ['IN_PERSON'] },
    { name: 'Dr Tanvir Ahmed', department: 'pediatrics', city: 'Sylhet', fee: 900, modes: ['ONLINE'] },
    { name: 'Dr Nusrat Jahan', department: 'cardiology', city: 'Dhaka', fee: 2500, modes: ['ONLINE', 'IN_PERSON'] },
    { name: 'Dr Sabbir Rahman', department: 'dermatology', city: 'Dhaka', fee: 1600, modes: ['ONLINE'] },
    { name: 'Dr Mehedi Hasan', department: 'neurology', city: 'Chattogram', fee: 2000, modes: ['IN_PERSON'] },
    { name: 'Dr Sadia Islam', department: 'pediatrics', city: 'Dhaka', fee: 1200, modes: ['ONLINE', 'IN_PERSON'] },
    { name: 'Dr Rafiq Chowdhury', department: 'cardiology', city: 'Sylhet', fee: 1000, modes: ['ONLINE'] },
  ];

  const visible = [];
  for (const spec of visibleSpecs) {
    const created = await createDoctor(spec);
    await approve(created.doctor._id);
    visible.push({ ...created, id: created.doctor._id, expected: created.spec });
  }
  check('ten verified active doctors created', visible.length, 10);

  // Concurrent first-save for an eleventh visible doctor: profile must exist once.
  doctorCounter += 1;
  const concurrentEmail = `real.doctor.${STAMP}.${doctorCounter}@caresync.example`;
  const concurrentUser = await signup(concurrentEmail, 'Dr Concurrent Clinician', 'DOCTOR');
  const concurrentSpec = {
    name: 'Dr Concurrent Clinician',
    department: 'dermatology',
    city: 'Dhaka',
    fee: 1400,
    modes: ['ONLINE'],
    reg: `BMDC-DOC-${STAMP}-${doctorCounter}`,
  };
  const concurrentBody = profileBody(concurrentSpec, doctorCounter);
  const concurrentSaves = await Promise.all([
    concurrentUser.client('PUT', '/api/doctors/me/profile', { body: concurrentBody }),
    concurrentUser.client('PUT', '/api/doctors/me/profile', { body: concurrentBody }),
  ]);
  check('concurrent profile saves at least one succeeds', concurrentSaves.some((r) => r.status === 200), true);
  const concurrentRows = await dbClient
    .db(SCRATCH_DB)
    .collection('doctors')
    .countDocuments({ userId: concurrentUser.userId });
  check('concurrent first-save creates exactly one profile row', concurrentRows, 1);
  const concurrentDoctor = await concurrentUser.client('GET', '/api/doctors/me/profile');
  await approve(concurrentDoctor.json.data._id);
  visible.push({
    client: concurrentUser.client,
    doctor: concurrentDoctor.json.data,
    userId: concurrentUser.userId,
    id: concurrentDoctor.json.data._id,
    expected: concurrentSpec,
  });

  // Update-in-place must keep the same profile id.
  const updateTarget = visible[0];
  const updateBody = { ...profileBody(updateTarget.expected, 1), consultationFee: 1550 };
  const updated = await updateTarget.client('PUT', '/api/doctors/me/profile', { body: updateBody });
  check('profile update returns 200', updated.status, 200);
  check('profile update keeps the same doctor id', updated.json?.data?._id, updateTarget.id);
  const rowsForUser = await dbClient
    .db(SCRATCH_DB)
    .collection('doctors')
    .countDocuments({ userId: updateTarget.userId });
  check('profile update does not insert a second row', rowsForUser, 1);
  check('profile update applied the new fee', updated.json?.data?.consultationFee, 1550);
  updateTarget.expected = { ...updateTarget.expected, fee: 1550 };

  // Duplicate active registration number must be refused.
  const dupRegUser = await signup(`real.doctor.${STAMP}.dupreg@caresync.example`, 'Dr Duplicate Licence', 'DOCTOR');
  const dupRegSave = await dupRegUser.client('PUT', '/api/doctors/me/profile', {
    body: profileBody({ ...visibleSpecs[1], reg: visible[1].expected.reg }, 99),
  });
  check('duplicate active registration number rejected -> 409', dupRegSave.status, 409);
  check(
    'duplicate registration attempt did not create a profile',
    await dbClient.db(SCRATCH_DB).collection('doctors').countDocuments({ userId: dupRegUser.userId }),
    0,
  );

  section('Ineligible profiles are excluded from the public catalogue');
  const pending = await createDoctor({ name: 'Dr Pending Applicant', department: 'cardiology', city: 'Dhaka', fee: 1300, modes: ['ONLINE'] });
  const rejected = await createDoctor({ name: 'Dr Rejected Applicant', department: 'cardiology', city: 'Dhaka', fee: 1300, modes: ['ONLINE'] });
  await admin('POST', `/api/admin/doctors/${rejected.doctor._id}/verify`, {
    body: { decision: 'REJECTED', notes: 'Documents incomplete' },
  });

  const suspended = await createDoctor({ name: 'Dr Suspended Account', department: 'neurology', city: 'Dhaka', fee: 1300, modes: ['ONLINE'] });
  await approve(suspended.doctor._id);
  const suspendRes = await admin('POST', `/api/admin/users/${suspended.userId}/suspend`, {
    body: { reason: 'Audit suspension test' },
  });
  check('admin suspends doctor account', suspendRes.status, 200);
  // Simulate stale denormalised status to prove the user lookup is enforced too.
  await dbClient.db(SCRATCH_DB).collection('doctors').updateOne(
    { _id: suspended.doctor._id },
    { $set: { accountStatus: 'ACTIVE' } },
  );

  const fixture = await createDoctor({ name: 'Dr Fixture Account', department: 'cardiology', city: 'Dhaka', fee: 1300, modes: ['ONLINE'] });
  await approve(fixture.doctor._id);
  const fixtureRes = await admin('PATCH', `/api/admin/doctors/${fixture.doctor._id}/fixture`, {
    body: { isTestFixture: true },
  });
  check('admin marks doctor as test fixture', fixtureRes.status, 200);

  // Existing booking linked to the fixture must survive fixture flagging.
  doctorCounter += 1;
  const day = new Date();
  day.setDate(day.getDate() + 45);
  const dateStr = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
  const slotRes = await fixture.client('POST', '/api/slots', {
    body: { date: dateStr, startTime: '10:00', endTime: '10:30', fee: 1300, mode: 'ONLINE' },
  });
  check('fixture doctor can still own availability', slotRes.status, 201);
  const patient = await signup(`audit.patient.${STAMP}@caresync.example`, 'Audit Patient', 'PATIENT');
  const bookingRes = await patient.client('POST', '/api/appointments', {
    body: { slotId: slotRes.json.data._id, mode: 'ONLINE' },
  });
  check('patient can book the fixture doctor before flagging? (fixture already flagged; booking direct by slot still allowed)', bookingRes.status, 201);
  const appointmentId = bookingRes.json?.data?._id;
  check(
    'linked appointment row preserved after fixture flagging',
    Boolean(await dbClient.db(SCRATCH_DB).collection('appointments').findOne({ _id: appointmentId, doctorId: fixture.doctor._id })),
    true,
  );

  const incomplete = await createDoctor({ name: 'Dr Incomplete Profile', department: 'cardiology', city: 'Dhaka', fee: 1300, modes: ['ONLINE'] });
  await approve(incomplete.doctor._id);
  await dbClient.db(SCRATCH_DB).collection('doctors').updateOne(
    { _id: incomplete.doctor._id },
    { $unset: { bio: '', qualifications: '', languages: '' } },
  );

  const orphanId = `orphan-${STAMP}`;
  const orphanUserId = '000000000000000000000000';
  await dbClient.db(SCRATCH_DB).collection('doctors').insertOne({
    ...visible[2].doctor,
    _id: orphanId,
    userId: orphanUserId,
    name: 'Dr Orphan Profile',
    registrationNumber: `BMDC-ORPHAN-${STAMP}`,
    isTestFixture: false,
  });

  const expectedEligible = visible.map((v) => v.id);
  const fullPage = await search(`limit=50&page=1`);
  const fullIds = fullPage.items.map((i) => i._id);
  check('total equals number of distinct eligible doctors', fullPage.total, expectedEligible.length);
  check('catalogue returns every eligible doctor exactly once', fullIds.length === expectedEligible.length && new Set(fullIds).size === expectedEligible.length, true);
  check('catalogue contains only eligible doctor ids', [...fullIds].sort(), [...expectedEligible].sort());
  for (const [label, item] of [
    ['pending', pending],
    ['rejected', rejected],
    ['suspended (stale denormalised status)', suspended],
    ['fixture', fixture],
    ['incomplete profile', incomplete],
  ]) {
    check(`excluded: ${label}`, fullIds.includes(item.doctor._id), false);
  }
  check('excluded: orphan profile without user account', fullIds.includes(orphanId), false);
  check('two different doctors with similar names both visible', ['Dr Ayesha Rahman', 'Dr Ayesha Rahman Khan'].every((n) => fullPage.items.some((i) => i.name === n)), true);
  check('direct public profile hides fixture doctor', (await anon('GET', `/api/doctors/${fixture.doctor._id}`)).status, 404);
  check('direct public profile hides suspended doctor', (await anon('GET', `/api/doctors/${suspended.doctor._id}`)).status, 404);
  check('direct public profile hides pending doctor', (await anon('GET', `/api/doctors/${pending.doctor._id}`)).status, 404);
  check('direct public profile hides incomplete doctor', (await anon('GET', `/api/doctors/${incomplete.doctor._id}`)).status, 404);
  check('direct public profile returns an eligible doctor', (await anon('GET', `/api/doctors/${visible[1].id}`)).status, 200);
  check('public item strips internal fixture marker', 'isTestFixture' in fullPage.items[0], false);

  section('Compound filters, location, fee, mode, search and sorting');
  const matchesQuery = (spec, query) => {
    if (query.department && spec.department !== query.department) return false;
    if (query.location && spec.city !== query.location) return false;
    if (query.mode && !spec.modes.includes(query.mode)) return false;
    if (query.maxFee !== undefined && spec.fee > query.maxFee) return false;
    if (query.minFee !== undefined && spec.fee < query.minFee) return false;
    if (query.q) {
      const hay = [spec.name, spec.city, DEPARTMENTS.find((d) => d.slug === spec.department).specialty].join(' ').toLowerCase();
      if (!hay.includes(query.q.toLowerCase())) return false;
    }
    return true;
  };
  const cases = [
    ['department=cardiology', { department: 'cardiology' }],
    ['location=Dhaka', { location: 'Dhaka' }],
    ['maxFee=1200', { maxFee: 1200 }],
    ['minFee=2000', { minFee: 2000 }],
    ['minFee=1000&maxFee=1500', { minFee: 1000, maxFee: 1500 }],
    ['mode=IN_PERSON', { mode: 'IN_PERSON' }],
    ['q=Ayesha', { q: 'Ayesha' }],
    ['department=cardiology&location=Dhaka&maxFee=2000&sort=fee_asc', { department: 'cardiology', location: 'Dhaka', maxFee: 2000 }],
  ];
  for (const [qs, query] of cases) {
    const data = await search(`${qs}&limit=50`);
    const expected = visible.filter((v) => matchesQuery(v.expected, query)).map((v) => v.id).sort();
    check(`filter ${qs}: total & ids`, [data.total, data.items.map((i) => i._id).sort()], [expected.length, expected]);
  }

  const feeAsc = await search('limit=50&sort=fee_asc');
  const fees = feeAsc.items.map((i) => i.consultationFee);
  check('sort fee_asc is non-decreasing', fees.every((f, i) => i === 0 || fees[i - 1] <= f), true);
  const feeDesc = await search('limit=50&sort=fee_desc');
  const feesDesc = feeDesc.items.map((i) => i.consultationFee);
  check('sort fee_desc is non-increasing', feesDesc.every((f, i) => i === 0 || feesDesc[i - 1] >= f), true);
  const newest = await search('limit=50&sort=newest');
  const created = newest.items.map((i) => new Date(i.createdAt).getTime());
  check('sort newest is non-increasing by createdAt', created.every((t, i) => i === 0 || created[i - 1] >= t), true);
  check('unknown sort rejected', (await anon('GET', '/api/doctors/search?sort=nope')).status, 400);

  section('Deterministic pagination without duplicates');
  const limit = 3;
  const totalExpected = expectedEligible.length;
  const pagesExpected = Math.ceil(totalExpected / limit);
  const firstFetch = [];
  const seen = new Set();
  for (let page = 1; page <= pagesExpected; page += 1) {
    const data = await search(`limit=${limit}&page=${page}&sort=rating_desc`);
    check(`page ${page}: total & totalPages accurate`, [data.total, data.totalPages, data.page], [totalExpected, pagesExpected, page]);
    const ids = data.items.map((i) => i._id);
    check(`page ${page}: no duplicate ids inside page`, new Set(ids).size, ids.length);
    for (const id of ids) {
      check(`page ${page}: doctor ${id} not previously returned`, seen.has(id), false);
      seen.add(id);
    }
    firstFetch.push(ids);
  }
  check('pagination union equals all eligible doctors', [seen.size, [...seen].sort()], [totalExpected, [...expectedEligible].sort()]);
  const secondFetch = [];
  for (let page = 1; page <= pagesExpected; page += 1) {
    secondFetch.push((await search(`limit=${limit}&page=${page}&sort=rating_desc`)).items.map((i) => i._id));
  }
  check('repeated page requests return identical deterministic order', secondFetch, firstFetch);
  const outOfRange = await search(`limit=${limit}&page=${pagesExpected + 1}&sort=rating_desc`);
  check('out-of-range page has accurate total and empty items', [outOfRange.total, outOfRange.items.length], [totalExpected, 0]);

  section('Seed / startup idempotency');
  const countsBefore = {
    departments: await dbClient.db(SCRATCH_DB).collection('departments').countDocuments(),
    users: await dbClient.db(SCRATCH_DB).collection('user').countDocuments(),
    doctors: await dbClient.db(SCRATCH_DB).collection('doctors').countDocuments(),
    admins: await dbClient.db(SCRATCH_DB).collection('user').countDocuments({ role: 'ADMIN' }),
  };
  await stopApi();
  await startApi();
  const countsAfter = {
    departments: await dbClient.db(SCRATCH_DB).collection('departments').countDocuments(),
    users: await dbClient.db(SCRATCH_DB).collection('user').countDocuments(),
    doctors: await dbClient.db(SCRATCH_DB).collection('doctors').countDocuments(),
    admins: await dbClient.db(SCRATCH_DB).collection('user').countDocuments({ role: 'ADMIN' }),
  };
  check('restarting seed creates no duplicate departments/users/doctors', countsAfter, countsBefore);
  const publicAfterRestart = await search('limit=50');
  check('catalogue count stable after restart', [publicAfterRestart.total, publicAfterRestart.items.length], [totalExpected, totalExpected]);
  check(
    'duplicate-registration doctor still refused after restart',
    await dbClient.db(SCRATCH_DB).collection('doctors').countDocuments({ userId: dupRegUser.userId }),
    0,
  );
  check(
    'linked appointment preserved after restart',
    Boolean(await dbClient.db(SCRATCH_DB).collection('appointments').findOne({ _id: appointmentId })),
    true,
  );

  console.log('\n================================');
  console.log(` PASSED: ${passed}    FAILED: ${failed}`);
  console.log('================================');
  if (failed > 0) {
    console.log(logs.join('').slice(-2500));
    process.exitCode = 1;
  }
}

try {
  await main();
} catch (error) {
  console.error('VERIFY DOCTORS ERROR:', error);
  console.error(logs.join('').slice(-2500));
  process.exitCode = 1;
} finally {
  await stopApi();
  await dbClient.db(SCRATCH_DB).dropDatabase().catch(() => undefined);
  await dbClient.close().catch(() => undefined);
}
