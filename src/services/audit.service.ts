/**
 * Administrative audit trail.
 *
 * `BR-18`: append-only. There is deliberately no update or delete path.
 */

import { COLLECTIONS, db } from '../db/collections.js';
import { newId } from '../utils/index.js';

export type AuditAction =
  | 'DOCTOR_VERIFIED'
  | 'DOCTOR_REJECTED'
  | 'DOCTOR_BADGE_VISIBILITY_CHANGED'
  | 'DOCTOR_CLINIC_AFFILIATION_CHANGED'
  | 'USER_ROLE_CHANGED'
  | 'USER_SUSPENDED'
  | 'USER_REACTIVATED'
  | 'DEPARTMENT_CREATED'
  | 'DEPARTMENT_UPDATED'
  | 'DEPARTMENT_DELETED'
  | 'REVIEW_HIDDEN'
  | 'REVIEW_RESTORED'
  | 'APPOINTMENT_OVERRIDDEN'
  | 'APPOINTMENT_ATTENDANCE_MARKED'
  | 'PATIENT_HISTORY_VIEWED'
  | 'CLINIC_VERIFIED'
  | 'CLINIC_REJECTED'
  | 'DOCTOR_FIXTURE_FLAGGED'
  | 'DOCTOR_FIXTURE_UNFLAGGED';

export interface AuditLogDocument {
  _id: string;
  actorId: string;
  actorEmail: string;
  action: AuditAction;
  targetType: 'USER' | 'DOCTOR' | 'CLINIC' | 'APPOINTMENT' | 'DEPARTMENT' | 'REVIEW';
  targetId: string;
  reason?: string | null;
  meta?: Record<string, unknown>;
  createdAt: Date;
}

export async function recordAudit(entry: {
  actorId: string;
  actorEmail: string;
  action: AuditAction;
  targetType: AuditLogDocument['targetType'];
  targetId: string;
  reason?: string;
  meta?: Record<string, unknown>;
}): Promise<void> {
  const document: AuditLogDocument = {
    _id: newId(),
    actorId: entry.actorId,
    actorEmail: entry.actorEmail,
    action: entry.action,
    targetType: entry.targetType,
    targetId: entry.targetId,
    reason: entry.reason ?? null,
    meta: entry.meta ?? {},
    createdAt: new Date(),
  };

  await db().collection<AuditLogDocument>(COLLECTIONS.auditLogs).insertOne(document);
}

export async function listAuditLogs(limit = 100): Promise<AuditLogDocument[]> {
  return db()
    .collection<AuditLogDocument>(COLLECTIONS.auditLogs)
    .find()
    .sort({ createdAt: -1 })
    .limit(limit)
    .toArray();
}