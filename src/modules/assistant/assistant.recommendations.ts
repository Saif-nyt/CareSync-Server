/**
 * Grounded specialist recommendations for the AI Health Assistant.
 *
 * Reuses the existing public doctor catalogue (`searchDoctors`) and public
 * availability service (`listPublicSlots`) — there is no duplicate catalogue.
 * Only active, VERIFIED, publicly bookable practitioners are returned, and
 * every fee, rating and slot comes from MongoDB.
 */

import { searchDoctors } from '../doctors/doctors.service.js';
import { listPublicSlots } from '../slots/slots.service.js';
import type { DepartmentReference, RecommendedSpecialist } from './assistant.types.js';

const MAX_SPECIALISTS = 4;
const SLOTS_PER_SPECIALIST = 3;

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Departments explicitly named in a piece of text (reply or user message). */
export function matchDepartments(
  text: string,
  departments: readonly DepartmentReference[],
): DepartmentReference[] {
  const haystack = text.toLowerCase();
  const matched: DepartmentReference[] = [];

  for (const department of departments) {
    const candidates = [department.name, department.slug.replace(/[-_]+/g, ' ')]
      .map((value) => value.trim().toLowerCase())
      .filter((value) => value.length >= 4);

    const hit = candidates.some((candidate) =>
      new RegExp(`(^|[^a-z])${escapeRegex(candidate)}([^a-z]|$)`, 'i').test(haystack),
    );
    if (hit) matched.push(department);
  }

  return matched;
}

export async function findRecommendedSpecialists(
  departments: readonly DepartmentReference[],
): Promise<RecommendedSpecialist[]> {
  const results: RecommendedSpecialist[] = [];
  const seen = new Set<string>();

  for (const department of departments) {
    if (results.length >= MAX_SPECIALISTS) break;

    try {
      const page = await searchDoctors({
        department: department.slug,
        sort: 'rating_desc',
        page: 1,
        limit: 3,
      });

      for (const doctor of page.items) {
        if (results.length >= MAX_SPECIALISTS) break;
        if (seen.has(doctor._id)) continue;
        seen.add(doctor._id);

        let slots: Awaited<ReturnType<typeof listPublicSlots>> = [];
        try {
          slots = await listPublicSlots(doctor._id, SLOTS_PER_SPECIALIST);
        } catch {
          slots = [];
        }

        results.push({
          id: doctor._id,
          name: doctor.name,
          specialty: doctor.specialty,
          departmentSlug: doctor.departmentSlug,
          consultationFee: doctor.consultationFee,
          ratingAvg: typeof doctor.ratingAvg === 'number' ? doctor.ratingAvg : 0,
          ratingCount: typeof doctor.ratingCount === 'number' ? doctor.ratingCount : 0,
          isDemoProfile: Boolean(doctor.isDemoProfile),
          verifiedBadgeVisible: doctor.verifiedBadgeVisible === true,
          nextSlots: slots.slice(0, SLOTS_PER_SPECIALIST).map((slot) => ({
            id: String(slot._id),
            startAt: new Date(slot.startAt).toISOString(),
            endAt: new Date(slot.endAt).toISOString(),
            mode: slot.mode,
            fee: slot.fee,
          })),
        });
      }
    } catch {
      // A catalogue lookup failure must never break or delay the health reply.
    }
  }

  return results;
}
