import { COLLECTIONS } from '../../db/collections.js';
import { db } from '../../db/collections.js';
import { newId } from '../../utils/index.js';
import { ApiError } from '../../utils/index.js';
import {
  SEED_DEPARTMENTS,
  type CreateDepartmentInput,
  type DepartmentDocument,
  type UpdateDepartmentInput,
} from './departments.schema.js';

const collection = () => db().collection<DepartmentDocument>(COLLECTIONS.departments);

export async function listDepartments(): Promise<DepartmentDocument[]> {
  return collection().find().sort({ name: 1 }).toArray();
}

export async function getDepartmentBySlug(slug: string): Promise<DepartmentDocument | null> {
  return collection().findOne({ slug });
}

export async function getDepartmentById(id: string): Promise<DepartmentDocument | null> {
  return collection().findOne({ _id: id });
}

export async function createDepartment(input: CreateDepartmentInput): Promise<DepartmentDocument> {
  const existing = await getDepartmentBySlug(input.slug);
  if (existing) {
    throw ApiError.conflict(`A department with the slug "${input.slug}" already exists.`);
  }

  const now = new Date();
  const document: DepartmentDocument = {
    _id: newId(),
    name: input.name,
    slug: input.slug,
    tagline: input.tagline,
    description: input.description,
    icon: input.icon,
    conditions: input.conditions,
    createdAt: now,
    updatedAt: now,
  };

  await collection().insertOne(document);
  return document;
}

export async function updateDepartment(
  id: string,
  input: UpdateDepartmentInput,
): Promise<DepartmentDocument> {
  const patch: Partial<DepartmentDocument> = { ...input, updatedAt: new Date() };

  if (input.slug) {
    const clash = await getDepartmentBySlug(input.slug);
    if (clash && clash._id !== id) {
      throw ApiError.conflict(`A department with the slug "${input.slug}" already exists.`);
    }
  }

  const result = await collection().findOneAndUpdate(
    { _id: id },
    { $set: patch },
    { returnDocument: 'after' },
  );

  if (!result) throw ApiError.notFound('Department not found.');
  return result;
}

/** Refused while doctors still reference the department (BR-49). */
export async function deleteDepartment(id: string): Promise<void> {
  const inUse = await db()
    .collection(COLLECTIONS.doctors)
    .countDocuments({ departmentId: id }, { limit: 1 });

  if (inUse > 0) {
    throw ApiError.conflict(
      'This department still has practitioners attached. Reassign them before deleting it.',
    );
  }

  const result = await collection().deleteOne({ _id: id });
  if (result.deletedCount === 0) throw ApiError.notFound('Department not found.');
}

/** Idempotent seed of the six required departments. */
export async function seedDepartments(): Promise<number> {
  let created = 0;

  for (const seed of SEED_DEPARTMENTS) {
    const existing = await collection().findOne({ slug: seed.slug });

    if (existing) {
      await collection().updateOne(
        { _id: existing._id },
        { $set: { name: seed.name, tagline: seed.tagline, description: seed.description, icon: seed.icon, conditions: seed.conditions, updatedAt: new Date() } },
      );
      continue;
    }

    const now = new Date();
    await collection().insertOne({ _id: newId(), ...seed, createdAt: now, updatedAt: now });
    created += 1;
  }

  return created;
}