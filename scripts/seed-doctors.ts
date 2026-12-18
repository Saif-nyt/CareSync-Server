/**
 * Idempotent importer for the 50-doctor sample/test dataset.
 *
 * Creates real Better Auth user accounts (OPERATOR / DOCTOR, VERIFIED, ACTIVE)
 * and valid doctor profiles referencing the actual department records, while
 * marking every profile as a development test fixture. It never overwrites
 * real (non-fixture) accounts or profiles and never deletes appointments,
 * reviews, records, slots or payments.
 *
 * Usage:
 *   npm run seed:doctors                 # dry-run against the local DB
 *   npm run seed:doctors -- --apply      # import/repair local development DB
 *
 *   # Non-local target (for example staging) requires explicit opt-in:
 *   MONGODB_URI="<uri>" npm run seed:doctors -- --apply --allow-non-local
 *
 * Fixture visibility in the public catalogue is controlled separately by the
 * non-production-only INCLUDE_TEST_FIXTURES environment flag.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ObjectId } from 'mongodb';
import { z } from 'zod';

import { auth } from '../src/config/auth.js';
import { connectDatabase, disconnectDatabase, env } from '../src/config/index.js';
import { COLLECTIONS, db, users } from '../src/db/collections.js';
import { ensureIndexes } from '../src/db/indexes.js';
import { CURATED_FIXTURE_SOURCE, type DoctorDocument } from '../src/modules/doctors/index.js';
import type { SlotDocument } from '../src/modules/slots/index.js';
import { combineDateTime, formatPracticeDate, PRACTICE_TIME_ZONE } from '../src/modules/slots/slots.schema.js';
import { newId } from '../src/utils/index.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_DATASET = path.join(root, 'scripts', 'data', 'sample-doctors.json');

const args = new Set(process.argv.slice(2));
const APPLY = args.has('--apply');
const ALLOW_NON_LOCAL = args.has('--allow-non-local');
const datasetArgIndex = process.argv.indexOf('--dataset');
const datasetArg = datasetArgIndex !== -1 ? process.argv[datasetArgIndex + 1] : undefined;
const datasetPath = datasetArg ? path.resolve(datasetArg) : DEFAULT_DATASET;

const doctorSeedSchema = z.object({
  name: z.string().trim().min(2).max(160),
  headline: z.string().trim().min(3).max(160),
  departmentSlug: z.string().trim().min(2).max(80),
  specialty: z.string().trim().min(2).max(80),
  qualifications: z.array(z.string().trim().min(1)).min(1),
  registrationNumber: z.string().trim().min(3).max(60),
  experienceYears: z.number().int().min(0).max(70),
  consultationFee: z.number().min(0).max(100_000),
  bio: z.string().trim().min(20).max(1200),
  city: z.string().trim().min(2).max(80),
  area: z.string().trim().min(2).max(80),
  modes: z.array(z.enum(['ONLINE', 'IN_PERSON'])).min(1),
  languages: z.array(z.string().trim().min(2)).min(1),
  credentials: z
    .array(z.object({ label: z.string(), url: z.string() }))
    .optional()
    .default([]),
  ratingAvg: z.number().min(0).max(5).optional().default(0),
  ratingCount: z.number().int().min(0).optional().default(0),
  joinedAt: z.string().optional(),
});

type DoctorSeed = z.infer<typeof doctorSeedSchema>;

const SLOT_DURATION_MINUTES = 30;
const SLOT_AVAILABILITY_DAYS = 7;
const SLOT_SCHEDULES: ReadonlyArray<ReadonlyArray<string>> = [
  ['09:00', '10:00', '11:00'],
  ['16:00', '17:00', '18:00'],
  ['10:00', '11:00', '12:00'],
  ['15:00', '16:00', '17:00'],
];
// Bangladesh working week: Sunday–Thursday (Friday/Saturday weekend).
const WEEKEND_DAYS = new Set([5, 6]);

/** Next `count` working dates (YYYY-MM-DD) in the practice timezone, starting tomorrow. */
function upcomingPracticeDates(from: Date, count: number): string[] {
  const [year = 1970, month = 1, day = 1] = formatPracticeDate(from).split('-').map(Number);
  const anchor = Date.UTC(year, month - 1, day);
  const dates: string[] = [];
  for (let offset = 1; dates.length < count && offset <= count + 30; offset += 1) {
    const candidate = new Date(anchor + offset * 86_400_000);
    if (WEEKEND_DAYS.has(candidate.getUTCDay())) continue;
    dates.push(candidate.toISOString().slice(0, 10));
  }
  return dates;
}

function fixtureEmail(index: number): string {
  // Reserved, non-deliverable fixture domain — cannot collide with real users.
  return `doctor${String(index + 1).padStart(2, '0')}@caresync.test`;
}

function isLocalMongo(uri: string): boolean {
  try {
    const host = new URL(uri).hostname;
    return ['localhost', '127.0.0.1', '::1'].includes(host);
  } catch {
    return false;
  }
}

function safeTarget(uri: string): { host: string; database: string } {
  try {
    const url = new URL(uri);
    return { host: url.hostname, database: url.pathname.replace(/^\//, '') || '(default)' };
  } catch {
    return { host: '(unknown)', database: '(unknown)' };
  }
}

async function main(): Promise<void> {
  if (!env.MONGODB_URI) throw new Error('MONGODB_URI is not configured.');
  if (!isLocalMongo(env.MONGODB_URI) && !ALLOW_NON_LOCAL) {
    throw new Error(
      'Refusing to modify a non-local database without --allow-non-local. Re-run with the explicit flag if intended.',
    );
  }

  const localTarget = isLocalMongo(env.MONGODB_URI);
  const providedFixturePassword = process.env.SEED_DOCTOR_PASSWORD;
  if (APPLY && !localTarget && !providedFixturePassword) {
    throw new Error(
      'SEED_DOCTOR_PASSWORD is required when applying demo accounts to a non-local database.',
    );
  }
  const fixturePassword = providedFixturePassword ?? 'DoctorFixture123';
  if (
    fixturePassword.length < 6 ||
    !/[a-z]/.test(fixturePassword) ||
    !/[A-Z]/.test(fixturePassword)
  ) {
    throw new Error(
      'SEED_DOCTOR_PASSWORD must be at least 6 characters with uppercase and lowercase letters.',
    );
  }

  const raw = JSON.parse(fs.readFileSync(datasetPath, 'utf8')) as unknown;
  if (!Array.isArray(raw)) throw new Error('Dataset must be a JSON array.');
  const dataset: DoctorSeed[] = [];
  const invalid: string[] = [];
  raw.forEach((entry, index) => {
    const parsed = doctorSeedSchema.safeParse(entry);
    if (parsed.success) dataset.push(parsed.data);
    else invalid.push(`record ${index + 1}: ${parsed.error.issues[0]?.message ?? 'invalid'}`);
  });
  if (invalid.length > 0) throw new Error(`Invalid dataset records:\n${invalid.join('\n')}`);

  const registrationNumbers = new Set(dataset.map((d) => d.registrationNumber));
  if (registrationNumbers.size !== dataset.length) {
    throw new Error('Dataset contains duplicate registration numbers.');
  }

  await connectDatabase();
  await ensureIndexes();

  const database = db();
  const doctors = database.collection<DoctorDocument>(COLLECTIONS.doctors);
  const departmentsCollection = database.collection<{ _id: string; slug: string; name: string }>(
    COLLECTIONS.departments,
  );

  const target = safeTarget(env.MONGODB_URI);
  console.log(
    `[seed-doctors] mode=${APPLY ? 'APPLY' : 'DRY-RUN'} target=${target.host}/${target.database} dataset=${dataset.length} records`,
  );

  const departmentDocs = await departmentsCollection.find({}).toArray();
  const departmentBySlug = new Map(departmentDocs.map((d) => [d.slug, d]));
  const requiredSlugs = [...new Set(dataset.map((d) => d.departmentSlug))].sort();
  const missingSlugs = requiredSlugs.filter((slug) => !departmentBySlug.has(slug));
  if (missingSlugs.length > 0) {
    throw new Error(`Missing department records for slugs: ${missingSlugs.join(', ')}`);
  }
  const departmentMapping = Object.fromEntries(
    requiredSlugs.map((slug) => [slug, departmentBySlug.get(slug)!._id]),
  );
  console.log('[seed-doctors] department mapping:', JSON.stringify(departmentMapping));

  const relationCollections = [
    COLLECTIONS.appointments,
    COLLECTIONS.reviews,
    COLLECTIONS.records,
    COLLECTIONS.payments,
  ] as const;
  const beforeRelations = Object.fromEntries(
    await Promise.all(
      relationCollections.map(async (name) => [name, await database.collection(name).countDocuments()]),
    ),
  );
  const slotsCollection = database.collection<SlotDocument>(COLLECTIONS.slots);
  const beforeSlotIds = (
    await slotsCollection.find({}, { projection: { _id: 1 } }).toArray()
  ).map((slot) => String(slot._id));

  let usersCreated = 0;
  let usersExisting = 0;
  let profilesCreated = 0;
  let profilesUpdated = 0;
  let skipped = 0;
  const failures: string[] = [];

  for (let index = 0; index < dataset.length; index += 1) {
    const record = dataset[index]!;
    const email = fixtureEmail(index);
    const departmentId = departmentBySlug.get(record.departmentSlug)!._id;
    const now = new Date();
    const joinedAt = record.joinedAt ? new Date(record.joinedAt) : now;

    try {
      const matchingProfiles = await doctors
        .find({ registrationNumber: record.registrationNumber })
        .toArray();
      if (matchingProfiles.some((profile) => profile.isTestFixture !== true)) {
        skipped += 1;
        failures.push(`${record.registrationNumber}: existing real doctor profile not overwritten`);
        continue;
      }
      const existingProfile = matchingProfiles[0];

      const existingUser = await users().findOne({ email });

      if (existingUser && !existingUser.email.toLowerCase().endsWith('@caresync.test')) {
        skipped += 1;
        failures.push(`${record.registrationNumber}: email collision with non-fixture account`);
        continue;
      }

      let userId: string;
      if (existingUser) {
        usersExisting += 1;
        userId = existingUser._id.toString();
      } else if (!APPLY) {
        usersCreated += 1;
        userId = '(dry-run-user-id)';
      } else {
        const created = await auth.api.signUpEmail({
          body: {
            name: record.name,
            email,
            password: fixturePassword,
            providerType: 'DOCTOR',
          } as NonNullable<Parameters<typeof auth.api.signUpEmail>[0]>['body'],
        });
        if (!created?.user?.id) throw new Error('Better Auth did not return a user id');
        userId = created.user.id;
        usersCreated += 1;
      }

      if (APPLY) {
        await users().updateOne(
          { email },
          {
            $set: {
              name: record.name,
              role: 'OPERATOR',
              providerType: 'DOCTOR',
              verificationStatus: 'VERIFIED',
              status: 'ACTIVE',
              emailVerified: true,
              updatedAt: now,
            },
          },
        );

        // signUpEmail may create a session; fixture accounts do not need one.
        const idFilters: Array<string | ObjectId> = [userId];
        if (ObjectId.isValid(userId)) idFilters.push(new ObjectId(userId));
        await database
          .collection(COLLECTIONS.session)
          .deleteMany({ userId: { $in: idFilters } })
          .catch(() => undefined);
      }

      const fields: Omit<DoctorDocument, '_id' | 'createdAt'> = {
        userId,
        name: record.name,
        headline: record.headline,
        departmentId,
        departmentSlug: record.departmentSlug,
        specialty: record.specialty,
        qualifications: record.qualifications,
        registrationNumber: record.registrationNumber,
        experienceYears: record.experienceYears,
        consultationFee: record.consultationFee,
        bio: record.bio,
        city: record.city,
        area: record.area,
        clinicId: null,
        clinicName: null,
        modes: record.modes,
        languages: record.languages,
        imageUrl: null,
        verificationStatus: 'VERIFIED',
        verificationNotes:
          'Synthetic test fixture only. Not a real doctor; credentials and verification are fictional.',
        credentials: record.credentials,
        accountStatus: 'ACTIVE',
        isTestFixture: true,
        fixtureSource: CURATED_FIXTURE_SOURCE,
        ratingAvg: record.ratingAvg,
        ratingCount: record.ratingCount,
        updatedAt: now,
      };

      if (existingProfile) {
        profilesUpdated += 1;
        if (APPLY) {
          await doctors.updateOne(
            { _id: existingProfile._id },
            { $set: fields },
          );
        }
      } else {
        profilesCreated += 1;
        if (APPLY) {
          await doctors.insertOne({
            _id: newId(),
            ...fields,
            createdAt: joinedAt,
          });
        }
      }
    } catch (error) {
      failures.push(
        `${record.registrationNumber}: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
    }
  }

  const seededDoctors = await doctors
    .find({ registrationNumber: { $regex: /^BMDC-TEST-\d+$/ } })
    .toArray();
  const seededDoctorByRegistration = new Map(
    seededDoctors.map((doctor) => [doctor.registrationNumber, doctor]),
  );

  // Idempotent test availability: every curated fixture doctor gets multiple
  // future, non-overlapping 30-minute slots across the upcoming working week.
  // Existing slots (including BOOKED ones) are never overwritten or released.
  let slotsPlanned = 0;
  let slotsCreated = 0;
  let slotsExisting = 0;
  const availabilityDates = upcomingPracticeDates(new Date(), SLOT_AVAILABILITY_DAYS);

  for (let index = 0; index < dataset.length; index += 1) {
    const record = dataset[index]!;
    const doctor = seededDoctorByRegistration.get(record.registrationNumber);
    if (
      !doctor ||
      doctor.isTestFixture !== true ||
      doctor.fixtureSource !== CURATED_FIXTURE_SOURCE ||
      doctor.modes.length === 0
    ) {
      continue;
    }

    const schedule = SLOT_SCHEDULES[index % SLOT_SCHEDULES.length]!;
    for (let dayIndex = 0; dayIndex < availabilityDates.length; dayIndex += 1) {
      const date = availabilityDates[dayIndex]!;
      for (let slotIndex = 0; slotIndex < schedule.length; slotIndex += 1) {
        const startAt = combineDateTime(date, schedule[slotIndex]!);
        if (startAt.getTime() <= Date.now()) continue;
        const endAt = new Date(startAt.getTime() + SLOT_DURATION_MINUTES * 60_000);
        const mode = doctor.modes[(dayIndex + slotIndex) % doctor.modes.length] ?? 'ONLINE';

        if (!APPLY) {
          slotsPlanned += 1;
          continue;
        }

        const now = new Date();
        const result = await slotsCollection.updateOne(
          { doctorId: doctor._id, startAt },
          {
            $setOnInsert: {
              _id: newId(),
              doctorId: doctor._id,
              doctorUserId: doctor.userId,
              doctorName: doctor.name,
              clinicId: doctor.clinicId ?? null,
              departmentSlug: doctor.departmentSlug,
              startAt,
              endAt,
              fee: doctor.consultationFee,
              mode,
              status: 'AVAILABLE',
              fixtureSource: CURATED_FIXTURE_SOURCE,
              createdAt: now,
              updatedAt: now,
            },
          },
          { upsert: true },
        );
        if (result.upsertedCount > 0) slotsCreated += 1;
        else slotsExisting += 1;
      }
    }
  }

  // Verification summary
  const linkedUserOids = seededDoctors
    .map((d) => (ObjectId.isValid(String(d.userId)) ? new ObjectId(String(d.userId)) : null))
    .filter((id): id is ObjectId => id !== null);
  const seededUsers = await users().find({ _id: { $in: linkedUserOids } }).toArray();
  const seededUsersById = new Map(seededUsers.map((u) => [String(u._id), u]));
  const validUserRefs = seededDoctors.filter((d) => seededUsersById.has(String(d.userId))).length;
  const validUserRoles = seededDoctors.filter((d) => {
    const u = seededUsersById.get(String(d.userId));
    return (
      Boolean(u) &&
      u!.role === 'OPERATOR' &&
      u!.providerType === 'DOCTOR' &&
      u!.verificationStatus === 'VERIFIED' &&
      (u!.status ?? 'ACTIVE') === 'ACTIVE'
    );
  }).length;
  const validDepartments = seededDoctors.filter((d) =>
    departmentDocs.some((dep) => dep._id === d.departmentId && dep.slug === d.departmentSlug),
  ).length;
  const distinctUserIds = new Set(seededDoctors.map((d) => String(d.userId))).size;
  const distinctRegs = new Set(seededDoctors.map((d) => d.registrationNumber)).size;
  const fixtureMarked = seededDoctors.filter(
    (d) => d.isTestFixture === true && d.fixtureSource === CURATED_FIXTURE_SOURCE,
  ).length;
  const verifiedActive = seededDoctors.filter(
    (d) => d.verificationStatus === 'VERIFIED' && d.accountStatus === 'ACTIVE',
  ).length;
  const complete = seededDoctors.filter(
    (d) =>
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
      d.consultationFee >= 0,
  ).length;
  const afterRelations = Object.fromEntries(
    await Promise.all(
      relationCollections.map(async (name) => [name, await database.collection(name).countDocuments()]),
    ),
  );
  const existingSlotsPreserved =
    beforeSlotIds.length === 0 ||
    (await slotsCollection.countDocuments({ _id: { $in: beforeSlotIds } })) === beforeSlotIds.length;
  const relationsPreserved =
    JSON.stringify(beforeRelations) === JSON.stringify(afterRelations) && existingSlotsPreserved;

  const seededDoctorIds = seededDoctors.map((doctor) => doctor._id);
  const seededDoctorById = new Map(seededDoctors.map((doctor) => [doctor._id, doctor]));
  const seededFixtureSlots = await slotsCollection
    .find({ doctorId: { $in: seededDoctorIds } })
    .sort({ startAt: 1 })
    .toArray();
  const now = new Date();
  const futureAvailableSlots = seededFixtureSlots.filter(
    (slot) => slot.startAt.getTime() > now.getTime() && slot.status === 'AVAILABLE',
  );
  const futureSlotsByDoctor = new Map<string, SlotDocument[]>();
  for (const slot of futureAvailableSlots) {
    const list = futureSlotsByDoctor.get(slot.doctorId) ?? [];
    list.push(slot);
    futureSlotsByDoctor.set(slot.doctorId, list);
  }
  const futureCountsPerDoctor = seededDoctors.map(
    (doctor) => futureSlotsByDoctor.get(doctor._id)?.length ?? 0,
  );
  const overlappingFutureSlots = [...futureSlotsByDoctor.values()].reduce((total, slots) => {
    const sorted = [...slots].sort((a, b) => a.startAt.getTime() - b.startAt.getTime());
    return (
      total +
      sorted.filter((slot, index) => index > 0 && slot.startAt.getTime() < sorted[index - 1]!.endAt.getTime())
        .length
    );
  }, 0);
  const validSlotLinks = seededFixtureSlots.filter((slot) => {
    const doctor = seededDoctorById.get(slot.doctorId);
    if (!doctor) return false;
    const durationMinutes = (slot.endAt.getTime() - slot.startAt.getTime()) / 60_000;
    return (
      slot.doctorUserId === doctor.userId &&
      slot.doctorName === doctor.name &&
      slot.departmentSlug === doctor.departmentSlug &&
      slot.fee === doctor.consultationFee &&
      doctor.modes.includes(slot.mode) &&
      slot.endAt.getTime() > slot.startAt.getTime() &&
      durationMinutes === SLOT_DURATION_MINUTES &&
      slot.fixtureSource === CURATED_FIXTURE_SOURCE &&
      slot.status === 'AVAILABLE'
    );
  }).length;

  const summary = {
    mode: APPLY ? 'apply' : 'dry-run',
    target: `${target.host}/${target.database}`,
    datasetRecords: dataset.length,
    usersCreated,
    usersExisting,
    profilesCreated,
    profilesUpdated,
    skipped,
    failed: failures.length,
    failures: failures.slice(0, 10),
    departmentMapping,
    availability: {
      timezone: PRACTICE_TIME_ZONE,
      plannedSlots: slotsPlanned,
      slotsCreated,
      slotsExisting,
      slotDurationMinutes: SLOT_DURATION_MINUTES,
      upcomingWorkingDates: availabilityDates,
      fixtureSlotsTotal: seededFixtureSlots.length,
      futureAvailableSlots: futureAvailableSlots.length,
      doctorsWithFutureAvailableSlots: futureSlotsByDoctor.size,
      minFutureSlotsPerDoctor: futureCountsPerDoctor.length ? Math.min(...futureCountsPerDoctor) : 0,
      maxFutureSlotsPerDoctor: futureCountsPerDoctor.length ? Math.max(...futureCountsPerDoctor) : 0,
      validSlotLinks,
      overlappingFutureSlots,
      existingSlotsPreserved,
      slotCountBefore: beforeSlotIds.length,
      slotCountAfter: await slotsCollection.countDocuments(),
    },
    verification: {
      seededDoctorProfiles: seededDoctors.length,
      seededFixtureUsers: seededUsers.length,
      validUserReferences: validUserRefs,
      validOperatorDoctorActiveUsers: validUserRoles,
      validDepartmentReferences: validDepartments,
      distinctUserIds,
      distinctRegistrationNumbers: distinctRegs,
      markedIsTestFixture: fixtureMarked,
      verifiedActiveProfiles: verifiedActive,
      completeEligibleProfiles: complete,
      relationsPreserved,
      relationCounts: afterRelations,
    },
    fixtureVisibility: env.includeTestFixtures
      ? 'enabled for this process (development only; production guard active)'
      : 'hidden by default (set INCLUDE_TEST_FIXTURES=true in non-production .env to show curated fixtures in development)',
  };

  console.log(JSON.stringify(summary, null, 2));

  if (!relationsPreserved) {
    throw new Error('Related record counts changed unexpectedly — investigate before continuing.');
  }
  if (failures.length > 0) {
    process.exitCode = 1;
  }
}

main()
  .catch((error: unknown) => {
    console.error('[seed-doctors] FAILED:', error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await disconnectDatabase().catch(() => undefined);
  });
