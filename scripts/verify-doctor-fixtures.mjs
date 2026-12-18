#!/usr/bin/env node
/**
 * CareSync doctor fixture import & development-only visibility verification.
 *
 * Runs against isolated throwaway local MongoDB databases (dropped in finally)
 * and never the development or production database. Covers:
 *   - dataset validity (50 records, 6 real department mappings)
 *   - real Better Auth user creation + valid OPERATOR/DOCTOR links
 *   - idempotent re-runs (no duplicate users or profiles)
 *   - preservation of existing appointments/reviews/records/payments/slots
 *   - skip-without-overwrite when a real doctor profile collides
 *   - hidden fixtures by default, hidden in production/Vercel even if flag set
 *   - dev-only INCLUDE_TEST_FIXTURES=true visibility for curated fixtures only
 *   - search, department, fee, sort, pagination and detail checks
 */

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import dotenv from 'dotenv';
import { MongoClient, ObjectId } from 'mongodb';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const parsedEnv = dotenv.config({ path: path.join(root, '.env'), quiet: true }).parsed ?? {};
const dataset = JSON.parse(
  fs.readFileSync(path.join(root, 'scripts', 'data', 'sample-doctors.json'), 'utf8'),
);

const PORT = 5113;
const BASE = `http://127.0.0.1:${PORT}`;
const ORIGIN = 'http://localhost:3000';
const STAMP = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
const SCRATCH_DB = `caresync_fixture_test_${STAMP}`;
const COLLISION_DB = `caresync_fixture_collision_${STAMP}`;
const CURATED_SOURCE = 'doctors-json-seed';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function scratchUri(baseUri, dbName) {
  const url = new URL(baseUri);
  if (
    !['localhost', '127.0.0.1', '::1'].includes(url.hostname) &&
    process.env.ALLOW_NON_LOCAL_DOCTOR_TESTS !== '1'
  ) {
    throw new Error('Refusing to run fixture verification against a non-local MongoDB host.');
  }
  url.pathname = `/${dbName}`;
  return url.toString();
}

if (!parsedEnv.MONGODB_URI) throw new Error('MONGODB_URI is required in backend .env');
const SCRATCH_URI = scratchUri(parsedEnv.MONGODB_URI, SCRATCH_DB);
const COLLISION_URI = scratchUri(parsedEnv.MONGODB_URI, COLLISION_DB);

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

function apiEnv(uri, overrides = {}) {
  const env = {
    ...process.env,
    ...parsedEnv,
    NODE_ENV: 'development',
    PORT: String(PORT),
    BETTER_AUTH_URL: BASE,
    FRONTEND_URL: ORIGIN,
    MONGODB_URI: uri,
    ADMIN_EMAIL: `admin.${STAMP}@example.com`,
    ADMIN_PASSWORD: 'AdminPass123',
    RATE_LIMIT_MAX: '100000',
    AUTH_RATE_LIMIT_MAX: '1000',
    INCLUDE_TEST_FIXTURES: 'false',
    ENABLE_DEMO_DOCTORS: 'false',
  };
  delete env.STRIPE_API_BASE_URL;
  delete env.VERCEL;
  delete env.VERCEL_ENV;
  return { ...env, ...overrides };
}

async function startApi(uri = SCRATCH_URI, overrides = {}) {
  logs.length = 0;
  api = spawn(path.join(root, 'node_modules', '.bin', 'tsx'), ['index.ts'], {
    cwd: root,
    env: apiEnv(uri, overrides),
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
  const child = api;
  api = undefined;
  if (!child || child.exitCode !== null) return;
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (child.exitCode === null) child.kill('SIGKILL');
      resolve();
    }, 4000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    child.kill('SIGTERM');
  });
}

async function getJson(pathname) {
  const res = await fetch(`${BASE}${pathname}`);
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {}
  return { status: res.status, json, text };
}

function makeClient() {
  const cookies = new Map();
  const client = async (method, pathname, options = {}) => {
    const headers = { Origin: ORIGIN, ...(options.headers ?? {}) };
    if (options.body !== undefined) headers['Content-Type'] = 'application/json';
    if (cookies.size > 0) {
      headers.Cookie = [...cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
    }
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
  return client;
}

function dhakaDateParts(date) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Dhaka',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const get = (type) => parts.find((part) => part.type === type)?.value ?? '00';
  return { date: `${get('year')}-${get('month')}-${get('day')}`, time: `${get('hour')}:${get('minute')}` };
}

async function search(query = '') {
  const res = await getJson(`/api/doctors/search${query ? `?${query}` : ''}`);
  if (res.status !== 200) throw new Error(`Search failed: ${res.status} ${res.text}`);
  return res.json.data;
}

function runSeed(uri) {
  const result = spawnSync(
    path.join(root, 'node_modules', '.bin', 'tsx'),
    ['scripts/seed-doctors.ts', '--apply'],
    {
      cwd: root,
      env: {
        ...process.env,
        ...parsedEnv,
        NODE_ENV: 'development',
        MONGODB_URI: uri,
        INCLUDE_TEST_FIXTURES: 'false',
        SEED_DOCTOR_PASSWORD: 'DoctorFixture123',
      },
      encoding: 'utf8',
      timeout: 120_000,
    },
  );
  return result;
}

function completeProfileFilter() {
  return (d) =>
    Boolean(d.headline) &&
    Boolean(d.departmentId) &&
    Boolean(d.departmentSlug) &&
    Boolean(d.specialty) &&
    Boolean(d.registrationNumber) &&
    Boolean(d.bio) &&
    d.bio.length >= 20 &&
    Boolean(d.city) &&
    Boolean(d.area) &&
    Array.isArray(d.qualifications) &&
    d.qualifications.length > 0 &&
    Array.isArray(d.modes) &&
    d.modes.length > 0 &&
    Array.isArray(d.languages) &&
    d.languages.length > 0 &&
    typeof d.consultationFee === 'number' &&
    d.consultationFee >= 0 &&
    typeof d.experienceYears === 'number' &&
    d.experienceYears >= 0;
}

const dbClient = new MongoClient(SCRATCH_URI);
let curatedDoctorId;
let curatedDoctorName;

async function main() {
  await dbClient.connect();
  const db = dbClient.db(SCRATCH_DB);

  section('Setup: seed departments/indexes and sentinel relations');
  await startApi(SCRATCH_URI, { INCLUDE_TEST_FIXTURES: 'false' });
  await stopApi();
  check('departments seeded', await db.collection('departments').countDocuments(), 6);

  const sentinelIds = {};
  for (const name of ['appointments', 'reviews', 'records', 'payments', 'slots']) {
    const id = `${name}-sentinel-${STAMP}`;
    sentinelIds[name] = id;
    await db.collection(name).insertOne({
      _id: id,
      note: 'pre-existing production-like relation sentinel',
      createdAt: new Date(),
    });
  }
  const relationCountsBefore = Object.fromEntries(
    await Promise.all(
      Object.keys(sentinelIds).map(async (name) => [
        name,
        await db.collection(name).countDocuments(),
      ]),
    ),
  );

  // A pre-existing real doctor profile/account must never be overwritten.
  const realUserId = new ObjectId();
  await db.collection('user').insertOne({
    _id: realUserId,
    name: 'Dr Real Existing',
    email: `real.existing.${STAMP}@example.com`,
    emailVerified: true,
    role: 'OPERATOR',
    providerType: 'DOCTOR',
    verificationStatus: 'PENDING',
    status: 'ACTIVE',
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  const dept = await db.collection('departments').findOne({ slug: 'cardiology' });
  const realDoctorId = `real-doctor-${STAMP}`;
  await db.collection('doctors').insertOne({
    _id: realDoctorId,
    userId: realUserId.toString(),
    name: 'Dr Real Existing',
    headline: 'Real Existing Cardiologist',
    departmentId: dept._id,
    departmentSlug: dept.slug,
    specialty: 'Cardiology',
    qualifications: ['MBBS'],
    registrationNumber: `BMDC-REAL-${STAMP}`,
    experienceYears: 12,
    consultationFee: 3000,
    bio: 'Pre-existing real doctor profile that the fixture importer must not touch.',
    city: 'Dhaka',
    area: 'Gulshan',
    clinicId: null,
    clinicName: null,
    modes: ['ONLINE'],
    languages: ['Bangla', 'English'],
    imageUrl: null,
    verificationStatus: 'PENDING',
    verificationNotes: null,
    credentials: [],
    accountStatus: 'ACTIVE',
    isTestFixture: false,
    fixtureSource: null,
    ratingAvg: 0,
    ratingCount: 0,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  const realBefore = await db.collection('doctors').findOne({ _id: realDoctorId });

  section('Import 50 sample doctors (run 1, apply)');
  check('dataset has 50 records', dataset.length, 50);
  const run1 = runSeed(SCRATCH_URI);
  check('seed run 1 exits 0', run1.status, 0);
  const afterRun1 = {
    users: await db.collection('user').countDocuments(),
    doctors: await db.collection('doctors').countDocuments(),
    slots: await db.collection('slots').countDocuments(),
  };
  const seededDoctors = await db
    .collection('doctors')
    .find({ registrationNumber: { $regex: /^BMDC-TEST-\d+$/ } })
    .toArray();
  check('50 fixture doctor profiles created', seededDoctors.length, 50);

  section('Valid relationships and visibility prerequisites');
  const departments = await db.collection('departments').find({}).toArray();
  const deptById = new Map(departments.map((d) => [d._id, d]));
  const linkedUserOids = seededDoctors
    .map((d) => (ObjectId.isValid(String(d.userId)) ? new ObjectId(String(d.userId)) : null))
    .filter(Boolean);
  const linkedUsers = await db.collection('user').find({ _id: { $in: linkedUserOids } }).toArray();
  const usersById = new Map(linkedUsers.map((u) => [String(u._id), u]));
  const validUserRefs = seededDoctors.filter((d) => usersById.has(String(d.userId))).length;
  const validOperatorDoctor = seededDoctors.filter((d) => {
    const u = usersById.get(String(d.userId));
    return (
      u &&
      u.role === 'OPERATOR' &&
      u.providerType === 'DOCTOR' &&
      u.status === 'ACTIVE' &&
      u.verificationStatus === 'VERIFIED'
    );
  }).length;
  const validDeptRefs = seededDoctors.filter(
    (d) => deptById.get(d.departmentId)?.slug === d.departmentSlug,
  ).length;
  const distinctUserIds = new Set(seededDoctors.map((d) => String(d.userId))).size;
  const distinctRegs = new Set(seededDoctors.map((d) => d.registrationNumber)).size;
  const fixtureMarked = seededDoctors.filter(
    (d) => d.isTestFixture === true && d.fixtureSource === CURATED_SOURCE,
  ).length;
  const verifiedActive = seededDoctors.filter(
    (d) => d.verificationStatus === 'VERIFIED' && d.accountStatus === 'ACTIVE',
  ).length;
  const complete = seededDoctors.filter(completeProfileFilter()).length;
  const distinctDeptSlugs = new Set(seededDoctors.map((d) => d.departmentSlug));
  const distinctDeptIds = new Set(seededDoctors.map((d) => d.departmentId));

  check('all 50 profiles reference real Better Auth users', validUserRefs, 50);
  check('all 50 linked users are VERIFIED ACTIVE OPERATOR/DOCTOR', validOperatorDoctor, 50);
  check('all 50 department references match real records', validDeptRefs, 50);
  check('six real departments used (no placeholders)', [distinctDeptSlugs.size, distinctDeptIds.size], [6, 6]);
  check('no placeholder department id present', seededDoctors.some((d) => String(d.departmentId).startsWith('REPLACE_WITH')), false);
  check('all userIds unique', distinctUserIds, 50);
  check('all registration numbers unique', distinctRegs, 50);
  check('all 50 marked isTestFixture + curated source', fixtureMarked, 50);
  check('all 50 VERIFIED + ACTIVE', verifiedActive, 50);
  check('all 50 complete for public visibility rules', complete, 50);

  section('Generated availability slots');
  const seededSlots = await db
    .collection('slots')
    .find({ doctorId: { $in: seededDoctors.map((d) => d._id) } })
    .sort({ startAt: 1 })
    .toArray();
  const seededSlotsByDoctor = new Map();
  for (const slot of seededSlots) {
    const list = seededSlotsByDoctor.get(slot.doctorId) ?? [];
    list.push(slot);
    seededSlotsByDoctor.set(slot.doctorId, list);
  }
  const futureSlots = seededSlots.filter((slot) => slot.startAt > new Date() && slot.status === 'AVAILABLE');
  const countsPerDoctor = seededDoctors.map((d) => (seededSlotsByDoctor.get(d._id) ?? []).length);
  const doctorById = new Map(seededDoctors.map((d) => [d._id, d]));
  const validSlotRefs = seededSlots.filter((slot) => {
    const doctor = doctorById.get(slot.doctorId);
    if (!doctor) return false;
    return (
      slot.doctorUserId === doctor.userId &&
      slot.doctorName === doctor.name &&
      slot.departmentSlug === doctor.departmentSlug &&
      slot.fee === doctor.consultationFee &&
      doctor.modes.includes(slot.mode) &&
      slot.fixtureSource === CURATED_SOURCE &&
      slot.status === 'AVAILABLE' &&
      slot.endAt - slot.startAt === 30 * 60_000
    );
  }).length;
  const overlappingSlots = [...seededSlotsByDoctor.values()].reduce((total, slots) => {
    const sorted = [...slots].sort((a, b) => a.startAt - b.startAt);
    return total + sorted.filter((slot, index) => index > 0 && slot.startAt < sorted[index - 1].endAt).length;
  }, 0);
  const duplicateStarts = [...seededSlotsByDoctor.values()].reduce((total, slots) => {
    const unique = new Set(slots.map((slot) => slot.startAt.getTime()));
    return total + (slots.length - unique.size);
  }, 0);
  const timezoneTimes = new Set(
    seededSlots.map((slot) => dhakaDateParts(slot.startAt).time),
  );
  const validDhakaTimes = [...timezoneTimes].every((t) => {
    const [h, m] = t.split(':').map(Number);
    return m === 0 && ((h >= 9 && h <= 12) || (h >= 15 && h <= 18));
  });
  check('1050 fixture slots generated (21 per doctor)', seededSlots.length, 1050);
  check('every fixture doctor has 21 slots', [Math.min(...countsPerDoctor), Math.max(...countsPerDoctor)], [21, 21]);
  check('all fixture slots are future and AVAILABLE', futureSlots.length, 1050);
  check('all fixture slots have valid doctor/user/department/fee/mode links', validSlotRefs, 1050);
  check('no overlapping fixture slots', overlappingSlots, 0);
  check('no duplicate fixture slot start times', duplicateStarts, 0);
  check('fixture slots use Dhaka practice working-hour wall times', [validDhakaTimes, timezoneTimes.size], [true, 8]);

  section('Existing data preserved and real profiles untouched');
  const allRelationsAfter1 = Object.fromEntries(
    await Promise.all(
      Object.keys(sentinelIds).map(async (name) => [
        name,
        await db.collection(name).countDocuments(),
      ]),
    ),
  );
  const nonSlotRelationsAfter1 = Object.fromEntries(
    Object.entries(allRelationsAfter1).filter(([name]) => name !== 'slots'),
  );
  const nonSlotRelationsBefore = Object.fromEntries(
    Object.entries(relationCountsBefore).filter(([name]) => name !== 'slots'),
  );
  check('non-slot relation counts preserved after run 1', nonSlotRelationsAfter1, nonSlotRelationsBefore);
  check(
    'existing slots preserved and fixture slots added',
    allRelationsAfter1.slots,
    relationCountsBefore.slots + 1050,
  );
  for (const [name, id] of Object.entries(sentinelIds)) {
    check(`sentinel ${name} still present`, Boolean(await db.collection(name).findOne({ _id: id })), true);
  }
  const realAfter1 = await db.collection('doctors').findOne({ _id: realDoctorId });
  check('existing real doctor profile unchanged', [realAfter1.name, realAfter1.isTestFixture, realAfter1.bio], [realBefore.name, false, realBefore.bio]);
  const realUser1 = await db.collection('user').findOne({ _id: realUserId });
  check('existing real user unchanged', [realUser1.name, realUser1.email], ['Dr Real Existing', `real.existing.${STAMP}@example.com`]);

  section('Idempotent second import run');
  const run2 = runSeed(SCRATCH_URI);
  check('seed run 2 exits 0', run2.status, 0);
  const afterRun2 = {
    users: await db.collection('user').countDocuments(),
    doctors: await db.collection('doctors').countDocuments(),
    slots: await db.collection('slots').countDocuments(),
  };
  check('second run creates no duplicate users, profiles or slots', afterRun2, afterRun1);
  check('exactly 50 BMDC-TEST fixture profiles remain', await db.collection('doctors').countDocuments({ registrationNumber: { $regex: /^BMDC-TEST-\d+$/ } }), 50);
  const relationsAfterRun2 = Object.fromEntries(
    await Promise.all(Object.keys(sentinelIds).map(async (name) => [name, await db.collection(name).countDocuments()])),
  );
  check('non-slot relation counts preserved after run 2', Object.fromEntries(Object.entries(relationsAfterRun2).filter(([name]) => name !== 'slots')), nonSlotRelationsBefore);
  check('slot count unchanged by second seed run', relationsAfterRun2.slots, afterRun1.slots);

  section('Hidden by default in development when flag is off');
  await startApi(SCRATCH_URI, { NODE_ENV: 'development', INCLUDE_TEST_FIXTURES: 'false' });
  const hidden = await search('limit=9&page=1');
  check('default catalogue excludes fixture profiles (total 0)', [hidden.total, hidden.items.length], [0, 0]);
  curatedDoctorId = seededDoctors[0]._id;
  curatedDoctorName = seededDoctors[0].name;
  check('direct profile hides fixture when flag off', (await getJson(`/api/doctors/${curatedDoctorId}`)).status, 404);
  const hiddenSlots = await getJson(`/api/slots/doctor/${curatedDoctorId}`);
  check('public availability hides fixture doctor slots when flag off', [hiddenSlots.status, hiddenSlots.json?.data?.items?.length], [200, 0]);
  const hiddenGeneric = await getJson(`/api/slots?doctorId=${curatedDoctorId}`);
  check('generic public slots endpoint hides fixture slots when flag off', [hiddenGeneric.status, hiddenGeneric.json?.data?.items?.length], [200, 0]);
  const hiddenAll = await getJson('/api/slots?limit=200');
  check('unscoped public slots listing hides fixture slots when flag off', [hiddenAll.status, hiddenAll.json?.data?.items?.length], [200, 0]);
  await stopApi();

  section('Development-only fixture visibility enabled');
  await startApi(SCRATCH_URI, { NODE_ENV: 'development', INCLUDE_TEST_FIXTURES: 'true' });

  // Uncurated E2E fixture with its own valid user must stay hidden even when enabled.
  const e2eUserId = new ObjectId();
  await db.collection('user').insertOne({
    _id: e2eUserId,
    name: 'Dr E2E Hidden',
    email: `e2e.hidden.${STAMP}@caresync.test`,
    emailVerified: true,
    role: 'OPERATOR',
    providerType: 'DOCTOR',
    verificationStatus: 'VERIFIED',
    status: 'ACTIVE',
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  const e2eDoctorId = `e2e-hidden-${STAMP}`;
  await db.collection('doctors').insertOne({
    ...seededDoctors[0],
    _id: e2eDoctorId,
    userId: e2eUserId.toString(),
    name: 'Dr E2E Hidden',
    registrationNumber: `BMDC-E2E-HIDDEN-${STAMP}`,
    isTestFixture: true,
    fixtureSource: 'e2e-automation',
  });

  // Give the uncurated fixture a valid upcoming slot to prove it stays hidden too.
  const hiddenFixtureSlotId = `hidden-fixture-slot-${STAMP}`;
  await db.collection('slots').insertOne({
    _id: hiddenFixtureSlotId,
    doctorId: e2eDoctorId,
    doctorUserId: e2eUserId.toString(),
    doctorName: 'Dr E2E Hidden',
    clinicId: null,
    departmentSlug: seededDoctors[0].departmentSlug,
    startAt: new Date(Date.now() + 7 * 86_400_000),
    endAt: new Date(Date.now() + 7 * 86_400_000 + 30 * 60_000),
    fee: 1500,
    mode: 'ONLINE',
    status: 'AVAILABLE',
    fixtureSource: 'e2e-automation',
    createdAt: new Date(),
    updatedAt: new Date(),
  });

  const visible = await search('limit=9&page=1');
  check('dev flag includes 50 curated fixtures', [visible.total, visible.totalPages, visible.items.length], [50, 6, 9]);
  const first = visible.items[0];
  check('public item strips fixture/internal fields', ['isTestFixture', 'fixtureSource', 'credentials', 'registrationNumber', 'verificationNotes', 'accountStatus'].some((k) => k in first), false);
  check('curated profiles are labelled as demo profiles', first.isDemoProfile, true);
  const paymentConfigDev = await getJson('/api/payments/config');
  check(
    'public payment config reports demo mode and test Stripe mode',
    [paymentConfigDev.status, paymentConfigDev.json?.data?.demoDoctorsEnabled, paymentConfigDev.json?.data?.liveMode],
    [200, true, false],
  );

  // Availability for five different fixture doctors.
  const fiveDoctors = seededDoctors.slice(0, 5);
  const availabilityByDoctor = new Map();
  for (const doctor of fiveDoctors) {
    const detail = await getJson(`/api/doctors/${doctor._id}`);
    const availability = await getJson(`/api/slots/doctor/${doctor._id}`);
    const items = availability.json?.data?.items ?? [];
    availabilityByDoctor.set(doctor._id, items);
    check(`detail + upcoming availability for ${doctor.name}`, [detail.status, detail.json?.data?.name, availability.status, items.length], [200, doctor.name, 200, 21]);
  }
  const sampleSlot = availabilityByDoctor.get(fiveDoctors[0]._id)[0];
  check(
    'public slot hides internal provider metadata',
    ['doctorUserId', 'fixtureSource', 'createdAt', 'updatedAt'].some((key) => key in sampleSlot),
    false,
  );
  const allAvailableSorted = [...availabilityByDoctor.values()].flat();
  check(
    'returned availability is AVAILABLE, upcoming and 30 minutes long in Dhaka hours',
    allAvailableSorted.every((slot) => {
      const start = new Date(slot.startAt);
      const end = new Date(slot.endAt);
      const { time } = dhakaDateParts(start);
      const [hour, minute] = time.split(':').map(Number);
      return (
        slot.status === 'AVAILABLE' &&
        start > new Date() &&
        end - start === 30 * 60_000 &&
        minute === 0 &&
        ((hour >= 9 && hour <= 12) || (hour >= 15 && hour <= 18))
      );
    }),
    true,
  );
  const genericDev = await getJson(`/api/slots?doctorId=${fiveDoctors[0]._id}`);
  check(
    'generic public slots endpoint matches doctor availability',
    genericDev.json?.data?.items?.length,
    21,
  );

  const detail = await getJson(`/api/doctors/${curatedDoctorId}`);
  check('direct profile visible with dev flag', [detail.status, detail.json?.data?.name, detail.json?.data?.isDemoProfile], [200, curatedDoctorName, true]);
  check('uncurated e2e fixture remains hidden even with dev flag', (await getJson(`/api/doctors/${e2eDoctorId}`)).status, 404);
  const e2eSlots = await getJson(`/api/slots/doctor/${e2eDoctorId}`);
  check('uncurated e2e fixture slots remain hidden even with dev flag', [e2eSlots.status, e2eSlots.json?.data?.items?.length], [200, 0]);
  const afterE2E = await search('limit=50&page=1');
  check('uncurated e2e fixture not counted in total', [afterE2E.total, afterE2E.items.some((i) => i._id === e2eDoctorId)], [50, false]);

  const ahsan = await search('q=Ahsan&limit=50');
  check('search filters fixture catalogue', [ahsan.total, ahsan.items.every((i) => /ahsan/i.test(i.name))], [1, true]);

  const cardiologyExpected = dataset.filter((d) => d.departmentSlug === 'cardiology').length;
  const cardiology = await search('department=cardiology&limit=50');
  check('department filter works', [cardiology.total, cardiology.items.every((i) => i.departmentSlug === 'cardiology')], [cardiologyExpected, true]);

  const feeExpected = dataset.filter((d) => d.consultationFee >= 1500 && d.consultationFee <= 2000).length;
  const feeRange = await search('minFee=1500&maxFee=2000&limit=50');
  check('fee range filter works', [feeRange.total, feeRange.items.every((i) => i.consultationFee >= 1500 && i.consultationFee <= 2000)], [feeExpected, true]);

  const asc = await search('sort=fee_asc&limit=50&page=1');
  const ascFees = asc.items.map((i) => i.consultationFee);
  check('fee_asc sorting works', ascFees.every((f, i) => i === 0 || ascFees[i - 1] <= f), true);
  const desc = await search('sort=fee_desc&limit=50&page=1');
  const descFees = desc.items.map((i) => i.consultationFee);
  check('fee_desc sorting works', descFees.every((f, i) => i === 0 || descFees[i - 1] >= f), true);

  const pageSize = 7;
  const totalPages = Math.ceil(50 / pageSize);
  const seen = new Set();
  let pageTotalsOk = true;
  for (let page = 1; page <= totalPages; page += 1) {
    const data = await search(`sort=rating_desc&limit=${pageSize}&page=${page}`);
    if (data.total !== 50 || data.totalPages !== totalPages || data.page !== page) pageTotalsOk = false;
    for (const item of data.items) seen.add(item._id);
  }
  check('pagination metadata accurate across all pages', pageTotalsOk, true);
  check('pagination covers all 50 fixtures once', [seen.size, [...seen].includes(e2eDoctorId)], [50, false]);

  section('Booking journey, slot removal, double-booking and cancellation');
  const patientA = makeClient();
  const patientB = makeClient();
  const signA = await patientA('POST', '/api/auth/sign-up/email', {
    body: {
      name: 'Fixture Journey A',
      email: `fixture.patient.a.${STAMP}@example.com`,
      password: 'Password123',
      providerType: 'PATIENT',
    },
  });
  const signB = await patientB('POST', '/api/auth/sign-up/email', {
    body: {
      name: 'Fixture Journey B',
      email: `fixture.patient.b.${STAMP}@example.com`,
      password: 'Password123',
      providerType: 'PATIENT',
    },
  });
  check('two patient accounts created for booking tests', [signA.status, signB.status], [200, 200]);

  const bookedSlots = [];
  for (let i = 0; i < fiveDoctors.length; i += 1) {
    const doctor = fiveDoctors[i];
    const slots = availabilityByDoctor.get(doctor._id);
    const chosen = slots[i % slots.length];
    bookedSlots.push({ doctor, chosen, appointmentId: null });

    const booking = await patientA('POST', '/api/appointments', {
      body: { slotId: chosen._id, mode: chosen.mode, reason: 'Availability integration test' },
    });
    bookedSlots[bookedSlots.length - 1].appointmentId = booking.json?.data?._id ?? null;
    check(`patient A books ${doctor.name} slot`, [booking.status, booking.json?.data?.slotId, booking.json?.data?.scheduledAt], [201, chosen._id, chosen.startAt]);

    const afterBooking = await getJson(`/api/slots/doctor/${doctor._id}`);
    const remaining = afterBooking.json?.data?.items ?? [];
    check(
      `${doctor.name} booked slot removed from public availability`,
      [remaining.length, remaining.some((slot) => slot._id === chosen._id)],
      [20, false],
    );

    const secondUser = await patientB('POST', '/api/appointments', {
      body: { slotId: chosen._id },
    });
    const activeAppointments = await db.collection('appointments').countDocuments({
      slotId: chosen._id,
      status: { $in: ['PENDING', 'CONFIRMED', 'IN_PROGRESS'] },
    });
    check(
      `second user cannot book ${doctor.name}'s slot`,
      [secondUser.status, activeAppointments],
      [409, 1],
    );
  }

  // Expired / cancelled slots must never appear in public availability.
  const expiredSlotId = `expired-slot-${STAMP}`;
  await db.collection('slots').insertOne({
    _id: expiredSlotId,
    doctorId: fiveDoctors[0]._id,
    doctorUserId: fiveDoctors[0].userId,
    doctorName: fiveDoctors[0].name,
    clinicId: null,
    departmentSlug: fiveDoctors[0].departmentSlug,
    startAt: new Date(Date.now() - 3_600_000),
    endAt: new Date(Date.now() - 1_800_000),
    fee: fiveDoctors[0].consultationFee,
    mode: 'ONLINE',
    status: 'AVAILABLE',
    fixtureSource: CURATED_SOURCE,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  const cancelledSlotId = `cancelled-slot-${STAMP}`;
  const futureStart = new Date(Date.now() + 30 * 86_400_000);
  await db.collection('slots').insertOne({
    _id: cancelledSlotId,
    doctorId: fiveDoctors[0]._id,
    doctorUserId: fiveDoctors[0].userId,
    doctorName: fiveDoctors[0].name,
    clinicId: null,
    departmentSlug: fiveDoctors[0].departmentSlug,
    startAt: futureStart,
    endAt: new Date(futureStart.getTime() + 30 * 60_000),
    fee: fiveDoctors[0].consultationFee,
    mode: 'ONLINE',
    status: 'CANCELLED',
    fixtureSource: CURATED_SOURCE,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  const filteredAvailability = await getJson(`/api/slots/doctor/${fiveDoctors[0]._id}`);
  const filteredIds = (filteredAvailability.json?.data?.items ?? []).map((slot) => slot._id);
  check(
    'expired and cancelled slots are not displayed',
    [filteredIds.includes(expiredSlotId), filteredIds.includes(cancelledSlotId), filteredIds.includes(bookedSlots[0].chosen._id)],
    [false, false, false],
  );

  // Cancelling an appointment releases its slot for another patient.
  const bookingIdToCancel = (
    await patientA('GET', '/api/appointments?scope=upcoming&limit=20')
  ).json?.data?.items?.find((item) => item.slotId === bookedSlots[0].chosen._id)?._id;
  const cancelRes = await patientA('POST', `/api/appointments/${bookingIdToCancel}/cancel`, {
    body: { reason: 'Availability test cancellation' },
  });
  check('patient A cancels booked appointment', cancelRes.status, 200);
  const released = await getJson(`/api/slots/doctor/${fiveDoctors[0]._id}`);
  check(
    'cancelled appointment releases slot back to availability',
    (released.json?.data?.items ?? []).some((slot) => slot._id === bookedSlots[0].chosen._id),
    true,
  );
  const rebook = await patientB('POST', '/api/appointments', {
    body: { slotId: bookedSlots[0].chosen._id },
  });
  check('released slot can be booked by another patient', rebook.status, 201);

  // Re-running the seed must not reset slots that are already BOOKED.
  const bookedRun = runSeed(SCRATCH_URI);
  check('seed rerun after bookings exits 0', bookedRun.status, 0);
  const stillBooked = await db.collection('slots').findOne({ _id: bookedSlots[0].chosen._id });
  check('seed rerun preserves existing BOOKED slot state', stillBooked?.status, 'BOOKED');
  await stopApi();

  section('Live-payment demo safety and fictional-clinical-data guards');
  await startApi(SCRATCH_URI, { NODE_ENV: 'development', INCLUDE_TEST_FIXTURES: 'true' });
  // First verify demo doctor cannot create clinical notes/prescriptions for a demo appointment.
  const demoDoctorUser = await db.collection('user').findOne({ _id: new ObjectId(fiveDoctors[0].userId) });
  const demoDoctorClient = makeClient();
  const demoDoctorSignIn = await demoDoctorClient('POST', '/api/auth/sign-in/email', {
    body: { email: demoDoctorUser.email, password: 'DoctorFixture123' },
  });
  check('demo practitioner fixture login succeeds for guard test', demoDoctorSignIn.status, 200);
  const demoAppointment = await db.collection('appointments').findOne({
    slotId: bookedSlots[0].chosen._id,
    status: 'PENDING',
  });
  await demoDoctorClient('PATCH', `/api/appointments/${demoAppointment._id}/status`, {
    body: { status: 'CONFIRMED' },
  });
  const inProgress = await demoDoctorClient('PATCH', `/api/appointments/${demoAppointment._id}/status`, {
    body: { status: 'IN_PROGRESS' },
  });
  check('demo appointment can move in progress for clinical guard test', inProgress.status, 200);
  const demoNote = await demoDoctorClient('POST', '/api/records/consultation-note', {
    body: {
      appointmentId: demoAppointment._id,
      diagnosis: 'Demo guard test diagnosis',
      notes: 'This note must never be persisted for a demo practitioner profile.',
    },
  });
  check('clinical note creation blocked for demo practitioner', [demoNote.status, demoNote.json?.success], [403, false]);
  const demoRx = await demoDoctorClient('POST', '/api/records/prescriptions', {
    body: {
      appointmentId: demoAppointment._id,
      items: [{ medicine: 'Demo Medicine', dosage: '1 tablet', duration: '1 day' }],
    },
  });
  check('prescription creation blocked for demo practitioner', [demoRx.status, demoRx.json?.success], [403, false]);
  check(
    'no clinical records or prescriptions persisted for demo practitioner',
    [
      await db.collection('records').countDocuments({ appointmentId: demoAppointment._id }),
      await db.collection('prescriptions').countDocuments({ appointmentId: demoAppointment._id }),
    ],
    [0, 0],
  );
  await stopApi();

  await startApi(SCRATCH_URI, {
    NODE_ENV: 'production',
    ENABLE_DEMO_DOCTORS: 'true',
    INCLUDE_TEST_FIXTURES: 'false',
    STRIPE_SECRET_KEY: 'sk_live_placeholder_for_demo_guard_test',
  });
  const liveConfig = await getJson('/api/payments/config');
  check(
    'live Stripe configuration is detected',
    [liveConfig.json?.data?.stripeEnabled, liveConfig.json?.data?.liveMode],
    [true, true],
  );
  const blockedCheckout = await patientA('POST', '/api/payments/checkout', {
    body: { appointmentId: bookedSlots[1].appointmentId },
  });
  check('demo appointment checkout blocked in live mode', [blockedCheckout.status, blockedCheckout.json?.success], [403, false]);

  const doctorSix = seededDoctors[6];
  const doctorSixSlots = (await getJson(`/api/slots/doctor/${doctorSix._id}`)).json?.data?.items ?? [];
  const blockedBooking = await patientB('POST', '/api/appointments', {
    body: { slotId: doctorSixSlots[0]._id },
  });
  check('demo doctor booking blocked in live mode', [blockedBooking.status, blockedBooking.json?.success], [403, false]);
  const stillAvailable = await db.collection('slots').findOne({ _id: doctorSixSlots[0]._id });
  check('blocked live-mode booking leaves slot AVAILABLE', stillAvailable?.status, 'AVAILABLE');
  await stopApi();

  section('Production guards force fixtures hidden');
  await startApi(SCRATCH_URI, { NODE_ENV: 'production', INCLUDE_TEST_FIXTURES: 'true' });
  const prod = await search('limit=50&page=1');
  check('production NODE_ENV ignores INCLUDE_TEST_FIXTURES', [prod.total, prod.items.length], [0, 0]);
  check('production direct profile hides fixture', (await getJson(`/api/doctors/${curatedDoctorId}`)).status, 404);
  const prodSlots = await getJson(`/api/slots/doctor/${curatedDoctorId}`);
  check('production availability hides fixture slots', [prodSlots.status, prodSlots.json?.data?.items?.length], [200, 0]);
  const prodGenericSlots = await getJson(`/api/slots?doctorId=${curatedDoctorId}`);
  check('production generic slots endpoint hides fixture slots', [prodGenericSlots.status, prodGenericSlots.json?.data?.items?.length], [200, 0]);
  await stopApi();

  await startApi(SCRATCH_URI, { NODE_ENV: 'development', VERCEL_ENV: 'production', INCLUDE_TEST_FIXTURES: 'true' });
  const vercel = await search('limit=50&page=1');
  check('Vercel runtime ignores INCLUDE_TEST_FIXTURES', [vercel.total, vercel.items.length], [0, 0]);
  const vercelSlots = await getJson(`/api/slots/doctor/${curatedDoctorId}`);
  check('Vercel runtime hides fixture slots', [vercelSlots.status, vercelSlots.json?.data?.items?.length], [200, 0]);
  await stopApi();

  section('Explicit ENABLE_DEMO_DOCTORS production demo visibility');
  await startApi(SCRATCH_URI, {
    NODE_ENV: 'production',
    ENABLE_DEMO_DOCTORS: 'true',
    INCLUDE_TEST_FIXTURES: 'false',
  });
  const prodDemo = await search('limit=50&page=1');
  check(
    'production with ENABLE_DEMO_DOCTORS shows only 50 curated demo profiles',
    [prodDemo.total, prodDemo.items.length, prodDemo.items.every((i) => i.isDemoProfile === true)],
    [50, 50, true],
  );
  check(
    'demo production search strips internal fixture fields',
    ['isTestFixture', 'fixtureSource', 'verificationNotes', 'accountStatus'].some((key) => key in prodDemo.items[0]),
    false,
  );
  const prodDemoSlots = await getJson(`/api/slots/doctor/${curatedDoctorId}`);
  check(
    'production demo profile has upcoming availability',
    prodDemoSlots.status === 200 && (prodDemoSlots.json?.data?.items?.length ?? 0) > 0,
    true,
  );
  check('production E2E fixture stays hidden with demo enabled', (await getJson(`/api/doctors/${e2eDoctorId}`)).status, 404);
  check(
    'production E2E fixture slots stay hidden with demo enabled',
    (await getJson(`/api/slots/doctor/${e2eDoctorId}`)).json?.data?.items?.length,
    0,
  );
  const prodDemoDetail = await getJson(`/api/doctors/${curatedDoctorId}`);
  check('production direct demo profile labelled', [prodDemoDetail.status, prodDemoDetail.json?.data?.isDemoProfile], [200, true]);
  await stopApi();

  await startApi(SCRATCH_URI, {
    NODE_ENV: 'development',
    VERCEL_ENV: 'production',
    ENABLE_DEMO_DOCTORS: 'true',
    INCLUDE_TEST_FIXTURES: 'false',
  });
  const vercelDemo = await search('limit=50&page=1');
  check(
    'Vercel runtime with explicit demo flag shows curated demo profiles only',
    [vercelDemo.total, vercelDemo.items.every((i) => i.isDemoProfile === true), vercelDemo.items.some((i) => i._id === e2eDoctorId)],
    [50, true, false],
  );
  await stopApi();

  section('Real-profile collision is skipped without overwrite');
  const collisionClient = new MongoClient(COLLISION_URI);
  await collisionClient.connect();
  const collisionDb = collisionClient.db(COLLISION_DB);
  // Copy the six real department records, then create a real doctor whose
  // registration number collides with dataset record #1.
  const collisionDepts = await db.collection('departments').find({}).toArray();
  if (collisionDepts.length > 0) await collisionDb.collection('departments').insertMany(collisionDepts);
  const collisionReg = dataset[0].registrationNumber;
  const collisionRealUser = new ObjectId();
  await collisionDb.collection('user').insertOne({
    _id: collisionRealUser,
    name: 'Dr Real Collision',
    email: `real.collision.${STAMP}@example.com`,
    emailVerified: true,
    role: 'OPERATOR',
    providerType: 'DOCTOR',
    verificationStatus: 'VERIFIED',
    status: 'ACTIVE',
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  const collisionDoctorId = `real-collision-${STAMP}`;
  const collisionDept = collisionDepts.find((d) => d.slug === dataset[0].departmentSlug);
  await collisionDb.collection('doctors').insertOne({
    _id: collisionDoctorId,
    userId: collisionRealUser.toString(),
    name: 'Dr Real Collision',
    headline: dataset[0].headline,
    departmentId: collisionDept._id,
    departmentSlug: collisionDept.slug,
    specialty: dataset[0].specialty,
    qualifications: dataset[0].qualifications,
    registrationNumber: collisionReg,
    experienceYears: dataset[0].experienceYears,
    consultationFee: dataset[0].consultationFee,
    bio: dataset[0].bio,
    city: dataset[0].city,
    area: dataset[0].area,
    clinicId: null,
    clinicName: null,
    modes: dataset[0].modes,
    languages: dataset[0].languages,
    imageUrl: null,
    verificationStatus: 'VERIFIED',
    verificationNotes: null,
    credentials: [],
    accountStatus: 'ACTIVE',
    isTestFixture: false,
    fixtureSource: null,
    ratingAvg: 0,
    ratingCount: 0,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  const collisionBefore = await collisionDb.collection('doctors').findOne({ _id: collisionDoctorId });
  const collisionRun = runSeed(COLLISION_URI);
  check('collision run reports skipped record (non-zero exit)', collisionRun.status !== 0, true);
  const collisionAfter = await collisionDb.collection('doctors').findOne({ _id: collisionDoctorId });
  check('real colliding profile untouched', [collisionAfter.name, collisionAfter.isTestFixture, collisionAfter.bio], [collisionBefore.name, false, collisionBefore.bio]);
  check('no fixture emitted for colliding registration', await collisionDb.collection('doctors').countDocuments({ registrationNumber: collisionReg }), 1);
  check('remaining 49 dataset fixtures created', await collisionDb.collection('doctors').countDocuments({ registrationNumber: { $regex: /^BMDC-TEST-\d+$/ }, isTestFixture: true }), 49);
  check('availability generated for the 49 fixture doctors only', await collisionDb.collection('slots').countDocuments({ fixtureSource: CURATED_SOURCE }), 49 * 21);
  await collisionClient.close();

  console.log('\n================================');
  console.log(` PASSED: ${passed}    FAILED: ${failed}`);
  console.log('================================');
  if (failed > 0) {
    console.log(logs.join('').slice(-3000));
    process.exitCode = 1;
  }
}

try {
  await main();
} catch (error) {
  console.error('VERIFY DOCTOR FIXTURES ERROR:', error);
  console.error(logs.join('').slice(-3000));
  process.exitCode = 1;
} finally {
  await stopApi();
  const admin = new MongoClient(scratchUri(parsedEnv.MONGODB_URI, 'test'));
  await admin.connect().catch(() => undefined);
  await admin.db(SCRATCH_DB).dropDatabase().catch(() => undefined);
  await admin.db(COLLISION_DB).dropDatabase().catch(() => undefined);
  await admin.close().catch(() => undefined);
  await dbClient.close().catch(() => undefined);
}
