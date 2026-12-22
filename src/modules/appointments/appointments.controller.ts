import type { Request, Response } from 'express';

import { authOf, validatedBody, validatedQuery } from '../../middlewares/index.js';
import { recordAudit } from '../../services/audit.service.js';
import { sendSuccess } from '../../utils/index.js';
import {
  assertCanView,
  bookAppointment,
  cancelAppointment,
  getAppointmentById,
  listAll,
  listForDoctor,
  listForPatient,
  markAttendance,
  transitionStatus,
} from './appointments.service.js';
import type {
  AppointmentListQuery,
  BookAppointmentInput,
  TransitionInput,
} from './appointments.schema.js';
import { ApiError } from '../../utils/index.js';

/** `POST /api/appointments` — patient books a slot (CH-2). */
export async function bookController(_req: Request, res: Response): Promise<void> {
  const auth = authOf(_req);
  const body = validatedBody<BookAppointmentInput>(res);

  if (auth.role === 'OPERATOR') {
    throw ApiError.forbidden('Practitioner accounts cannot book appointments.');
  }

  const appointment = await bookAppointment(auth.userId, auth.name, body);
  sendSuccess(res, { statusCode: 201, message: 'Appointment requested', data: appointment });
}

/** `GET /api/appointments` — caller-scoped list. */
export async function listAppointmentsController(req: Request, res: Response): Promise<void> {
  const auth = authOf(req);
  const query = validatedQuery<AppointmentListQuery>(res);

  const result =
    auth.role === 'ADMIN'
      ? await listAll(query)
      : auth.role === 'OPERATOR'
        ? await listForDoctor(auth.userId, query)
        : await listForPatient(auth.userId, query);

  sendSuccess(res, { statusCode: 200, message: 'Appointments', data: result });
}

/** `GET /api/appointments/:id` — authorized detail. */
export async function getAppointmentController(req: Request, res: Response): Promise<void> {
  const auth = authOf(req);
  const appointment = await getAppointmentById(String(req.params.id));

  if (!appointment) throw ApiError.notFound('Appointment not found.');

  await assertCanView(appointment, auth);
  sendSuccess(res, { statusCode: 200, message: 'Appointment', data: appointment });
}

/** `POST /api/appointments/:id/cancel` — patient, operator or admin. */
export async function cancelAppointmentController(req: Request, res: Response): Promise<void> {
  const auth = authOf(req);
  const appointment = await getAppointmentById(String(req.params.id));

  if (!appointment) throw ApiError.notFound('Appointment not found.');

  const body = validatedBody<{ reason: string }>(res);
  const updated = await cancelAppointment(appointment, auth, body.reason);

  // BR-30 / FR-APPT-13: administrative interventions are audited.
  if (auth.role === 'ADMIN') {
    await recordAudit({
      actorId: auth.userId,
      actorEmail: auth.email,
      action: 'APPOINTMENT_OVERRIDDEN',
      targetType: 'APPOINTMENT',
      targetId: updated._id,
      reason: body.reason,
      meta: { action: 'cancel', previousStatus: appointment.status, newStatus: updated.status },
    });
  }

  sendSuccess(res, { statusCode: 200, message: 'Appointment cancelled', data: updated });
}

/** `PATCH /api/appointments/:id/status` — treating operator or admin. */
export async function transitionController(req: Request, res: Response): Promise<void> {
  const auth = authOf(req);
  const appointment = await getAppointmentById(String(req.params.id));

  if (!appointment) throw ApiError.notFound('Appointment not found.');

  const body = validatedBody<TransitionInput>(res);
  const updated = await transitionStatus(appointment, auth, body);

  // BR-30: administrative status overrides are audited alongside cancellations.
  if (auth.role === 'ADMIN') {
    await recordAudit({
      actorId: auth.userId,
      actorEmail: auth.email,
      action: 'APPOINTMENT_OVERRIDDEN',
      targetType: 'APPOINTMENT',
      targetId: updated._id,
      reason: body.reason,
      meta: {
        action: body.status === 'CANCELLED' ? 'cancel' : 'status',
        previousStatus: appointment.status,
        newStatus: updated.status,
      },
    });
  }

  sendSuccess(res, { statusCode: 200, message: 'Appointment updated', data: updated });
}

/** `POST /api/appointments/:id/attendance` — explicit, idempotent check-in. */
export async function markAttendanceController(req: Request, res: Response): Promise<void> {
  const auth = authOf(req);
  const appointment = await getAppointmentById(String(req.params.id));

  if (!appointment) throw ApiError.notFound('Appointment not found.');

  const { appointment: updated, markedNow } = await markAttendance(appointment, auth);

  if (markedNow) {
    await recordAudit({
      actorId: auth.userId,
      actorEmail: auth.email,
      action: 'APPOINTMENT_ATTENDANCE_MARKED',
      targetType: 'APPOINTMENT',
      targetId: updated._id,
      meta: {
        appointmentStatus: updated.status,
        attendanceMarkedAt: updated.attendanceMarkedAt,
      },
    });
  }

  sendSuccess(res, {
    statusCode: 200,
    message: markedNow ? 'Attendance marked' : 'Attendance already marked',
    data: updated,
  });
}