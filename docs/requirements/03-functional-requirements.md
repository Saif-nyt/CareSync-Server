# 03 — Functional Requirements Specification

**Project:** CareSync — Next-Gen Telehealth & Specialist Care Booking Platform
**Assignment:** Assignment-10_CAT_0001
**Status:** Draft — awaiting approval
**Companions:** `02-user-roles-permissions.md` (roles & authorization), `04-assignment-compliance-matrix.md` (coverage), `05-module-dependencies.md` (build order), `06-jwt-authentication-approach.md` (CH-3 design)

---

## 0. Purpose, sources & conventions

### 0.1 Sources

| Source | Role |
| --- | --- |
| `docs/requirements/assignment-requirements.md` | **Primary source of truth.** Every `ASG` item traces to it. |
| `docs/requirements/02-user-roles-permissions.md` | Roles, permission matrix, ownership rules, `BR-*` authorization rules |
| Stakeholder scope decision (this stage) | Payment and AI are **deferred**, not cancelled |

### 0.2 Tags

| Tag | Meaning |
| --- | --- |
| **`ASG`** | Stated in the assignment brief. |
| **`REC`** | My recommendation; needs approval. |
| **`OPEN`** | Unresolved — listed in §9. |
| **`DEFERRED`** | In the brief but excluded from this build phase by stakeholder decision. |

### 0.3 Identifier scheme

| Prefix | Meaning | Example |
| --- | --- | --- |
| `FR-<MOD>-nn` | Functional requirement | `FR-APPT-04` |
| `BR-nn` | Business rule (authorization rules live in doc 02) | `BR-31` |
| `VAL-nn` | Validation rule | `VAL-07` |
| `NFR-<AREA>-nn` | Non-functional requirement | `NFR-SEC-02` |
| `CH-n` | Mandatory technical challenge | `CH-2` |
| `M-n`, `L-n`, `AU-n`, `P-n`, `D-n` | Assignment section codes (see doc 04) | `P-2`, `D-2.1` |

### 0.4 Scope and deferrals

In scope this phase: everything in the brief **except**:

- **`DEFERRED` Payment integration** (`PY-1`–`PY-4`): SSLCommerz / Stripe gateway, sandbox config, `/success` `/fail` `/cancel` handlers, live transaction records.
- **`DEFERRED` AI integration** (`AI-1`–`AI-4`): LLM assistant, symptom triage, department recommendation.

Both keep their module boundaries, data contracts and environment-variable slots reserved so they can be added without restructuring (see doc 05 §5).

**Critical constraint:** because payments are deferred, **no booking may be described or displayed as payment-confirmed**, and no revenue figure may be fabricated (§4 `BR-40`).

### 0.5 Priority scheme

| Priority | Meaning |
| --- | --- |
| **MVP** | Required to satisfy a mandatory assignment requirement. |
| **Optional** | Assignment "for distinction" items. |
| **Deferred** | Excluded this phase. |

---

## 1. Actors and modules

Actors are defined in `02-user-roles-permissions.md` §1: **Guest**, **Patient** (`USER`), **Doctor** (`OPERATOR`/`DOCTOR`), **Clinic** (`OPERATOR`/`CLINIC`), **Admin**.

| Module | Code | Backend route root | Priority |
| --- | --- | --- | --- |
| Authentication & authorization | `AUTH` | `/api/auth/*`, `/api/account/*` | MVP |
| User & profile management | `USER` | `/api/users` | MVP |
| Patient domain | `PATIENT` | `/api/patients` | MVP |
| Doctor management | `DOCTOR` | `/api/doctors` | MVP |
| Clinic management | `CLINIC` | `/api/clinics` | MVP |
| Departments & specialties | `DEPT` | `/api/departments`, `/api/specialties` | MVP |
| Doctor discovery & search | `DISCOVERY` | `/api/doctors/search` | MVP |
| Availability & scheduling | `SLOT` | `/api/slots` | MVP |
| Appointment management | `APPT` | `/api/appointments` | MVP |
| Medical records | `RECORD` | `/api/records` | MVP |
| Reviews & ratings | `REVIEW` | `/api/reviews` | MVP |
| Patient dashboard | `DASH-PAT` | `/api/dashboard/patient` | MVP |
| Operator dashboard | `DASH-OP` | `/api/dashboard/operator` | MVP |
| Admin dashboard | `DASH-ADMIN` | `/api/admin/*` | MVP |
| Analytics & aggregation | `ANALYTICS` | `/api/analytics/*` | MVP |
| Contact & support | `CONTACT` | `/api/contact` | MVP |
| Public website | `SITE` | — (frontend) | MVP |
| Notifications & toasts | `NOTIFY` | `/api/notifications` | MVP |
| Payment | `PAY` | `/api/payments/*` | **Deferred** |
| AI assistant | `AI` | `/api/assistant/*` | **Deferred** |

---

## 2. Functional requirements

### 2.1 `AUTH` — Authentication & authorization

Assignment refs: `AU-1`–`AU-5`. Existing implementation: Better Auth 1.7 with the MongoDB adapter, session cookies, email/password + optional Google OAuth.

| ID | Requirement | Priority | Notes |
| --- | --- | --- | --- |
| `FR-AUTH-01` | Patients self-register with name, email, password, optional profile image URL. | MVP | `ASG` `AU-3`. Implemented (`providerType: PATIENT` → role `USER`). |
| `FR-AUTH-02` | Operators (Doctor/Clinic) self-register via a role selection control. | MVP | `ASG` `AU-3`. Implemented; `providerType: DOCTOR\|CLINIC` → role `OPERATOR`, `verificationStatus: PENDING`. |
| `FR-AUTH-03` | Public registration can never produce an `ADMIN`. | MVP | `ASG` `AU-2`. Implemented: `role` is `input:false` and derived server-side. |
| `FR-AUTH-04` | Email + password login with "remember me". | MVP | `ASG` `AU-4`. Implemented. |
| `FR-AUTH-05` | Google OAuth login and registration. | MVP | `ASG` `AU-4`. **Decision: use Google OAuth** (`Q-03` resolved). Currently disabled — `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` are empty in every env file (§9.3). |
| `FR-AUTH-06` | Logout clears the server session and issues a toast. | MVP | `ASG` `L-1`, `M-5`. Server side implemented; toast is frontend work. |
| `FR-AUTH-07` | Sessions persist across page refresh on private routes. | MVP | `ASG` `M-6`. Server side verified; frontend persistence pending. |
| `FR-AUTH-08` | Password rule: **minimum 6 characters, at least one uppercase and one lowercase letter**. | MVP | `ASG` `AU-5`. **`Q-02` resolved — follow the assignment exactly.** Config change pending: `minPasswordLength` 8 → 6 plus a case check (§9.3). |
| `FR-AUTH-09` | Role-based middleware protects APIs and returns `401`/`403`. | MVP | `ASG` `CH-3`. `requireAuth` / `requireRole` implemented. **`Q-01` resolved:** a Bearer JWT (Better Auth JWT plugin) is accepted alongside the session cookie through the same middleware — see `06-jwt-authentication-approach.md`. |
| `FR-AUTH-10` | Google sign-ups that intend to be operators can request operator access post-signup. | REC | Implemented (`POST /api/account/operator-request`); needed because OAuth cannot carry the provider type. |
| `FR-AUTH-11` | Admin accounts are provisioned out-of-band, never self-registered. | MVP | `ASG` `AU-2` + doc 02 `BR-37`. Cannot be delivered via a feature click (§6 of doc 04). |
| `FR-AUTH-12` | Admin can change other users' roles. | MVP | `ASG` `D-3.1` ("manage user roles across the platform"). |

**User actions:** register, log in (password/Google), log out, complete operator onboarding, view profile, change password (runtime), admin changes user role.

### 2.2 `USER` — User & profile management

| ID | Requirement | Priority | Notes |
| --- | --- | --- | --- |
| `FR-USER-01` | Profile page edits name, phone, bio, and avatar. | MVP | `ASG` `P-9`. |
| `FR-USER-02` | Avatar upload via the ImgBB API. | MVP | `ASG` `P-9`. **`Q-04` resolved: ImgBB.** Requires `IMGBB_API_KEY` at implementation time (§9.3). |
| `FR-USER-03` | A user may read/update only their own profile. | MVP | doc 02 `BR-11`, `BR-36`. |
| `FR-USER-04` | Profile fields are validated and normalized server-side. | MVP | `VAL-01`–`VAL-04`. |
| `FR-USER-05` | Admin can suspend and reactivate any account. | MVP | `ASG` `D-3.1`, overview. Suspension revokes capability immediately (doc 02 `BR-24`). |

### 2.3 `PATIENT` — Patient domain

| ID | Requirement | Priority | Notes |
| --- | --- | --- | --- |
| `FR-PAT-01` | Maintain personal information and contact details. | MVP | `ASG` `P-9`. |
| `FR-PAT-02` | Record medical history and symptom logs. | MVP | `ASG` `D-2.2` ("patient medical history/symptom logs"). See §2.10 for access rules. |
| `FR-PAT-03` | View appointment history (upcoming + past). | MVP | `ASG` `D-1.1`. |
| `FR-PAT-04` | Save/bookmark specialists. | **Optional** | `ASG` `O-3`. |
| `FR-PAT-05` | Cancel own eligible appointment. | MVP | `ASG` `D-1.3`; rules in §2.9. |

### 2.4 `DOCTOR` — Doctor management

| ID | Requirement | Priority | Notes |
| --- | --- | --- | --- |
| `FR-DOC-01` | Professional profile: specialization, qualifications, experience, bio, consultation fee. | MVP | `ASG` `D-3.1`, overview. |
| `FR-DOC-02` | Submit medical licence and certificate documents. | MVP | `ASG` `D-3.1` ("inspect submitted medical license documents/certificates"). |
| `FR-DOC-03` | Verification status drives visibility and bookability. | MVP | `ASG` `D-3.1`; doc 02 `BR-20`. `PENDING` / `VERIFIED` / `REJECTED`. |
| `FR-DOC-04` | Verification badge on public profile and cards. | MVP | `ASG` `D-3.1` ("toggle specialist verification badges"), `P-6`. |
| `FR-DOC-05` | Doctor edits only their own profile. | MVP | doc 02 `BR-01`. |
| `FR-DOC-06` | Admin approves/rejects applications with a reason; rejection is resubmittable. | MVP | `ASG` `D-3.1`; doc 02 `BR-21`, `BR-22`. |
| `FR-DOC-07` | Admin suspends/reactivates a doctor account. | MVP | `ASG` `D-3.1`. |
| `FR-DOC-08` | Associate a doctor with a clinic. | MVP | `ASG` `D-2.1`. See `CLINIC`. |

### 2.5 `CLINIC` — Clinic management

Per the brief, Clinic is an **Operator provider type**, not a separate role.

| ID | Requirement | Priority | Notes |
| --- | --- | --- | --- |
| `FR-CLIN-01` | Clinic profile: name, description, address/location, contact, facilities. | MVP | `ASG` `L-1` ("Clinics & Departments"). |
| `FR-CLIN-02` | Clinic location is a first-class, filterable field. | MVP | Needed by `CH-4` (location filter). |
| `FR-CLIN-03` | Associate/disassociate doctors with the clinic. | MVP | `ASG` `D-2.1` (clinic affiliation). |
| `FR-CLIN-04` | Clinic reads only its own profile and associations. | MVP | doc 02 `BR-06`, `BR-07`, `BR-08`. |
| `FR-CLIN-05` | Clinic is subject to admin verification like a doctor. | REC | doc 02 `BR-10`, `BR-20`. |
| `FR-CLIN-06` | Clinic-scoped views never expose clinical content. | MVP | **`Q-05` resolved — restricted clinic access approved.** Clinics manage scheduling and appointment operations only; private clinical records stay inaccessible by default. Doc 02 §5.2-3 applies unchanged. |

### 2.6 `DEPT` — Departments & specialties

| ID | Requirement | Priority | Notes |
| --- | --- | --- | --- |
| `FR-DEPT-01` | Seed the six assignment specialties. | MVP | `ASG` `P-3`: Cardiology, Neurology, Pediatrics, Dermatology, Orthopedics, General Medicine. |
| `FR-DEPT-02` | Admin creates, updates and deletes departments/specialties. | MVP | `ASG` `D-3.1` ("manage platform categories/departments"). |
| `FR-DEPT-03` | Departments/specialties are publicly readable. | MVP | Feeds `P-3`, `P-6`, `CH-4`. |
| `FR-DEPT-04` | Doctor↔specialty and clinic↔department mapping is maintained. | MVP | Needed by `CH-4` and `D-3.2` ("top specialties"). |

**Seeded values** (name → slug, `ASG` `P-3`):

| Specialty | Slug |
| --- | --- |
| Cardiology | `cardiology` |
| Neurology | `neurology` |
| Pediatrics | `pediatrics` |
| Dermatology | `dermatology` |
| Orthopedics | `orthopedics` |
| General Medicine | `general-medicine` |

### 2.7 `DISCOVERY` — Doctor discovery & search

Assignment refs: `CH-4`, `P-2`, `P-6`.

| ID | Requirement | Priority | Notes |
| --- | --- | --- | --- |
| `FR-DISC-01` | Public doctor catalog endpoint returning verified doctors only. | MVP | `ASG` `P-6`, `CH-4`; doc 02 `BR-20`. |
| `FR-DISC-02` | Search by doctor name (case-insensitive, partial). | MVP | `ASG` `P-6` ("search"). |
| `FR-DISC-03` | Search by specialty, department, medical condition and city. | MVP | `ASG` `P-1` (hero search bar), `P-6`. |
| `FR-DISC-04` | Filter by department. | MVP | `ASG` `CH-4`. |
| `FR-DISC-05` | Filter by minimum and maximum consultation fee. | MVP | `ASG` `CH-4`, `P-6` ("pricing filters"). |
| `FR-DISC-06` | Filter by location. | MVP | `ASG` `CH-4`. |
| `FR-DISC-07` | Sort by fee, rating, and recency. | MVP | `ASG` `CH-4` ("sorting"). |
| `FR-DISC-08` | Server-side pagination via `skip` / `limit`, with total count. | MVP | `ASG` `CH-4`. |
| `FR-DISC-09` | Compound filtering works when multiple filters are combined. | MVP | `ASG` `CH-4` ("compound multi-field filtering"). |
| `FR-DISC-10` | Doctor detail page: profile, fee, availability, verification badge. | MVP | `ASG` `P-6`, overview. |
| `FR-DISC-11` | Featured specialists list (top-rated verified doctors). | MVP | `ASG` `P-2` ("fetched dynamically from MongoDB"). |
| `FR-DISC-12` | Show next available slot on cards/detail. | MVP | `ASG` overview ("inspect available consultation slots"). |

**Query contract** (canonical, `CH-4`):

```
GET /api/doctors/search
  ?q=<name|condition>
  &department=<slug>
  &specialty=<slug>
  &location=<city>
  &minFee=<number>&maxFee=<number>
  &sort=fee_asc|fee_desc|rating_desc|newest
  &page=1&limit=12
→ { items, page, limit, total, totalPages }
```

### 2.8 `SLOT` — Availability & scheduling

Assignment ref: `D-2.1`. This is also the home of mandatory challenge `CH-2`.

| ID | Requirement | Priority | Notes |
| --- | --- | --- | --- |
| `FR-SLOT-01` | Operator creates consultation slots. | MVP | `ASG` `D-2.1`. |
| `FR-SLOT-02` | Slot fields: date, start time, end time, consultation fee, mode (`IN_PERSON` \| `ONLINE`). | MVP | `ASG` `D-2.1` (exact field list). |
| `FR-SLOT-03` | `doctorId`, `clinicId` and `doctorName` are injected from the session, never the request body. | MVP | `ASG` `D-2.1` ("automatically injected from the active user session token"); doc 02 `BR-36`. |
| `FR-SLOT-04` | Operator edits their own slots. | MVP | `ASG` `D-2.1`. |
| `FR-SLOT-05` | Operator deletes their own slots. | MVP | `ASG` `D-2.1`. |
| `FR-SLOT-06` | Overlapping slots for the same doctor are rejected. | MVP | `ASG` `D-2.1` ("prevent multiple slot creation at a single space of time"); `CH-2`. |
| `FR-SLOT-07` | Identical duplicate slot creation is rejected. | MVP | `CH-2`. |
| `FR-SLOT-08` | A slot already booked (`CONFIRMED`) cannot be deleted or re-booked. | MVP | `CH-2`; `BR-33`. |
| `FR-SLOT-09` | List slots for a doctor by date range. | MVP | Feeds booking flow. |
| `FR-SLOT-10` | Slot visibility respects verification and suspension state. | MVP | doc 02 `BR-20`, `BR-24`. |
| `FR-SLOT-11` | Slot length is bounded (e.g. 10–480 min) and must not be in the past. | REC | `VAL-09`, `VAL-10`. |

**Overlap definition** (`REC`, `CH-2`): two slots for the same `doctorId` on the same date overlap when
`newStart < existingEnd && newEnd > existingStart`. Touching boundaries (10:00–10:30 and 10:30–11:00) do **not** overlap.

### 2.9 `APPT` — Appointment management

Assignment refs: `D-1.1`, `D-1.3`, `D-2.2`, `CH-2`, `CH-3`.

| ID | Requirement | Priority | Notes |
| --- | --- | --- | --- |
| `FR-APPT-01` | Patient books an available slot. | MVP | `ASG` overview ("Book available slots"). |
| `FR-APPT-02` | Booking rejects an already-`CONFIRMED` slot. | MVP | `ASG` `CH-2`; `BR-34`. |
| `FR-APPT-03` | Booking status starts `PENDING`. | MVP | `ASG` `D-1.1` badge list. |
| `FR-APPT-04` | Double-booking prevention is safe under simultaneous requests. | MVP | `ASG` `CH-2`; database-level guarantee in §3.2. |
| `FR-APPT-05` | Patient views upcoming and past appointments. | MVP | `ASG` `D-1.1`. |
| `FR-APPT-06` | Patient cancels a pending appointment; backend updates in real time. | MVP | `ASG` `D-1.3`. |
| `FR-APPT-07` | Operator views the patient queue for their slots. | MVP | `ASG` `D-2.2`. |
| `FR-APPT-08` | Operator marks attendance. | MVP | `ASG` `D-2.2`. |
| `FR-APPT-09` | Operator advances status `PENDING → IN_PROGRESS → COMPLETED`. | MVP | `ASG` `D-2.2` (exact progression). |
| `FR-APPT-10` | Cancelled appointments release the slot and are not bookable again. | MVP | `BR-35`. |
| `FR-APPT-11` | Status badges: Pending, Confirmed, Completed, Cancelled. | MVP | `ASG` `D-1.1`. |
| `FR-APPT-12` | Only the owning patient or the assigned operator may read an appointment. | MVP | `CH-3`; doc 02 `BR-11`, `BR-25`. |
| `FR-APPT-13` | Admin may force-cancel with a reason (audited). | REC | doc 02 `BR-30`. |
| `FR-APPT-14` | Reschedule creates a new linked appointment rather than mutating history. | REC | doc 02 `BR-31`. |

**Status model** (`REC`) — `ASG` lists Pending/Confirmed/Completed/Cancelled and the progression Pending → In-Progress → Completed:

| Status | Entered by | Terminal |
| --- | --- | --- |
| `PENDING` | System on booking | No |
| `CONFIRMED` | Operator accepts (or auto-confirm policy, `Q-07`) | No |
| `IN_PROGRESS` | Operator marks attendance | No |
| `COMPLETED` | Operator closes the consultation | Yes |
| `CANCELLED` | Patient (own), Operator (reason), Admin (force) | Yes |
| `NO_SHOW` | Operator / system timeout | Yes |

**Valid transitions:** `PENDING→CONFIRMED`, `PENDING→CANCELLED`, `CONFIRMED→IN_PROGRESS`, `CONFIRMED→CANCELLED`, `CONFIRMED→NO_SHOW`, `IN_PROGRESS→COMPLETED`, `IN_PROGRESS→CANCELLED` (admin only). Everything else is rejected with `409`.

**Explicitly not implemented:** payment confirmation. An appointment is never labelled "Paid" (§4 `BR-40`, `Q-06`).

### 2.10 `RECORD` — Patient medical records

Assignment ref: `D-2.2` (history, symptom logs, prescriptions, downloadable consultation notes).

| ID | Requirement | Priority | Notes |
| --- | --- | --- | --- |
| `FR-REC-01` | Patient maintains their own medical history and symptom logs. | MVP | `ASG` `D-2.2`. |
| `FR-REC-02` | Only the treating operator may create consultation notes for an appointment they own. | MVP | `ASG` `D-2.2`; doc 02 `BR-13`, `BR-14`. |
| `FR-REC-03` | Operator issues digital prescriptions. | MVP | `ASG` `D-2.2`. |
| `FR-REC-04` | Patient downloads consultation notes. | MVP | `ASG` `D-2.2` ("attach downloadable consultation notes"). |
| `FR-REC-05` | A patient may read only their own records. | MVP | doc 02 `BR-11`, `BR-12` (404 not 403). |
| `FR-REC-06` | A doctor may read records only where an appointment relationship exists. | MVP | doc 02 `BR-13`. |
| `FR-REC-07` | Clinical content is never exposed to the clinic provider type. | MVP | **`Q-05` resolved.** Clinics see appointment/schedule metadata only. `D-2.2` is narrowed to match. |
| `FR-REC-08` | Records are immutable once finalised (amend via new version). | REC | doc 02 `BR-19`, `Q-08`. |
| `FR-REC-09` | Non-owning reads of clinical data are audited. | REC | doc 02 `BR-15`. |

| Record type | Create | Read | Update |
| --- | --- | --- | --- |
| Medical history / symptom log | Patient | Patient; treating doctor | Patient (own, append-only history) |
| Consultation note | Treating doctor | Patient; treating doctor; **not** clinic | Doctor, before finalisation |
| Prescription | Treating doctor | Patient; treating doctor; **not** clinic | Doctor, before finalisation |
| Downloadable note export | Generated on read | Patient who owns it | n/a |

### 2.11 `REVIEW` — Reviews & ratings

Required by `CH-1` ("average patient ratings per doctor") and `P-5` (testimonials).

| ID | Requirement | Priority | Notes |
| --- | --- | --- | --- |
| `FR-REV-01` | Patient submits a rating + written review. | MVP | `ASG` `CH-1`, `P-5`. |
| `FR-REV-02` | A review requires the author's own `COMPLETED` appointment, one per appointment. | MVP | doc 02 `BR-32`. |
| `FR-REV-03` | Doctor's aggregate rating is displayed and feeds `CH-1`. | MVP | `ASG` `CH-1`. |
| `FR-REV-04` | Reviews are publicly readable on doctor profiles. | MVP | `ASG` `P-6`. |
| `FR-REV-05` | Author may edit/withdraw inside a short window; only the author may. | REC | doc 02 §1.2. |
| `FR-REV-06` | Operator may reply, but never alter the rating. | REC | doc 02 `BR`. |
| `FR-REV-07` | Admin may moderate (hide) a review. | MVP | `ASG` `D-3.1`. |

### 2.12 `DASH-PAT` — Patient dashboard

Assignment ref `D-1`, route `D-1` = `/dashboard/patient`.

| ID | Requirement | Priority | Notes |
| --- | --- | --- | --- |
| `FR-DP-01` | My Appointments: upcoming and completed consultations. | MVP | `ASG` `D-1.1`. |
| `FR-DP-02` | Status badges Pending / Confirmed / Completed / Cancelled. | MVP | `ASG` `D-1.1`. |
| `FR-DP-03` | Cancel a pending appointment with immediate backend update. | MVP | `ASG` `D-1.3`. |
| `FR-DP-04` | Profile management from the dashboard. | MVP | `ASG` `D-1`, `P-9`. |
| `FR-DP-05` | Medical records view. | MVP | `ASG` `D-2.2` (patient side). |
| `FR-DP-06` | Reviews and ratings authored by the patient. | MVP | `ASG` `CH-1`. |
| `FR-DP-07` | **Payment History / receipts.** | **Deferred** | `ASG` `D-1.2`. Depends on `PAY`. **`Q-06`/`Q-08` resolved:** empty state plus "payment analytics unavailable until payment integration" — no fabricated transactions or totals. |

### 2.13 `DASH-OP` — Doctor / Operator dashboard

Assignment ref `D-2`, route `/dashboard/operator`.

| ID | Requirement | Priority | Notes |
| --- | --- | --- | --- |
| `FR-DO-01` | Manage Schedule & Slots (create/edit/remove). | MVP | `ASG` `D-2.1`; §2.8. |
| `FR-DO-02` | My Patients Queue with patient details for scheduled slots. | MVP | `ASG` `D-2.2`. |
| `FR-DO-03` | Access patient medical history / symptom logs for authorised appointments only. | MVP | `ASG` `D-2.2`; constrained by `FR-REC-06`. **`Q-05` resolved:** the **Doctor** provider type may read clinical content; the **Clinic** provider type may not. |
| `FR-DO-04` | Mark attendance and progress appointments. | MVP | `ASG` `D-2.2`. |
| `FR-DO-05` | Write and issue digital prescriptions. | MVP | `ASG` `D-2.2`. |
| `FR-DO-06` | Attach downloadable consultation notes. | MVP | `ASG` `D-2.2`. |
| `FR-DO-07` | Analytics: total appointments, **recorded revenue (0 until payments exist)**, patient feedback score. | MVP | `ASG` `D-2.3`; `CH-1`. **`Q-08` resolved:** no fabricated revenue — zero is shown with an explicit "payment analytics unavailable until payment integration" notice. |
| `FR-DO-08` | Operator scoped to their own data only. | MVP | doc 02 `BR-01`–`BR-02`. |

### 2.14 `DASH-ADMIN` — Admin dashboard

Assignment ref `D-3`, route `/dashboard/admin`.

| ID | Requirement | Priority | Notes |
| --- | --- | --- | --- |
| `FR-DA-01` | Review pending doctor applications. | MVP | `ASG` `D-3.1`. |
| `FR-DA-02` | Inspect submitted licence documents/certificates. | MVP | `ASG` `D-3.1`. |
| `FR-DA-03` | Approve or reject listings with a reason. | MVP | `ASG` `D-3.1`. |
| `FR-DA-04` | Toggle verification badges. | MVP | `ASG` `D-3.1`. |
| `FR-DA-05` | Suspend / reactivate accounts (doctor and user). | MVP | `ASG` `D-3.1`. |
| `FR-DA-06` | Manage user roles platform-wide. | MVP | `ASG` `D-3.1`; `FR-AUTH-12`. |
| `FR-DA-07` | Manage departments/specialties. | MVP | `ASG` `D-3.1`; §2.6. |
| `FR-DA-08` | Global overview: total users, active appointments, top specialties. | MVP | `ASG` `D-3.2`. |
| `FR-DA-09` | Monitor appointments platform-wide. | MVP | `ASG` `Overview` ("oversee all system bookings"). |
| `FR-DA-10` | **Transaction audit view.** | **Reserved** | `ASG` `D-3.3`. Architecture reserved; depends on `PAY`. **`Q-06`/`Q-08` resolved:** zero recorded transactions with an explicit "unavailable until payment integration" notice. |

### 2.15 `ANALYTICS` — Analytics & aggregation

Assignment ref `CH-1`. Endpoint: `GET /api/analytics/operator`.

| ID | Requirement | Priority | Notes |
| --- | --- | --- | --- |
| `FR-AN-01` | Pipeline uses `$match`, `$group` and `$project`. | MVP | `ASG` `CH-1`. |
| `FR-AN-02` | Compute total **recorded** revenue per doctor. | MVP | `ASG` `CH-1`. **`Q-08` resolved:** returns a real `0` until `PAY` exists; the UI must label payment analytics as unavailable rather than implying no earnings. |
| `FR-AN-03` | Compute monthly appointment volume per doctor. | MVP | `ASG` `CH-1`. |
| `FR-AN-04` | Compute average patient rating per doctor. | MVP | `ASG` `CH-1`; depends on `REVIEW`. |
| `FR-AN-05` | Operator sees only their own analytics. | MVP | `CH-3`. |
| `FR-AN-06` | Admin platform analytics: total users, active appointments, top specialties. | MVP | `ASG` `D-3.2`. |
| `FR-AN-07` | Analytics are computed in the database, not in application memory. | REC | Scalability (`NFR-SCALE-02`). |

### 2.16 `CONTACT` — Contact & support

Assignment ref `P-8`.

| ID | Requirement | Priority | Notes |
| --- | --- | --- | --- |
| `FR-CON-01` | Contact form with name, email, subject, message. | MVP | `ASG` `P-8`. |
| `FR-CON-02` | Support ticket submission persisted to MongoDB. | MVP | `ASG` `P-8`. |
| `FR-CON-03` | Support hotlines and emergency helpline displayed. | MVP | `ASG` `P-8`. Realistic values required (`M-5`). |
| `FR-CON-04` | Interactive map of the facility/office. | MVP | `ASG` `P-8`. **`Q-09` resolved: OpenStreetMap** (Leaflet) — no API key required. |
| `FR-CON-05` | Admin can list and manage support tickets. | MVP | `ASG` `P-8` ("support ticket submission" + `D-3` platform oversight). |

### 2.17 `SITE` — Public website

Assignment refs `L-1`, `L-2`, `P-1`–`P-9`, `M-4`, `M-5`.

| ID | Requirement | Priority | Notes |
| --- | --- | --- | --- |
| `FR-SITE-01` | Navbar: brand logo + healthcare icon. | MVP | `ASG` `L-1`. |
| `FR-SITE-02` | Navbar links: Home, Find Specialists, Clinics & Departments, How It Works, AI Health Assistant. | MVP | `ASG` `L-1`. The AI link must lead to a clearly labelled "coming soon" state while `AI` is deferred (`Q-10`). |
| `FR-SITE-03` | Unauthenticated navbar shows Login + Register. | MVP | `ASG` `L-1`. |
| `FR-SITE-04` | Authenticated navbar shows avatar, name, role badge and dropdown (role-specific Dashboard, My Appointments/Schedule Queue, Profile Settings, Logout). | MVP | `ASG` `L-1`. |
| `FR-SITE-05` | Footer: logo, health disclaimer, copyright, quick links, X (Twitter) logo. | MVP | `ASG` `L-2`. |
| `FR-SITE-06` | Hero with animated banner and specialist search (specialty or city). | MVP | `ASG` `P-1`. |
| `FR-SITE-07` | Founding specialist section (top-rated verified doctors, dynamic). | MVP | `ASG` `P-2`. |
| `FR-SITE-08` | Department cards for the six specialties. | MVP | `ASG` `P-3`. |
| `FR-SITE-09` | "How CareSync Works" 4-step workflow. | MVP | `ASG` `P-4`. Step 3 is *Instant Payment* — must be presented as not-yet-available (`Q-10`). |
| `FR-SITE-10` | Trust metrics banner + testimonial slider. | MVP | `ASG` `P-5`. Metrics must be real or clearly marked (§4 `BR-41`). |
| `FR-SITE-11` | All Doctors page with search, department and price filters. | MVP | `ASG` `P-6`; backed by `FR-DISC-*`. |
| `FR-SITE-12` | About Us page. | MVP | `ASG` `P-7`. |
| `FR-SITE-13` | Contact page. | MVP | `ASG` `P-8`; §2.16. |
| `FR-SITE-14` | My Profile page. | MVP | `ASG` `P-9`; §2.2. |
| `FR-SITE-15` | Responsive layouts at mobile/tablet/desktop. | MVP | `ASG` `M-4`, `O` §3. |
| `FR-SITE-16` | Dark/light theme toggle with persisted preference. | **Optional** | `ASG` `O-1`. |

### 2.18 `NOTIFY` — Notifications & toasts

| ID | Requirement | Priority | Notes |
| --- | --- | --- | --- |
| `FR-NOT-01` | All user feedback uses toasts; `alert()`/`confirm()`/`prompt()` are forbidden. | MVP | `ASG` `M-5`. Lint-rule enforcement recommended. |
| `FR-NOT-02` | Toast on login, register, logout, booking, cancellation, slot save, review submit. | MVP | `ASG` `M-5`, `L-1` (logout toast). |
| `FR-NOT-03` | Loading and error states accompany every async action. | MVP | `ASG` `M-4`. |
| `FR-NOT-04` | In-app notifications for appointment status changes. | REC | doc 02 module `notifications`. |

### 2.19 `PAY` — Payment integration (**IMPLEMENTED — Stripe**)

Stripe-hosted Checkout is implemented end-to-end; SSLCommerz is not used. The Express API owns
Stripe secrets and payment state (verified webhooks only); the Next.js client redirects to the
hosted Checkout URL and displays API-verified status.

| ID | Requirement | Implemented contract |
| --- | --- | --- |
| `PY-1` | Gateway flow (Stripe) confirming bookings. | `POST /api/payments/checkout` (patient, own appointment only) creates one open Stripe Checkout Session per appointment from the server-side fee; `POST /api/webhooks/stripe` verifies signatures against the raw body and updates state idempotently |
| `PY-2` | Sandbox configuration on Express + Next.js. | `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `PAYMENT_FEE_CURRENCY` in backend `.env.example` (names only); frontend needs no Stripe secrets. Fees are stored and charged in BDT at 1:1 (`unit_amount = fee × 100`), Adaptive Pricing is disabled, and the legacy `PAYMENT_CURRENCY` / `PAYMENT_FX_RATE` variables are ignored |
| `PY-3` | `/success`, `/fail`, `/cancel` callback redirects. | `/payment/success` polls API status (never marks paid on redirect), `/payment/cancel` (Stripe `cancel_url`), `/payment/fail` shows webhook-recorded failure with retry |
| `PY-4` | Persist transaction ID, booking reference, status (Paid/Unpaid), timestamp. | `payments` collection: Stripe session/PaymentIntent ids, `bookingRef`, fee/charge amounts, currencies, `status` (`PENDING`/`PAID`/`FAILED`/`CANCELLED`/`EXPIRED`/`REFUNDED`), timestamps, failure reason; appointments mirror `paymentStatus` (`UNPAID`/`PENDING`/`PAID`/`FAILED`/`REFUNDED`), `amountPaid`, `paymentReference`, `paidAt`. `paymentWebhookEvents` enforces unique Stripe event ids |

Payment endpoints are protected by `requireAuth` (session cookie or Bearer JWT) plus role/ownership
checks. Cancelling an appointment cancels its open payment and expires the Stripe session; a late
successful payment is auto-refunded and recorded as `REFUNDED`. Revenue analytics sum only
webhook-verified `PAID` appointments (`paymentAnalyticsAvailable: true`).

### 2.20 `AI` — AI health assistant (**DEFERRED**)

`DEFERRED` — architecture reserved only.

| ID | Requirement | Reserved contract |
| --- | --- | --- |
| `AI-1` | LLM provider on the backend (any SDK). | `/api/assistant/*` route slot; `AI_*` env slots |
| `AI-2` | Interactive chat interface for patients. | `/assistant` page slot; navbar link present but disabled |
| `AI-3` | Symptom triage + department recommendation + specialist suggestion. | Needs `DEPT` and `DISCOVERY` (doc 05 §5) |
| `AI-4` | Safety disclaimer that AI advice is not professional medical advice. | Mandatory when implemented |

---

## 3. Mandatory technical challenges

### 3.1 `CH-1` — MongoDB aggregation pipeline

`ASG`: implement `GET /api/analytics/operator` with `$match`, `$group`, `$project` producing **total revenue, monthly appointment volume, and average patient ratings per doctor**.

| Aspect | Definition |
| --- | --- |
| `$match` | Restrict to the authenticated operator (`doctorId`) and, optionally, a date range. |
| `$group` | `_id: { doctorId, month }` → `appointmentCount`, `revenue`, `ratingAvg`. |
| `$project` | Rename/derive output fields; suppress internals; include `month` as `YYYY-MM`. |
| Rating sub-aggregation | `$lookup` or a separate grouped pass over `reviews` with `$avg`. |
| Output | `{ doctorId, totals: { appointments, revenue, ratingAvg }, months: [...] }` |

`REC` Two-stage design: appointments pipeline and reviews pipeline, combined server-side, to keep each
pipeline readable and index-friendly.

**Constraint (approved, `Q-08`):** `revenue` is the **actual recorded total**. Until `PY*` exists it is `0`, and the
UI must state that payment analytics are unavailable until payment integration — never an estimate, never a
placeholder (`BR-40`).

### 3.2 `CH-2` — Slot collision & double-booking prevention

`ASG`: before saving a booking, verify the requested doctor ID, date and time are not already booked with `CONFIRMED` status; reject collisions with a clean error.

| Layer | Mechanism |
| --- | --- |
| Application guard | Query for a `CONFIRMED` appointment on `{ doctorId, slotId }`; reject with `409 CONFLICT`. |
| **Database-level guarantee** | **Unique partial index** on `appointments { doctorId, slotId }` where `status ∈ { PENDING, CONFIRMED, IN_PROGRESS }`, plus a unique index on `slots { doctorId, date, startTime }`. |
| Concurrency | The unique index is the authority: two simultaneous requests race, one wins, the loser receives a duplicate-key error translated to `409`. No check-then-write race. |
| Slot creation overlap | Same index pattern prevents overlapping slot inserts for a doctor. |

`REC` The partial unique index is required — an application-only check is not safe under concurrency. This
is the single most important correctness guarantee in the booking flow.

### 3.3 `CH-3` — Role-based authorization middleware

`ASG`: secure `/api/appointments`, `/api/slots`, `/api/admin/*`, validate identity server-side, reject with `401`/`403`.

| Aspect | Definition |
| --- | --- |
| Identity | Validated per request — a session cookie **or** a Bearer JWT (both issued by Better Auth), resolved through one `resolveAuthContext()` entry point. Never reconstructed from client input, and the role is always re-derived server-side (`06-jwt-authentication-approach.md` §6.1). |
| `401` | No/invalid/expired credential. |
| `403` | Authenticated but lacking the required role or ownership. |
| `404` | Used instead of `403` where existence disclosure is itself sensitive (other patients' records) — doc 02 `BR-12`. |
| Ownership | Row-level check on `patientId` / `doctorId` / `clinicId` derived from the session, never the body. |
| Escalation prevention | `role` is server-owned and not writable by API input; `ADMIN` is unreachable from registration. |

**`ASG` says "JWT".** **`Q-01` resolved:** the project keeps Better Auth and enables its official **JWT plugin**, so
`/api/auth/token` mints JWTs verified against `/api/auth/jwks`. The API accepts either the session cookie or a
`Bearer` JWT and resolves both through a **single** authorization layer (`requireAuth` / `requireRole`). No second
authentication system is introduced. Full design, security analysis and test plan:
`06-jwt-authentication-approach.md`.

### 3.4 `CH-4` — Compound query, pagination & filtering

`ASG`: doctor search with compound multi-field filtering (department, min/max fee, location), sorting, and server-side `.skip()`/`.limit()`.

| Aspect | Definition |
| --- | --- |
| Filters | `department`, `specialty`, `location`, `minFee`, `maxFee`, `q`, `condition`. Composable — all present filters apply. |
| Sort allowlist | `fee_asc`, `fee_desc`, `rating_desc`, `newest`. Unknown values rejected, never interpolated. |
| Pagination | `page` (≥1) and `limit` (1–50, default 12) → `.skip((page-1)*limit).limit(limit)`. |
| Response | `{ items, page, limit, total, totalPages }` so the UI can render paging. |
| Indexes | Compound index on `{ specialtyId, consultationFee, location }` variants to support the filter set. |
| Only bookable | Unverified/suspended doctors excluded at query level, not in the UI. |

---

## 4. Business rules & edge cases

Authorization rules `BR-01`–`BR-37` are **defined in `02-user-roles-permissions.md` §6** and are not repeated
here. The rules below are functional/domain rules introduced by this document.

| ID | Rule | Edge case handled |
| --- | --- | --- |
| `BR-38` | Unverified, suspended or rejected doctors never appear in search results and cannot receive bookings. | Filtered in the query, not the view. |
| `BR-39` | A patient reads only their own records, appointments, payments and reviews. | Direct URL/ID guess returns `404`. |
| `BR-40` | **No fabricated revenue (approved).** No booking is presented as payment-confirmed while `PAY` is deferred. Revenue is reported as the **actual recorded total — `0`** — and the UI must state that payment analytics are unavailable until payment integration. Values are never estimated, extrapolated or placeholder-filled. | Operator with zero appointments sees `0` labelled as such, not a fabricated figure. |
| `BR-41` | Trust metrics and testimonials must come from real data or be explicitly labelled as illustrative. | Prevents `M-5` (zero lorem ipsum) violations. |
| `BR-42` | Patients and clinics cannot create or modify doctor schedules. A doctor cannot modify another doctor's schedules. | Enforced by session-derived `doctorId`. |
| `BR-43` | Slot times must be in the future and `start < end`. | Rejected at `VAL-09`/`VAL-10`. |
| `BR-44` | Two appointments cannot occupy the same doctor + date + time. | Unique partial index (§3.2). |
| `BR-45` | Cancelled appointments release the slot; the slot becomes bookable again, but history is retained. | Cancelling does not hard-delete the appointment. |
| `BR-46` | Appointment status changes follow the §2.9 transition table; all others return `409`. | `COMPLETED → CANCELLED` is rejected. |
| `BR-47` | A review requires a `COMPLETED` appointment owned by the reviewer, exactly once. | Prevents rating manipulation. |
| `BR-48` | A suspended account cannot log in, book, or be booked. | Checked at session resolution. |
| `BR-49` | Deleting a department/specialty that has doctors attached is refused. | Referential integrity (`NFR-DB-02`). |
| `BR-50` | Deleting a slot that a non-cancelled appointment occupies is refused. | Must cancel first. |
| `BR-51` | Profile image URLs must be from the permitted upload path (ImgBB) or an allowlisted host. | Prevents stored-XSS via `javascript:`/`data:` URLs. |

---

## 5. Validation catalogue

| ID | Field / input | Rule |
| --- | --- | --- |
| `VAL-01` | `name` | 2–80 chars, trimmed, required |
| `VAL-02` | `email` | RFC-shaped address, lowercased, unique |
| `VAL-03` | `phone` | Optional; E.164 or local format, digits/+/- /space |
| `VAL-04` | `bio` | Optional, ≤500 chars, plain text (no HTML) |
| `VAL-05` | `password` | **Resolved (`Q-02`):** minimum **6** characters, at least **one uppercase** and **one lowercase** letter — exactly as the assignment specifies |
| `VAL-06` | `imageUrl` | Valid absolute URL, https, allowlisted host (`BR-51`) |
| `VAL-07` | `consultationFee` | Number, ≥0, ≤100000, 2-decimal precision |
| `VAL-08` | `department` / `specialty` | Must reference an existing reference document |
| `VAL-09` | `startTime` / `endTime` | Valid `HH:mm`, `start < end`, length 10–480 min |
| `VAL-10` | `date` | Valid ISO date, not in the past |
| `VAL-11` | `mode` | Enum `IN_PERSON` \| `ONLINE` |
| `VAL-12` | `rating` | Integer 1–5 |
| `VAL-13` | Pagination | `page ≥ 1`, `1 ≤ limit ≤ 50` |
| `VAL-14` | Sort keys | Allowlisted enum only |
| `VAL-15` | Object IDs | Valid id format; malformed → `400`, not `500` |
| `VAL-16` | Free-text fields (subject, message, notes) | Length-bounded, HTML-stripped |
| `VAL-17` | `role` in any request body | Ignored/rejected — never writable by clients |

All validation runs server-side with Zod; the frontend mirrors it for UX only (`REC`).

---

## 6. Success & failure scenarios

| Flow | Success | Failure |
| --- | --- | --- |
| Register (patient) | Account created, session issued, toast, redirect to patient dashboard | Duplicate email → `422` + inline error; weak password → `400` + field error |
| Register (operator) | Account created with `verificationStatus: PENDING`, restricted dashboard | Invalid account type → `400` |
| Login | Session cookie set, role-aware redirect + toast | Wrong password → `401`; suspended → `403` + message |
| Google login | OAuth round-trip, session issued | Provider not configured → button hidden/disabled with explanatory toast |
| Create slot | Slot persisted, toast, appears in schedule | Overlap/duplicate → `409` + toast; past date → `400` |
| Book appointment | Appointment `PENDING`, slot blocked, operator queue updated | Slot taken concurrently → `409`, UI refreshes availability (**CH-2**) |
| Confirm/attend/complete | Status advances per transition table; patient sees updated badge | Invalid transition → `409`; wrong operator → `403` |
| Cancel appointment | Status `CANCELLED`, slot released, history retained | Not owner → `403`; already `COMPLETED` → `409` |
| Write consultation note | Note saved, visible to patient, downloadable | No appointment relationship → `403` |
| Submit review | Rating stored, doctor average recalculated | No completed appointment → `403`; duplicate → `409` |
| Doctor search | Filtered, sorted, paginated result set | Invalid sort/limit → `400` with allowed values |
| Operator analytics | Aggregation returns totals + monthly series | Unauthenticated → `401`; non-operator → `403` |
| Admin verify doctor | Status `VERIFIED`, listing becomes bookable + badge | Non-admin → `403`; already verified → `409` |
| Admin role change | Role persisted and audited | Self-escalation → `403`; unknown role → `400` |
| Protected route (refresh) | Session restored, page renders | Expired → redirect to login preserving intended path |

---

## 7. Non-functional requirements

Realistic, verifiable targets — no arbitrary performance promises.

### Security & privacy
| ID | Requirement |
| --- | --- |
| `NFR-SEC-01` | All secrets in environment variables; `.env*` never committed; `.env.example` documents every key. |
| `NFR-SEC-02` | Cookies `httpOnly` + `sameSite=lax`, `Secure` in production. |
| `NFR-SEC-03` | Sessions validated server-side per request; no trust in client-supplied role/user id. |
| `NFR-SEC-04` | Password hashing via Better Auth (scrypt). Plaintext never stored or logged. |
| `NFR-SEC-05` | CORS restricted to configured origins with credentials. |
| `NFR-SEC-06` | Helmet security headers; `x-powered-by` disabled. |
| `NFR-SEC-07` | No stack traces or internal messages in production responses. |
| `NFR-SEC-08` | Rate limiting on auth endpoints (`REC`). |
| `NFR-SEC-09` | Verification documents readable only by admin (doc 02 `BR-23`). |

### Performance & scalability
| ID | Requirement |
| --- | --- |
| `NFR-PERF-01` | Search and list endpoints paginated server-side; no unbounded result sets. |
| `NFR-PERF-02` | Indexes back every filter/sort path used by `CH-1` and `CH-4`. |
| `NFR-PERF-03` | Aggregations run in MongoDB, not in Node memory. |
| `NFR-SCALE-01` | Stateless API processes; session state in MongoDB, so the API can scale horizontally. |
| `NFR-SCALE-02` | Module boundaries allow independent growth of bookings, records and analytics. |

### Usability & accessibility
| ID | Requirement |
| --- | --- |
| `NFR-UX-01` | Responsive at 360 / 768 / 1280 / 1440 px. |
| `NFR-UX-02` | Consistent visual hierarchy, contrast, whitespace, typography, equal card heights (`M-4`). |
| `NFR-UX-03` | Toasts only; no `alert`/`confirm`/`prompt` (`M-5`). |
| `NFR-UX-04` | Keyboard navigable; visible focus; labelled inputs; semantic landmarks. |
| `NFR-UX-05` | Colour contrast ≥ WCAG AA (4.5:1 body text). |
| `NFR-UX-06` | All content realistic medical data; zero lorem ipsum (`M-5`). |

### Maintainability & observability
| ID | Requirement |
| --- | --- |
| `NFR-MAINT-01` | Controllers/services/routes/middlewares separated; no business logic in routes. |
| `NFR-MAINT-02` | All routes registered from `index.ts`; one Express initialization. |
| `NFR-MAINT-03` | Strict TypeScript, no `any` in module boundaries. |
| `NFR-MAINT-04` | Consistent response envelope `{ success, message, data }` / `{ success, message, errors }`. |
| `NFR-MAINT-05` | Central error handler; typed operational errors. |
| `NFR-LOG-01` | Structured request logging (method, path, status, duration). |
| `NFR-LOG-02` | Errors logged with context; secrets and clinical data never logged. |
| `NFR-DB-01` | Indexes for uniqueness, ownership and filtering; see §3.2 and §3.4. |
| `NFR-DB-02` | Referential integrity for department/specialty/slot references (`BR-49`, `BR-50`). |

### Deployment reliability
| ID | Requirement |
| --- | --- |
| `NFR-DEP-01` | Frontend on Vercel, backend on Render/Vercel, both public. |
| `NFR-DEP-02` | Zero CORS errors, 404s or 504s on route reload; private routes restore session on refresh (`M-6`). |
| `NFR-DEP-03` | Environment variables configured per platform; no build-time secret leakage. |
| `NFR-DEP-04` | MongoDB Atlas with IP allowlist; connection string only in env. |

---

## 8. MVP vs optional classification

| Class | Contents |
| --- | --- |
| **MVP** | `AUTH`, `USER`, `PATIENT`, `DOCTOR`, `CLINIC`, `DEPT`, `DISCOVERY`, `SLOT`, `APPT`, `RECORD`, `REVIEW`, `DASH-PAT` (except `FR-DP-07`), `DASH-OP`, `DASH-ADMIN` (except `FR-DA-10`), `ANALYTICS`, `CONTACT`, `SITE` (except `FR-SITE-16`), `NOTIFY`, all four challenges `CH-1`–`CH-4` |
| **Optional (distinction)** | `FR-PAT-04` Saved Specialists (`O-3`), `FR-SITE-16` Theme toggle (`O-1`), PDF consultation invoice (`O-2`) |
| **Deferred** | `PAY` (`PY-1`–`PY-4`), `AI` (`AI-1`–`AI-4`), `FR-DP-07` payment history UI, `FR-DA-10` transaction audit UI |

Note: `O-2` (PDF invoice) is *payment-adjacent* — it can be produced as a consultation receipt without a
gateway. Confirm in `Q-11` whether it stays optional-now or waits for `PAY`.

---

## 9. Decisions register

All previously open questions now have a recorded decision. **Resolved** items are binding and are reflected
throughout this document, doc 04 and doc 05. **Open** items remain unanswered.

### 9.1 Resolved

| ID | Question | **Decision** (approved) | Consequence |
| --- | --- | --- | --- |
| `Q-01` | `CH-3` specifies JWT; project uses session cookies | **Keep Better Auth. Use its JWT plugin** — no second auth system. Full design in `06-jwt-authentication-approach.md`. | `CH-3` satisfied by a JWKS-verified JWT credential alongside the session cookie; one authorization layer. |
| `Q-02` | Password rule conflict (≥8/no-case vs brief's ≥6 + upper + lower) | **Follow the assignment exactly:** minimum **6** characters, at least **one uppercase** and **one lowercase** letter. | `VAL-05` and `FR-AUTH-08` updated; `emailAndPassword.minPasswordLength` changes from 8 → 6 and a case check is added. |
| `Q-03` | Google OAuth credentials absent | **Use Google OAuth.** | Decision recorded. ⚠️ **No credentials exist in the environment** — `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` are empty in `.env` and every other env file. Login stays disabled until they are supplied (§9.3). |
| `Q-04` | Avatar upload host | **ImgBB.** | `FR-USER-02` confirmed; `IMGBB_API_KEY` required at implementation time. |
| `Q-05` | Clinic-as-operator clinical access | **Restricted clinic access approved.** Clinics manage scheduling and relevant appointment operations but **cannot access private clinical records by default**. | `FR-CLIN-06` and `FR-REC-07` resolved; doc 02 `BR` §5.2-3 stands unchanged. `D-2.2` narrowed accordingly. |
| `Q-06` | Payment-dependent UI while `PAY` is deferred | **Honest empty state + "unavailable until payment integration"** messaging. | `FR-DP-07`, `FR-DA-10`. |
| `Q-08` | Revenue in `CH-1`/`D-2.3`/`D-3.2` while payments are deferred | **No fabricated revenue.** Show **zero recorded revenue** and clearly state that payment analytics are unavailable until payment integration. | `BR-40` restated below; aggregation still implemented and returns a real `0`. |
| `Q-09` | Map provider for `P-8` | **OpenStreetMap** (Leaflet). | `FR-CON-04` confirmed; no API key needed. |
| `Q-13` | Test credentials for the README | **Prepare demo credentials during deployment.** | Admin (`admin@caresync.com`), plus seeded Doctor/Operator and Patient accounts, created as part of the deployment step (`SUB-1`). |
| `Q-15` | UI component library | **Deferred until UI/UX planning.** | `ST-2` remains open; no component library is selected in this phase. |

### 9.2 Still open

| ID | Question | Options | Recommendation |
| --- | --- | --- | --- |
| `Q-07` | Does a booking require operator confirmation, or auto-confirm? | (a) Always operator-confirmed; (b) auto-confirm if the slot is free; (c) per-doctor setting. | (a) — matches the Pending/Confirmed badges in `D-1.1`. |
| `Q-10` | "AI Health Assistant" is a navbar link and a "How It Works" step while `AI` is deferred. | (a) Visible with "coming soon"; (b) hidden until implemented; (c) omit from nav. | (a) — keeps the required nav structure (`L-1`) honest. |
| `Q-11` | Is the PDF consultation invoice (`O-2`) payment-adjacent and therefore deferred? | (a) Optional now, receipt without a gateway; (b) defer with `PAY`. | (a). |
| `Q-12` | "Diagnostic centers" appear in the overview but have no role in `AU-2`. | (a) Treat as a clinic subtype; (b) out of scope; (c) future provider type. | (a) — a clinic may declare diagnostic services; no new role. |
| `Q-14` | Trust metrics (`P-5`) are stated as "e.g. 10,000+ Consultations". | (a) Compute from live data; (b) label as illustrative. | (a) where possible, else (b) — `BR-41`. |
| `Q-16` | `CH-3` token scope: accept cookie **or** JWT everywhere, or require Bearer for `/api/admin/*`? | (a) Either credential everywhere; (b) Bearer-only for admin routes. | (a); tighten to (b) only if the grader requires exclusivity. |

### 9.3 Blockers introduced by these decisions

| Blocker | Detail | Unblocks |
| --- | --- | --- |
| **Google OAuth credentials** | `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are empty in `.env`, `.env.example` and the frontend `.env`. The decision to use Google is recorded, but `FR-AUTH-05` cannot be enabled or tested until real values are supplied. | `AU-4`, `FR-AUTH-05` |
| **ImgBB API key** | `IMGBB_API_KEY` is not present. | `P-9`, `FR-USER-02` |
| **Password policy change** | Current Better Auth config enforces ≥8 with no case rule. It must be changed to ≥6 + upper + lower — a config edit at implementation time, not a documentation change. | `AU-5`, `FR-AUTH-08` |

---

*No application code was written or modified in producing this document. Payment and AI remain deferred.*
