export { doctorRoutes } from './doctors.routes.js';
export {
  CURATED_FIXTURE_SOURCE,
  getDoctorById,
  getDoctorByUserId,
  getFeaturedDoctors,
  isDemoDoctorProfile,
  listPublicDoctorIds,
  normalizeDoctorTestFixtureDefaults,
  searchDoctors,
  setDoctorFixtureFlag,
} from './doctors.service.js';
export type { DoctorDocument } from './doctors.schema.js';