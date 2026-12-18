export { doctorRoutes } from './doctors.routes.js';
export {
  getDoctorById,
  getDoctorByUserId,
  getFeaturedDoctors,
  normalizeDoctorTestFixtureDefaults,
  searchDoctors,
  setDoctorFixtureFlag,
} from './doctors.service.js';
export type { DoctorDocument } from './doctors.schema.js';