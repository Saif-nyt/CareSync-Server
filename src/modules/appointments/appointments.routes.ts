import { Router } from 'express';

import { requireAuth, validate } from '../../middlewares/index.js';
import { asyncHandler } from '../../utils/index.js';
import {
  bookController,
  cancelAppointmentController,
  getAppointmentController,
  listAppointmentsController,
  markAttendanceController,
  transitionController,
} from './appointments.controller.js';
import {
  appointmentListSchema,
  bookAppointmentSchema,
  cancelAppointmentSchema,
  transitionSchema,
} from './appointments.schema.js';

export const appointmentRoutes: Router = Router();

appointmentRoutes.use(requireAuth);

appointmentRoutes.post('/', validate({ body: bookAppointmentSchema }), asyncHandler(bookController));
appointmentRoutes.get('/', validate({ query: appointmentListSchema }), asyncHandler(listAppointmentsController));
appointmentRoutes.get('/:id', asyncHandler(getAppointmentController));
appointmentRoutes.post(
  '/:id/cancel',
  validate({ body: cancelAppointmentSchema }),
  asyncHandler(cancelAppointmentController),
);
appointmentRoutes.patch(
  '/:id/status',
  validate({ body: transitionSchema }),
  asyncHandler(transitionController),
);
appointmentRoutes.post('/:id/attendance', asyncHandler(markAttendanceController));