import { Router } from 'express';
import type { Request, Response } from 'express';
import { z } from 'zod';

import { COLLECTIONS, db } from '../../db/collections.js';
import { authOf, requireAuth, requireVerifiedOperator, validate, validatedBody } from '../../middlewares/index.js';
import { ApiError, asyncHandler, newId, sendSuccess } from '../../utils/index.js';
import { getAppointmentById } from '../appointments/appointments.service.js';
import { getDoctorById, isDemoDoctorProfile } from '../doctors/doctors.service.js';

/* -------------------------------------------------------------------------- */
/* Documents                                                                  */
/* -------------------------------------------------------------------------- */

export interface PatientProfileDocument {
  _id: string;
  userId: string;
  bloodGroup?: string | null;
  allergies: string[];
  conditions: string[];
  medications: string[];
  emergencyContact?: string | null;
  updatedAt: Date;
  createdAt: Date;
}

export interface SymptomLogDocument {
  _id: string;
  patientId: string;
  symptoms: string;
  severity: 'MILD' | 'MODERATE' | 'SEVERE';
  notes?: string | null;
  recordedAt: Date;
}

export interface RecordAttachment {
  id: string;
  label: string;
  fileName: string;
  mimeType: string;
  size: number;
}

export interface RecordAttachmentDocument extends RecordAttachment {
  /** MongoDB `_id` (same value as `id`). */
  _id: string;
  recordId: string;
  appointmentId: string;
  patientId: string;
  doctorId: string;
  doctorUserId: string;
  /** File bytes — stored in MongoDB and served only through the authorised API. */
  data: Buffer;
  createdAt: Date;
}

export interface RecordDocument {
  _id: string;
  appointmentId: string;
  patientId: string;
  doctorId: string;
  doctorName: string;
  doctorUserId: string;
  /** Clinical content — never exposed to clinic operators. */
  diagnosis: string;
  notes: string;
  followUp?: string | null;
  attachments: RecordAttachment[];
  createdAt: Date;
}

export interface PrescriptionDocument {
  _id: string;
  appointmentId: string;
  patientId: string;
  doctorId: string;
  doctorName: string;
  items: Array<{ medicine: string; dosage: string; duration: string; instructions?: string }>;
  advice?: string | null;
  createdAt: Date;
}

const patientProfileSchema = z.object({
  bloodGroup: z.string().trim().max(8).optional().nullable(),
  allergies: z.array(z.string().trim().min(1).max(120)).max(30).default([]),
  conditions: z.array(z.string().trim().min(1).max(120)).max(30).default([]),
  medications: z.array(z.string().trim().min(1).max(120)).max(30).default([]),
  emergencyContact: z.string().trim().max(40).optional().nullable(),
});

const symptomSchema = z.object({
  symptoms: z.string().trim().min(5).max(500),
  severity: z.enum(['MILD', 'MODERATE', 'SEVERE']),
  notes: z.string().trim().max(1000).optional(),
});

const ATTACHMENT_MIME_RULES: Record<string, { ext: string[]; magic: number[]; offset?: number }> = {
  'application/pdf': { ext: ['pdf'], magic: [0x25, 0x50, 0x44, 0x46, 0x2d] },
  'image/png': { ext: ['png'], magic: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] },
  'image/jpeg': { ext: ['jpg', 'jpeg'], magic: [0xff, 0xd8, 0xff] },
  'image/webp': { ext: ['webp'], magic: [0x52, 0x49, 0x46, 0x46] },
};

const MAX_ATTACHMENT_BYTES = 1_500_000;
const MAX_ATTACHMENTS_PER_NOTE = 2;

const attachmentInputSchema = z.object({
  label: z.string().trim().max(80).optional(),
  fileName: z.string().trim().min(1).max(160),
  mimeType: z.enum(['application/pdf', 'image/png', 'image/jpeg', 'image/webp']),
  /** Plain base64 (no data-URL prefix). */
  dataBase64: z.string().min(1).max(2_400_000),
});

const noteSchema = z.object({
  appointmentId: z.string().trim().min(1).max(80),
  diagnosis: z.string().trim().min(3).max(300),
  notes: z.string().trim().min(10).max(4000),
  followUp: z.string().trim().max(500).optional(),
  attachments: z.array(attachmentInputSchema).max(MAX_ATTACHMENTS_PER_NOTE).optional(),
});

interface ValidatedAttachment {
  label: string;
  fileName: string;
  mimeType: string;
  size: number;
  data: Buffer;
}

/** File-type allow-list enforced on the decoded bytes, not just the declared MIME. */
function validateAttachment(input: z.infer<typeof attachmentInputSchema>): ValidatedAttachment {
  const rule = ATTACHMENT_MIME_RULES[input.mimeType];
  if (!rule) throw ApiError.badRequest('Attachments must be PDF, PNG, JPEG or WebP files.');

  const cleanedName = input.fileName.replace(/[/\\]/g, '_').replace(/[^\w.\- ]/g, '').trim().slice(0, 120);
  if (!cleanedName) throw ApiError.badRequest('Attachment file name is not valid.');
  const ext = cleanedName.includes('.') ? cleanedName.split('.').pop()!.toLowerCase() : '';
  if (!rule.ext.includes(ext)) {
    throw ApiError.badRequest(`The file extension does not match the declared type (${input.mimeType}).`);
  }

  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(input.dataBase64)) {
    throw ApiError.badRequest('Attachment content must be valid base64.');
  }
  const data = Buffer.from(input.dataBase64, 'base64');
  if (data.length === 0) throw ApiError.badRequest('Attachment is empty.');
  if (data.length > MAX_ATTACHMENT_BYTES) {
    throw ApiError.badRequest('Each attachment must be 1.5 MB or smaller.');
  }

  const magicOk = rule.magic.every((byte, index) => data[index] === byte);
  let extraOk = true;
  if (input.mimeType === 'image/webp') {
    extraOk = data.subarray(8, 12).toString('ascii') === 'WEBP';
  }
  if (!magicOk || !extraOk) {
    throw ApiError.badRequest('The attachment content does not match its declared file type.');
  }

  return {
    label: input.label?.trim() || cleanedName,
    fileName: cleanedName,
    mimeType: input.mimeType,
    size: data.length,
    data,
  };
}

const prescriptionSchema = z.object({
  appointmentId: z.string().trim().min(1).max(80),
  items: z
    .array(
      z.object({
        medicine: z.string().trim().min(2).max(120),
        dosage: z.string().trim().min(1).max(80),
        duration: z.string().trim().min(1).max(80),
        instructions: z.string().trim().max(200).optional(),
      }),
    )
    .min(1)
    .max(20),
  advice: z.string().trim().max(1000).optional(),
});

/* -------------------------------------------------------------------------- */
/* Handlers                                                                   */
/* -------------------------------------------------------------------------- */

async function getMyProfile(req: Request, res: Response): Promise<void> {
  const auth = authOf(req);
  const profile = await db()
    .collection<PatientProfileDocument>(COLLECTIONS.patientProfiles)
    .findOne({ userId: auth.userId });

  sendSuccess(res, { statusCode: 200, message: 'Medical profile', data: profile });
}

async function saveMyProfile(req: Request, res: Response): Promise<void> {
  const auth = authOf(req);
  const body = validatedBody<z.infer<typeof patientProfileSchema>>(res);
  const now = new Date();

  const updated = await db()
    .collection<PatientProfileDocument>(COLLECTIONS.patientProfiles)
    .findOneAndUpdate(
      { userId: auth.userId },
      {
        $set: { ...body, updatedAt: now },
        $setOnInsert: { _id: newId(), userId: auth.userId, createdAt: now },
      },
      { upsert: true, returnDocument: 'after' },
    );

  sendSuccess(res, { statusCode: 200, message: 'Medical profile saved', data: updated });
}

async function addSymptom(req: Request, res: Response): Promise<void> {
  const auth = authOf(req);
  const body = validatedBody<z.infer<typeof symptomSchema>>(res);

  const document: SymptomLogDocument = {
    _id: newId(),
    patientId: auth.userId,
    symptoms: body.symptoms,
    severity: body.severity,
    notes: body.notes ?? null,
    recordedAt: new Date(),
  };

  await db().collection<SymptomLogDocument>(COLLECTIONS.symptoms).insertOne(document);
  sendSuccess(res, { statusCode: 201, message: 'Symptom recorded', data: document });
}

async function listSymptoms(req: Request, res: Response): Promise<void> {
  const auth = authOf(req);
  const items = await db()
    .collection<SymptomLogDocument>(COLLECTIONS.symptoms)
    .find({ patientId: auth.userId })
    .sort({ recordedAt: -1 })
    .limit(50)
    .toArray();

  sendSuccess(res, { statusCode: 200, message: 'Symptom history', data: { items } });
}

/** Patient's own clinical records and prescriptions. */
async function myRecords(req: Request, res: Response): Promise<void> {
  const auth = authOf(req);

  const [records, prescriptions] = await Promise.all([
    db().collection<RecordDocument>(COLLECTIONS.records).find({ patientId: auth.userId }).sort({ createdAt: -1 }).toArray(),
    db()
      .collection<PrescriptionDocument>(COLLECTIONS.prescriptions)
      .find({ patientId: auth.userId })
      .sort({ createdAt: -1 })
      .toArray(),
  ]);

  sendSuccess(res, { statusCode: 200, message: 'Your records', data: { records, prescriptions } });
}

/**
 * Operator creates a consultation note for an appointment they treat.
 * Clinics are excluded by the verified-operator guard plus the doctor check.
 */
async function createNote(req: Request, res: Response): Promise<void> {
  const auth = authOf(req);
  const body = validatedBody<z.infer<typeof noteSchema>>(res);

  const appointment = await getAppointmentById(body.appointmentId);
  if (!appointment) throw ApiError.notFound('Appointment not found.');

  if (auth.role !== 'ADMIN' && appointment.doctorUserId !== auth.userId) {
    throw ApiError.forbidden('You can only record notes for your own consultations.');
  }

  if (appointment.status !== 'COMPLETED' && appointment.status !== 'IN_PROGRESS') {
    throw ApiError.badRequest('Consultation notes can be recorded once the consultation is underway.');
  }

  const doctor = await getDoctorById(appointment.doctorId);
  if (doctor && isDemoDoctorProfile(doctor)) {
    throw ApiError.forbidden('Clinical notes are disabled for demo practitioner profiles.');
  }

  // Validate every attachment before anything is written.
  const validated = (body.attachments ?? []).map(validateAttachment);
  const totalBytes = validated.reduce((sum, item) => sum + item.size, 0);
  if (totalBytes > 2_500_000) {
    throw ApiError.badRequest('Attachments for one note must total 2.5 MB or less.');
  }

  const now = new Date();
  const recordId = newId();
  const attachments: RecordAttachment[] = [];
  const attachmentDocs: RecordAttachmentDocument[] = validated.map((item) => {
    const id = newId();
    attachments.push({
      id,
      label: item.label,
      fileName: item.fileName,
      mimeType: item.mimeType,
      size: item.size,
    });
    return {
      _id: id,
      id,
      recordId,
      appointmentId: appointment._id,
      patientId: appointment.patientId,
      doctorId: appointment.doctorId,
      doctorUserId: appointment.doctorUserId,
      label: item.label,
      fileName: item.fileName,
      mimeType: item.mimeType,
      size: item.size,
      data: item.data,
      createdAt: now,
    };
  });

  const document: RecordDocument = {
    _id: recordId,
    appointmentId: appointment._id,
    patientId: appointment.patientId,
    doctorId: appointment.doctorId,
    doctorName: appointment.doctorName,
    doctorUserId: appointment.doctorUserId,
    diagnosis: body.diagnosis,
    notes: body.notes,
    followUp: body.followUp ?? null,
    attachments,
    createdAt: now,
  };

  if (attachmentDocs.length > 0) {
    await db()
      .collection<RecordAttachmentDocument>(COLLECTIONS.recordAttachments)
      .insertMany(attachmentDocs);
  }
  await db().collection<RecordDocument>(COLLECTIONS.records).insertOne(document);
  sendSuccess(res, { statusCode: 201, message: 'Consultation note saved', data: document });
}

/**
 * Authenticated attachment download. Only the patient who owns the record, the
 * practitioner who authored it, or an administrator may read the file. Other
 * callers receive 404 so attachment ids cannot be enumerated. Files are never
 * exposed through a public URL or bucket.
 */
async function downloadAttachment(req: Request, res: Response): Promise<void> {
  const auth = authOf(req);
  const attachment = await db()
    .collection<RecordAttachmentDocument>(COLLECTIONS.recordAttachments)
    .findOne({ _id: String(req.params.id) });

  if (!attachment) throw ApiError.notFound('Attachment not found.');

  const isPatient = attachment.patientId === auth.userId;
  const isAuthor = attachment.doctorUserId === auth.userId;
  const isAdmin = auth.role === 'ADMIN';
  if (!isPatient && !isAuthor && !isAdmin) {
    throw ApiError.notFound('Attachment not found.');
  }

  const safeName = attachment.fileName.replace(/["\r\n]/g, '_');
  // The MongoDB driver returns stored buffers as BSON Binary objects.
  const raw: unknown = attachment.data;
  const data = Buffer.isBuffer(raw)
    ? raw
    : raw instanceof Uint8Array
      ? Buffer.from(raw)
      : Buffer.from((raw as { buffer?: Uint8Array }).buffer ?? []);

  res.setHeader('Content-Type', attachment.mimeType);
  res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Content-Length', String(data.length));
  res.status(200).send(data);
}

async function createPrescription(req: Request, res: Response): Promise<void> {
  const auth = authOf(req);
  const body = validatedBody<z.infer<typeof prescriptionSchema>>(res);

  const appointment = await getAppointmentById(body.appointmentId);
  if (!appointment) throw ApiError.notFound('Appointment not found.');

  if (auth.role !== 'ADMIN' && appointment.doctorUserId !== auth.userId) {
    throw ApiError.forbidden('You can only prescribe for your own consultations.');
  }

  if (appointment.status !== 'COMPLETED' && appointment.status !== 'IN_PROGRESS') {
    throw ApiError.badRequest('Prescriptions can be issued once the consultation is underway.');
  }

  const doctor = await getDoctorById(appointment.doctorId);
  if (doctor && isDemoDoctorProfile(doctor)) {
    throw ApiError.forbidden('Prescriptions are disabled for demo practitioner profiles.');
  }

  const document: PrescriptionDocument = {
    _id: newId(),
    appointmentId: appointment._id,
    patientId: appointment.patientId,
    doctorId: appointment.doctorId,
    doctorName: appointment.doctorName,
    items: body.items,
    advice: body.advice ?? null,
    createdAt: new Date(),
  };

  await db().collection<PrescriptionDocument>(COLLECTIONS.prescriptions).insertOne(document);
  sendSuccess(res, { statusCode: 201, message: 'Prescription issued', data: document });
}

/**
 * Records visible to the caller. Patients see their own; a doctor sees only
 * appointments they treated. Clinics are blocked by `requireVerifiedOperator`
 * not applying to them clinically — clinic accounts have no doctor profile.
 */
async function recordsForAppointment(req: Request, res: Response): Promise<void> {
  const auth = authOf(req);
  const appointment = await getAppointmentById(String(req.params.appointmentId));

  if (!appointment) throw ApiError.notFound('Appointment not found.');

  const isPatient = appointment.patientId === auth.userId;
  const isDoctor = appointment.doctorUserId === auth.userId;
  const isAdmin = auth.role === 'ADMIN';

  if (!isPatient && !isDoctor && !isAdmin) throw ApiError.notFound('Appointment not found.');

  const [records, prescriptions] = await Promise.all([
    db().collection<RecordDocument>(COLLECTIONS.records).find({ appointmentId: appointment._id }).toArray(),
    db()
      .collection<PrescriptionDocument>(COLLECTIONS.prescriptions)
      .find({ appointmentId: appointment._id })
      .toArray(),
  ]);

  sendSuccess(res, { statusCode: 200, message: 'Appointment records', data: { records, prescriptions } });
}

export const recordRoutes: Router = Router();

recordRoutes.use(requireAuth);

recordRoutes.get('/me/profile', asyncHandler(getMyProfile));
recordRoutes.put('/me/profile', validate({ body: patientProfileSchema }), asyncHandler(saveMyProfile));
recordRoutes.get('/me/symptoms', asyncHandler(listSymptoms));
recordRoutes.post('/me/symptoms', validate({ body: symptomSchema }), asyncHandler(addSymptom));
recordRoutes.get('/me', asyncHandler(myRecords));

recordRoutes.get('/appointment/:appointmentId', asyncHandler(recordsForAppointment));
recordRoutes.get('/attachments/:id', asyncHandler(downloadAttachment));

recordRoutes.post(
  '/consultation-note',
  requireVerifiedOperator,
  validate({ body: noteSchema }),
  asyncHandler(createNote),
);
recordRoutes.post(
  '/prescriptions',
  requireVerifiedOperator,
  validate({ body: prescriptionSchema }),
  asyncHandler(createPrescription),
);