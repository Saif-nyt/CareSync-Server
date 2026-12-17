/**
 * Startup seeding.
 *
 * Two things are seeded, both idempotent:
 *   1. the six departments required by the assignment brief, and
 *   2. an administrator account, created only when `ADMIN_EMAIL` and
 *      `ADMIN_PASSWORD` are configured. Credentials are never hardcoded.
 */

import { auth } from '../config/auth.js';
import { env } from '../config/index.js';
import { COLLECTIONS, db, userFilter, users } from '../db/collections.js';
import { seedDepartments } from '../modules/departments/index.js';
import { logger } from '../utils/index.js';

export async function seedAdministrator(): Promise<void> {
  if (!env.adminSeedEnabled) {
    logger.warn(
      'Admin seed skipped: set ADMIN_EMAIL and ADMIN_PASSWORD to provision the demo administrator.',
    );
    return;
  }

  const email = env.ADMIN_EMAIL as string;
  const password = env.ADMIN_PASSWORD as string;

  const existing = await users().findOne({ email: email.toLowerCase() });

  if (existing) {
    if (existing.role !== 'ADMIN') {
      await users().updateOne(
        userFilter(existing._id.toHexString()),
        { $set: { role: 'ADMIN', status: 'ACTIVE', updatedAt: new Date() } },
      );
      logger.info(`Promoted existing account ${email} to ADMIN.`);
    }
    return;
  }

  try {
    await auth.api.signUpEmail({
      body: { name: 'CareSync Administrator', email, password },
    });
  } catch (error) {
    logger.error('Could not create the administrator account', error);
    return;
  }

  await users().updateOne(
    { email: email.toLowerCase() },
    {
      $set: {
        role: 'ADMIN',
        providerType: 'PATIENT',
        verificationStatus: 'NOT_REQUIRED',
        status: 'ACTIVE',
        updatedAt: new Date(),
      },
    },
  );

  logger.info(`Administrator account provisioned for ${email}.`);
}

export async function runSeeds(): Promise<void> {
  const departmentsCreated = await seedDepartments();
  if (departmentsCreated > 0) {
    logger.info(`Seeded ${departmentsCreated} department(s).`);
  }

  await seedAdministrator();

  const counts = await Promise.all([
    db().collection(COLLECTIONS.doctors).countDocuments(),
    db().collection(COLLECTIONS.slots).countDocuments(),
    db().collection(COLLECTIONS.appointments).countDocuments(),
  ]);

  logger.info(
    `Data present — practitioners: ${counts[0]}, slots: ${counts[1]}, appointments: ${counts[2]}`,
  );
}