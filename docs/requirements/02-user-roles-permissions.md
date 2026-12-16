# 02 — User Roles & Permissions

**Project:** CareSync — Next-Gen Telehealth & Specialist Care Booking Platform
**Document:** Requirements engineering · Role & authorization specification
**Status:** Draft — awaiting approval
**Audience:** Product, backend, frontend

---

## 0. Scope, sources and how to read this document

### 0.1 Authoritative sources used

This document was written from the CareSync assignment brief as it exists in the
repository. The brief itself was **not found as a file** in the project (see
`Q-01` in §7), so requirements were derived from:

| Source | What it contributes |
| --- | --- |
| Assignment brief — *Future Architecture Considerations* module list (`Assignment 10/README.md`) | The canonical feature/module inventory |
| Assignment brief — project initialization stage | Role set (Patient / Doctor / Clinic / Admin), exclusion of unbuilt features |
| This task's instructions | Required document sections and business rules |

### 0.2 Requirement tags

Every statement that is not purely descriptive is tagged, so the assignment's
requirements stay distinguishable from my proposals:

| Tag | Meaning |
| --- | --- |
| **`[ASG]`** | Directly required by the assignment brief / module inventory. |
| **`[REC]`** | My recommendation. Needs your approval before it becomes a requirement. |
| **`[OPEN]`** | Unresolved — a decision is required from you. Cross-referenced in §7. |

### 0.3 Module inventory this spec is built on

`[ASG]` The following modules are in scope for CareSync, and nothing else:

`auth` · `users` · `doctors` · `clinics` · `departments` · `specialties` ·
`verifications` · `availability` · `appointments` · `payments` · `records` ·
`reviews` · `assistant` · `analytics` · `notifications`

### 0.4 Explicitly out of scope

`[ASG]` CareSync is **not** a hospital ERP or a clinical system of record. The
following are not in the brief and are excluded from this document: pharmacy,
laboratory/LIS, insurance claim processing, inventory, payroll, HR, admissions
or bed management. Any appearance of these in later sections should be read as
absent.

---

## 1. Role descriptions

### 1.0 Modelling note: role vs. account type

**`[OPEN]` `Q-02`** — "Clinic" is not a person. Two models are possible:

| Model | Description | Trade-off |
| --- | --- | --- |
| **A. Flat role** *(assumed here)* | One `User` document per account. `role ∈ {patient, doctor, clinic, admin}`. A clinic account is a single login representing the facility. | Simplest, matches "define 4 roles". No multi-user clinic teams. |
| **B. Organization + membership** | `Clinic` is an organization entity; users join it with a clinic-scoped role (`owner`, `staff`). | Enables clinic staff, ownership transfer and audit. More complex. |

This document assumes **Model A** because the assignment names exactly four
roles. Everything below is written so it can migrate to Model B without changing
the permission *rules* — only where the "clinic identity" comes from changes.

### 1.1 Guest (unauthenticated)

Not a role — an access state, included because public browsing is required.

`[REC]` A guest may browse the doctor/clinic/specialty directory and read public
profiles. **No** booking, no personal data, no dashboards. Any attempt to reach a
protected route redirects to sign-in.

### 1.2 Patient

**Purpose:** a person seeking telehealth or in-person specialist care.

**Main responsibilities** `[ASG]`

- Maintain accurate personal, contact and health-profile information.
- Book, attend, reschedule and cancel appointments within policy.
- Pay for consultations and keep payment status current.
- Submit reviews **only** for appointments they actually attended.
- Manage their own consent and preferences.

**Feature access** `[ASG]` — *users, departments, specialties, doctors, clinics,
availability, appointments, payments, records, reviews, notifications, assistant*

- Search and filter doctors by specialty, department, clinic, language, rating.
- View doctor profiles, credentials (public portion) and published availability.
- Book / reschedule / cancel an appointment.
- Join a telehealth consultation session.
- View own appointment history, prescriptions, records and invoices.
- Review a doctor or clinic after a completed appointment.
- Receive and manage notifications.
- Use the AI health assistant.

**Dashboard requirements**

| Area | Must show |
| --- | --- |
| Primary | Next upcoming appointment with countdown + join/book actions |
| Secondary | Recent visit history; outstanding payments; records shared with them |
| Notifications | Unread count and latest items |
| Quick actions | *Book appointment*, *Find a specialist*, *Ask the assistant* |
| Profile | Profile completeness prompts; missing contact/health info |

**Accessible pages** `[REC]` naming — see §4 for the matrix.

`/` · `/doctors` · `/doctors/[doctorId]` · `/clinics` · `/clinics/[clinicId]` ·
`/departments` · `/specialties` · `/auth/sign-in` · `/auth/sign-up` ·
`/dashboard` · `/dashboard/appointments` · `/dashboard/appointments/[id]` ·
`/dashboard/records` · `/dashboard/payments` · `/dashboard/reviews` ·
`/dashboard/notifications` · `/dashboard/profile` · `/dashboard/assistant` ·
`/consult/[appointmentId]`

**Allowed actions**

| Action | Scope |
| --- | --- |
| Create | Own profile data, appointment requests, reviews (for own completed appointments), payment intents, assistant conversations |
| Read | Public catalog (doctors, clinics, departments, specialties) + **own** appointments, records, payments, reviews, notifications |
| Update | Own profile, own review (inside the edit window), reschedule of own eligible appointment |
| Delete | Cancel own eligible appointment, withdraw own review inside the window, delete own assistant conversations, request account deletion |

**Restricted actions** — must be denied server-side

- Reading any other patient's data in any form, including existence disclosure.
- Reading clinical notes authored by a doctor (patient sees the *shared* record, not the private draft).
- Reading internal verification documents, moderation notes or audit logs.
- Creating or editing doctor/clinic credentials, availability, or verification status.
- Marking an appointment `completed`, `no_show` or `in_progress`.
- Accessing `/admin/*` or `/clinic/*` or `/doctor/*` routes.
- Refunds, payouts, or any payment mutation beyond initiating a payment.

**Data ownership & boundaries**

Owns: `User` (self), `Appointment` (as `patientId`), `PatientRecord` (as
`patientId`), `Review` (as author), `Payment` (as payer), `AIConversation`,
`Notification`.

Boundary: a patient may **never** be an implicit reader of a document merely
because their doctor authored it. Row-level membership on `patientId` is
required on every read path.

### 1.3 Doctor

**Purpose:** a licensed practitioner delivering consultations.

**Main responsibilities** `[ASG]`

- Maintain a professional profile and current, verifiable credentials.
- Keep published availability accurate; block time when unavailable.
- Accept or decline appointment requests from their queue.
- Conduct consultations and document clinical notes/prescriptions.
- Mark outcome (`completed` / `no_show`) for their own appointments.
- Keep a valid licence; respond to verification requests.
- Engage with reviews received.

**Feature access** `[ASG]` — *auth, users, doctors, availability, appointments,
records, reviews, payments, notifications, specialties, departments, assistant*

- Professional profile, specialties, department and clinic affiliations.
- Availability: recurring slot templates, one-off slots, leave/blocked time.
- Appointment queue with accept/decline and status transitions.
- Consultation workspace: notes, prescriptions, patient history for their patients.
- Earnings/settlement view (read-only).
- Reviews received, with the ability to reply.
- Verification state and document submission.
- Notifications.
- AI health assistant (see `Q-06` for the clinical-use boundary).

**Dashboard requirements**

| Area | Must show |
| --- | --- |
| Primary | Today's schedule / next consultation |
| Queue | Pending appointment requests awaiting accept/decline |
| Alerts | Verification state changes; licence expiry; unread notifications |
| Profile | Profile completeness and missing-credential prompts |
| Financial | Current-period earnings summary (read-only) |
| Standing | Aggregate rating and unanswered reviews |

**Accessible pages** `[REC]` naming

`/doctor` · `/doctor/dashboard` · `/doctor/profile` · `/doctor/verification` ·
`/doctor/availability` · `/doctor/appointments` · `/doctor/appointments/[id]` ·
`/doctor/patients` · `/doctor/patients/[patientId]` · `/doctor/reviews` ·
`/doctor/earnings` · `/doctor/notifications` · `/consult/[appointmentId]`

**Allowed actions**

| Action | Scope |
| --- | --- |
| Create | Own availability slots, clinical notes/prescriptions **for own patients**, review replies, verification submission |
| Read | Own appointments; records of patients they are actively treating; own earnings; own reviews |
| Update | Own profile and credentials; own slots; own draft notes; accept/decline own appointment requests; own appointment status transitions |
| Delete | Own **future** availability slots; own **unfinalised** draft notes; withdraw own verification submission |

**Restricted actions**

- Reading a patient's records with no appointment relationship.
- Reading another doctor's private notes, earnings, or slot definitions.
- Approving their own verification, or any doctor/clinic verification.
- Creating clinics or department/specialty reference data.
- Issuing refunds, editing payment amounts, or seeing patient payment instruments.
- Deleting a finalised record, a paid invoice, or a review authored by a patient.
- Editing a review's rating on behalf of a patient (reply only).
- Accessing platform analytics or any other tenant's data.

**Data ownership & boundaries**

Owns: `DoctorProfile` (self), `AvailabilitySlot` (self), `ClinicalNote` /
`Prescription` (as author), `Appointment` (as `doctorId`, shared ownership with
the patient).

Boundary: a doctor's read access to patient data is **derived** from an existing
`Appointment` relationship, and (per `Q-05`) optionally limited to a time window
around that appointment. The relationship is the grant — not the record itself.

### 1.4 Clinic

**Purpose:** the facility account representing a practice or hospital branch.

**Main responsibilities** `[ASG]`

- Maintain the clinic profile: identity, address, contact, facilities, images.
- Define which departments and specialties the clinic offers.
- Associate and remove doctors; keep affiliations current.
- Publish clinic-level operating hours.
- Oversee clinic-level appointment volume and doctor coverage.
- Respond to reviews about the clinic.
- Track settlements/earnings at clinic level.

**Feature access** `[ASG]` — *clinics, doctors, departments, specialties,
availability, appointments, payments, reviews, notifications*

- Clinic profile and facility information.
- Department/specialty mapping restricted to what the clinic offers.
- Doctor affiliation: invite, list, remove.
- Clinic-level hours; aggregate availability view of affiliated doctors.
- Clinic-wide appointment oversight (**metadata only** — see boundary below).
- Clinic reviews with reply.
- Settlement/revenue reporting.

**Dashboard requirements**

| Area | Must show |
| --- | --- |
| Primary | Today's clinic-wide appointment volume and coverage |
| People | Affiliated doctors, their verification state, pending affiliation invites |
| Alerts | Unverified/expiring-credential doctors; unread notifications |
| Financial | Settlement summary and pending payouts (read-only) |
| Standing | Aggregate clinic rating; reviews awaiting reply |
| Profile | Clinic profile completeness |

**Accessible pages** `[REC]` naming

`/clinic` · `/clinic/dashboard` · `/clinic/profile` · `/clinic/verification` ·
`/clinic/departments` · `/clinic/doctors` · `/clinic/appointments` ·
`/clinic/schedule` · `/clinic/reviews` · `/clinic/settlements` ·
`/clinic/notifications`

**Allowed actions**

| Action | Scope |
| --- | --- |
| Create | Own clinic profile (once), affiliation invites, clinic-hour definitions, verification submission, review replies |
| Read | Own clinic data; public profile data of affiliated doctors; clinic-level appointment **metadata**; own settlements |
| Update | Own clinic profile, own department/specialty mapping, own clinic hours |
| Delete | Own affiliation links, own unpublished clinic resources, withdraw own verification submission |

**Restricted actions** — the critical boundary

- **Reading any patient clinical content:** notes, prescriptions, diagnoses,
  attachments, or patient identity beyond what an appointment-oversight view
  strictly requires (`[REC]` see `Q-04`).
- Reading a doctor's private notes or personal (non-clinic) availability.
- Editing a doctor's personal profile or personal slots (`[REC]` — see `Q-03`).
- Verifying/approving doctors.
- Issuing refunds or mutating payments.
- Reading another clinic's data, earnings or settlements.
- Creating or moderating patient reviews.

**Data ownership & boundaries**

Owns: `ClinicProfile` (self), `ClinicHours`, `Affiliation`
(clinic↔doctor link), clinic-scoped `Payment`/settlement records, `Review`
received (as subject).

Boundary: the clinic is the **operator** of a facility, not a party to the
doctor–patient relationship. It may see *that* an appointment exists and *which*
doctor covers it, but not *what was discussed*.

### 1.5 Admin

**Purpose:** platform operator with platform-wide authority.

**Main responsibilities** `[ASG]`

- Verify and approve doctors and clinics.
- Govern user accounts (inspect, suspend, reinstate).
- Maintain reference data: departments and specialties.
- Oversee appointments and resolve disputes.
- Oversee payments, refunds and settlement anomalies.
- Moderate reviews.
- Monitor platform analytics.
- Manage notification configuration and broadcasts.
- Keep a complete audit trail.

**Feature access** `[ASG]` — all modules.

**Dashboard requirements**

| Area | Must show |
| --- | --- |
| Work queue | Pending doctor/clinic verifications, with ageing |
| Growth | New users, doctors, clinics, appointments over time |
| Commercial | GMV, refunds, settlement anomalies |
| Integrity | Flagged/moderated reviews, open disputes |
| Operations | Failed notifications, system health, recent admin actions |
| Reference | Department/specialty coverage gaps |

**Accessible pages** `[REC]` naming

`/admin` · `/admin/dashboard` · `/admin/verifications` · `/admin/users` ·
`/admin/doctors` · `/admin/clinics` · `/admin/departments` ·
`/admin/specialties` · `/admin/appointments` · `/admin/payments` ·
`/admin/reviews` · `/admin/analytics` · `/admin/notifications` ·
`/admin/audit-logs` · `/admin/settings`

**Allowed actions**

| Action | Scope |
| --- | --- |
| Create | Departments, specialties, admin accounts (provisioned), notification templates, broadcasts, refunds, dispute records |
| Read | All platform data, subject to the clinical-access rule below |
| Update | Verification decisions, user status, clinic/doctor profile corrections, reference data, appointment overrides (with reason), payment/refund state, review moderation |
| Delete | Reference data, reviews (moderation), notification templates; **soft-delete only** for users with history (`Q-08`) |

**Restricted actions**

- **Editing clinical content.** Admin may *read* records only through an
  audited break-glass path (`Q-07`); admin-authored clinical edits must be
  impossible.
- Changing their own role, or escalating privileges without a second admin.
- Deleting audit logs — append-only, non-deletable.
- Reading patient payment instruments (card numbers, etc.) — never stored/exposed.
- Hard-deleting users, appointments, payments or records that have financial or
  clinical history.

**Data ownership & boundaries**

Admin owns *governance*, not data. Every admin read of patient-identifying or
clinical data must be recorded with actor, target, reason and timestamp
`[REC]`.

---

## 2. Role and permission matrix

**Legend**

- `C` create · `R` read · `U` update · `D` delete · `—` no access
- Scope in parentheses. Letters may differ per operation within a cell.
- For resource 1, `C` means self-registration; multiple scopes are separated by `·`. Inline `Q-nn` refs point to §7.
- `(public)` = readable by guests too.
- `(audited)` = permitted only via the audit path in `Q-07`.

| # | Resource | Patient | Doctor | Clinic | Admin |
| --- | --- | --- | --- | --- | --- |
| 1 | Own user account / profile | `CRU` (self) · `D` via request | `CRU` (self) · `D` via deactivation | `CRU` (self) · `D` via deactivation | `CRUD` (all) |
| 2 | Doctor professional profile | `R` (public) | `CRU` (self) · `D` via deactivation | `R` (affiliated, public fields) | `CRUD` (all) |
| 3 | Clinic profile | `R` (public) | `R` (affiliated) | `CRU` (self) · `D` via deactivation | `CRUD` (all) |
| 4 | Department / Specialty (reference) | `R` (public) | `R` (public) | `R` (public) · `U` own mapping | `CRUD` (all) |
| 5 | Doctor/Clinic verification | `—` | `CU` (own submission) · `R` own status | `CU` (own submission) · `R` own status | `CRUD` (decision, all) |
| 6 | Availability / schedule | `R` (published slots, to book) | `CRUD` (own slots) | `R` (aggregate) · `CU` clinic hours | `CRUD` (all, override w/ reason) |
| 7 | Appointment | `CR` (own) · `U` reschedule own · `D` cancel own | `RU` (own) · `U` status transitions · `D` cancel own | `R` (own clinic, metadata) | `CRUD` (all, audited) |
| 8 | Payment / invoice | `C` (own payment) · `R` own | `R` own earnings | `R` own settlements | `CRU` (all, refunds) · `D` soft only |
| 9 | Patient record / prescription | `R` own shared records | `CRU` own authored · `R` own patients | `—` | `R` (audited) · `—` write |
| 10 | Review & rating | `CRU D` (own, in window) | `R` own received · `U` reply only | `R` own received · `U` reply only | `CRUD` (moderation) |
| 11 | AI health assistant conversation | `CRUD` (own) | `—` (`Q-06`) | `—` | `R` (audited, aggregate only) |
| 12 | Analytics | `—` | `R` own performance summary | `R` own clinic summary | `CRUD` (platform) |
| 13 | Notifications | `RU` own | `RU` own | `RU` own | `CRU` templates/broadcast |
| 14 | User administration (suspend/reinstate) | `—` | `—` | `—` (`Q-02`) | `CRU` (all, audited) |
| 15 | Review moderation / disputes | `C` (own complaint) | `C` (own dispute) | `C` (own dispute) | `CRUD` (all) |
| 16 | Audit log | `—` | `—` | `—` | `R` only (append-only) |

**Reading the matrix:** cells 9 and 16 are the enforcement-critical ones — the
clinic column of resource 9 must be `—`, and admin access there must be
conditional rather than unconditional.

---

## 3. Dashboard responsibilities

| Dashboard | Primary responsibility | Must-do actions | Must-not-do |
| --- | --- | --- | --- |
| **Patient** | Surface the next appointment and keep the patient's own care loop moving | Book, reschedule, cancel, join consult, pay, review | Any view of another patient, any clinical authoring |
| **Doctor** | Turn availability into completed consultations with documented outcomes | Accept/decline, open consult, write note, set outcome, manage slots | Verification self-approval, patient data outside own caseload, refunds |
| **Clinic** | Keep the facility staffed, published and discoverable | Affiliate doctors, map departments, set hours, reply to reviews | Any clinical content, any doctor's private data, any other clinic |
| **Admin** | Keep the platform trustworthy: people verified, data clean, money correct | Verify, suspend, moderate, resolve disputes, refund, curate reference data | Editing clinical content, deleting audit history, self-escalation |

`[REC]` Every dashboard's default landing view should be the role's **work
queue**, not a generic statistics wall — the verification queue for admin,
pending requests for doctor, next appointment for patient, coverage for clinic.

---

## 4. Page access matrix

`[REC]` Route naming is my proposal; the *access boundaries* are the requirement.
`G` = guest allowed · `✔` = role allowed · `—` = denied (redirect to sign-in or
403).

| Page / route | G | Patient | Doctor | Clinic | Admin |
| --- | --- | --- | --- | --- | --- |
| `/` home | `G` | ✔ | ✔ | ✔ | ✔ |
| `/doctors`, `/doctors/[id]` | `G` | ✔ | ✔ | ✔ | ✔ |
| `/clinics`, `/clinics/[id]` | `G` | ✔ | ✔ | ✔ | ✔ |
| `/departments`, `/specialties` | `G` | ✔ | ✔ | ✔ | ✔ |
| `/auth/sign-in`, `/auth/sign-up` | `G` | ✔ | ✔ | ✔ | ✔ |
| `/dashboard`, `/dashboard/appointments*` | — | ✔ own | — | — | — |
| `/dashboard/records` | — | ✔ own | — | — | — |
| `/dashboard/payments` | — | ✔ own | — | — | — |
| `/dashboard/reviews` | — | ✔ own | — | — | — |
| `/dashboard/assistant` | — | ✔ | — | — | — |
| `/dashboard/profile` | — | ✔ | — | — | — |
| `/consult/[appointmentId]` | — | ✔ participant | ✔ participant | — | ✔ (audited) |
| `/doctor/**` | — | — | ✔ | — | ✔ |
| `/doctor/patients/[patientId]` | — | — | ✔ own caseload | — | ✔ (audited) |
| `/clinic/**` | — | — | — | ✔ | ✔ |
| `/admin/**` | — | — | — | — | ✔ |
| `/admin/audit-logs` | — | — | — | — | ✔ read-only |

`[REC]` Two structural rules:

1. Route guards are a **convenience**, never the boundary. Every protected
   endpoint re-checks ownership server-side (§6). A user who guesses
   `/admin/users` gets a 403 from the API regardless of the UI.
2. A role mismatch returns `403`, not `404`, for authenticated users — except
   where existence disclosure itself is sensitive (patient records → `404`,
   consistent with §1.2).

---

## 5. Data access & ownership rules

### 5.1 Ownership fields

`[REC]` Every sensitive document carries explicit ownership so authorization is a
row-level check, not an inference:

| Collection | Owner field(s) | Relationship fields |
| --- | --- | --- |
| `User` | `_id` | `role` |
| `DoctorProfile` | `userId` | `clinicIds[]`, `specialtyIds[]`, `departmentIds[]` |
| `ClinicProfile` | `userId` | — |
| `Affiliation` | `clinicId` + `doctorId` | `status` |
| `AvailabilitySlot` | `doctorId` (personal) / `clinicId` (clinic hours) | — |
| `Appointment` | `patientId` + `doctorId` | `clinicId`, `status` |
| `ClinicalNote` / `Prescription` | `authorId` (doctor) | `patientId`, `appointmentId` |
| `Payment` | `payerId` (patient) | `appointmentId`, `payeeId` |
| `Review` | `authorId` (patient) | `subjectId` (doctor/clinic), `appointmentId` |
| `AIConversation` | `userId` | — |
| `Notification` | `userId` | — |
| `AuditLog` | — (append-only) | `actorId`, `targetId` |

### 5.2 Access boundaries

1. **Default deny.** Access is granted by an explicit ownership or relationship
   match. Absence of a rule means *no access*.
2. **Own-data-only for patients.** Every patient read path filters on
   `patientId == session.userId`. This is non-negotiable and is the single
   highest-risk boundary in the system.
3. **Clinical content is doctor↔patient only.** The `clinic` role has **no**
   access to notes, prescriptions or attachments. Clinic appointment views
   expose scheduling metadata (time, doctor, status, patient *reference*) —
   never clinical content. See `Q-04`.
4. **Derived doctor access.** A doctor reads a patient's record because an
   `Appointment` links them. When the relationship ends or expires, the access
   path must be re-evaluated rather than cached. See `Q-05`.
5. **Verification documents are admin-only.** Submitted licences/IDs are never
   visible to patients, other doctors, or clinics. Only the submitting account
   sees its own submission.
6. **Payment instruments are never exposed.** Only amount, status, method label
   and timestamps are readable. No account may read full card/bank details.
7. **AI conversations are private to the owning user.** Not readable by the
   treating doctor by default — see `Q-06`.
8. **Admin reads of clinical/identifying data are audited.** See `Q-07`.
9. **Tenant isolation for clinics.** Clinic-scoped queries filter on
   `clinicId == session.clinicId`. Aggregations across clinics are admin-only.
10. **Reference data is global read, admin write.** Departments and specialties
    are public to read and modifiable only by admin.

---

## 6. Important authorization business rules

Format: rule → enforcement. All rules are enforced **server-side**; the UI only
reflects them.

### 6.1 Doctor profile & schedule ownership

| ID | Rule | Enforcement |
| --- | --- | --- |
| `BR-01` | A doctor may create, read and update **only their own** professional profile. | Owner check on `DoctorProfile.userId`. |
| `BR-02` | A doctor may manage **only their own** availability slots; no other doctor or clinic may edit them. | Owner check on `AvailabilitySlot.doctorId`. |
| `BR-03` | A clinic may not silently mutate a doctor's personal slots. Any clinic-driven schedule change requires the doctor's action or an explicit, recorded override. | See `Q-03`. |
| `BR-04` | Deleting a slot that an appointment already occupies is forbidden; it must be closed, not removed. | Referential check before delete. |
| `BR-05` | Removing an affiliation must not orphan confirmed appointments; it requires a resolution path (reassign or cancel-with-notice). | Guard on `Affiliation` removal. |

### 6.2 Clinic profile & associated doctors

| ID | Rule | Enforcement |
| --- | --- | --- |
| `BR-06` | A clinic may create, read and update **only its own** profile. | Owner check on `ClinicProfile.userId`. |
| `BR-07` | A clinic may associate a doctor only via an invitation the doctor accepts. | `Affiliation.status` state machine: `invited → active → removed`. |
| `BR-08` | A clinic may remove an affiliation at any time, but the doctor may equally leave; both are audited. | `Affiliation` transitions + audit entry. |
| `BR-09` | A clinic may map only departments/specialties it offers; it cannot create reference data. | Write denied outside admin role. |
| `BR-10` | Only **verified** clinics may publish a profile or invite doctors. | Status gate on `verification.status == 'verified'`. |

### 6.3 Patient privacy

| ID | Rule | Enforcement |
| --- | --- | --- |
| `BR-11` | A patient may read **only their own** medical records, appointments, payments and reviews. | Row-level `patientId` filter on every read path; no client-supplied identity. |
| `BR-12` | Unauthorized access attempts to another patient's resource return `404`, not `403`, to avoid existence disclosure. | Uniform not-found response. |
| `BR-13` | A doctor may read a patient's clinical data only while an appointment relationship justifies it. | Relationship lookup per request; see `Q-05`. |
| `BR-14` | Patients never see a doctor's private drafts or internal notes — only finalised, shared records. | Record `visibility` state. |
| `BR-15` | Access to records is logged for every non-owning reader (doctor, admin). | Audit write on read of `ClinicalNote`/`Prescription`. |

### 6.4 Admin platform operations

| ID | Rule | Enforcement |
| --- | --- | --- |
| `BR-16` | Admin actions that affect others (suspend, verify, refund, override) require a reason and are audited. | Audit entry with actor, target, reason. |
| `BR-17` | An admin may not change their own role or create another admin without a second-admin confirmation. | `Q-09`. |
| `BR-18` | Audit logs are append-only and cannot be edited or deleted by anyone, including admin. | No update/delete API on `AuditLog`. |
| `BR-19` | Admin cannot author or edit clinical content — read-only, and only via the audited path. | Write denied on records for admin role. |

### 6.5 Doctor verification & approval

| ID | Rule | Enforcement |
| --- | --- | --- |
| `BR-20` | Doctors and clinics start unverified and cannot receive bookings or appear in search until verified. | Status gate on directory queries and booking. |
| `BR-21` | Only admin may set `verification.status` to `verified`/`rejected`. Self-approval is impossible at the data layer. | Admin-only transition. |
| `BR-22` | A rejection must carry a machine-readable reason and be resubmittable. | `status='rejected'` requires `reason`. |
| `BR-23` | Verification documents are admin-only and never exposed to any other role. | Field-level access restriction. |
| `BR-24` | Suspension (admin) revokes all downstream capability immediately — no bookings, no consults, no payouts. | Capability check on `user.status`. |

### 6.6 Appointment ownership & cancellation

`[REC]` Proposed lifecycle, with the roles permitted to trigger each transition:

```
pending ──accept──▶ confirmed ──start──▶ in_progress ──complete──▶ completed
```

| Transition | Triggered by (only) | Notes |
| --- | --- | --- |
| `pending → confirmed` | Doctor (accept) | Clinic cannot. |
| `pending → cancelled` | Patient, Doctor, Admin | Declined request. |
| `pending → rescheduled` | Patient (proposal), Doctor (confirm) | Creates a new linked appointment. |
| `confirmed → in_progress` | Doctor (or scheduled start) | Patient joins the consult session. |
| `confirmed → cancelled` | Patient (before cutoff), Doctor (reason), Admin | Refund rules in `BR-26`. |
| `confirmed → rescheduled` | Patient, Doctor | See `BR-31`. |
| `confirmed → no_show` | Doctor / system timeout | After the grace period. |
| `in_progress → completed` | Doctor / system on session end | Required before a review is possible (`BR-32`). |
| `in_progress → cancelled` | Admin (dispute) only | Patient cannot; `BR-29`. |
| any → `cancelled` | Admin (force, with reason) | Audited; `BR-30`. |

Terminal states: `completed`, `cancelled`, `no_show`.

| ID | Rule | Enforcement |
| --- | --- | --- |
| `BR-25` | A patient may cancel **only their own** appointment, and only while status is `pending` or `confirmed`. | Owner + status check. |
| `BR-26` | Cancellation by the patient inside the cutoff window forfeits refund eligibility; cancellation by the doctor/admin always refunds in full. | `Q-10`. |
| `BR-27` | A doctor may cancel **only their own** appointment, and must supply a reason; the patient is notified and refunded. | Owner + reason + refund hook. |
| `BR-28` | Only the doctor (or a system timeout) may mark `completed` / `no_show`. Patients and clinics cannot. | Status-transition role check. |
| `BR-29` | `in_progress` and `completed` appointments cannot be cancelled by the patient; disputes go to admin. | Transition guard. |
| `BR-30` | Admin may force-cancel or reassign any appointment with a reason; the action is audited. | Admin override + audit. |
| `BR-31` | Rescheduling creates a link between the old and new appointment rather than mutating history. | `rescheduledFrom` reference. |
| `BR-32` | A review may be submitted only for the author's own `completed` appointment, exactly once. | `appointmentId` required + unique per appointment. |
| `BR-33` | Clinics may not cancel individual appointments in this iteration — they influence coverage through affiliation and hours. | See `Q-11`. |

### 6.7 Cross-cutting

| ID | Rule | Enforcement |
| --- | --- | --- |
| `BR-34` | Authorization is centralized: no module may implement its own role check. One policy/session layer decides. | Single authorization service. |
| `BR-35` | Roles are exclusive per account (Model A). Multi-role accounts are not supported. | `Q-02`. |
| `BR-36` | Ownership is always derived from the authenticated session, never from request body/query. | Input schema excludes owner fields. |
| `BR-37` | Admin accounts are provisioned, never self-registered; public sign-up allows only `patient`, `doctor`, `clinic`. | Registration allowlist. |

---

## 7. Unresolved questions & architectural decisions

| ID | Question | Options | My recommendation |
| --- | --- | --- | --- |
| `Q-01` | **The assignment brief could not be found in the repository**, and `docs/requirements/01-*` does not exist. | (a) You supply the brief / `01` doc and I reconcile; (b) treat this document as the requirement baseline. | (a) — please confirm, so `[ASG]` tags are trustworthy. |
| `Q-02` | Is "Clinic" a flat role or an organization with member users? | Model A (flat) vs Model B (org + membership + ownership transfer). | Model A now; design the policy layer so Model B is additive. |
| `Q-03` | May a clinic edit a doctor's availability or profile? | (a) Never; (b) only slots the clinic owns; (c) clinic-mediated with doctor consent. | (b) — clinic hours are clinic-owned; personal slots stay doctor-owned. |
| `Q-04` | What patient information may a clinic see in appointment oversight? | (a) Nothing identifying; (b) schedule metadata + patient name; (c) full details. | (b) — name, time, doctor, status. Never clinical content. |
| `Q-05` | How long does a doctor retain record access after an appointment? | (a) Forever (ongoing care); (b) while appointment is active + N days; (c) patient-revocable. | (b) with a generous window (e.g. 90 days), plus break-glass for emergency; needs your number. |
| `Q-06` | Can the AI assistant see or be seen by doctors? | (a) Patient-private only; (b) doctor-visible summaries; (c) doctor-shareable on consent. | (a) for this stage; (c) later. |
| `Q-07` | Does admin get a break-glass path into clinical records? | (a) No access ever; (b) audited, reason-required, read-only; (c) full access. | (b). |
| `Q-08` | Are deletes hard or soft across clinical/financial data? | (a) All soft; (b) soft for history-bearing, hard for drafts; (c) hard. | (b). |
| `Q-09` | Is there a super-admin / second-approver tier? | (a) Single admin tier; (b) super-admin for role changes. | (a) now — adding a role contradicts "do not invent features". |
| `Q-10` | What is the patient cancellation cutoff, and the refund policy inside it? | e.g. 2h / 24h; full / partial / none. | 2 hours; no refund inside, full refund before. Needs your number. |
| `Q-11` | May a clinic cancel or reassign an appointment? | (a) No; (b) request only; (c) yes with reason. | (a) for this iteration. |
| `Q-12` | Who may create a doctor account? | (a) Self-registration + verification; (b) clinic-invite only; (c) admin only. | (a) — matches `BR-20`/`BR-21`. |
| `Q-13` | Is patient data ever visible to a doctor *before* an appointment exists (e.g. booking triage)? | (a) No; (b) limited intake info only. | (b) — the patient chooses what the triage form shares. |
| `Q-14` | Multi-tenancy: can one doctor affiliate with multiple clinics? | (a) Yes; (b) single clinic per doctor. | (a) — the assignment lists clinics plural and the data model supports it. |
| `Q-15` | Does the assistant need its own permission boundary from `records`? | (a) Same boundary; (b) separate consent flag. | (b) — explicit consent before the assistant reads records. |

---

## 8. Summary of decisions taken (subject to approval)

**Inherited from the assignment**

`[ASG]` Four roles: Patient, Doctor, Clinic, Admin. Module inventory as listed
in §0.3. Unbuilt features excluded. No fifth role invented.

**Recommended in this document**

1. Centralized, policy-based authorization — one decision point (`BR-34`).
2. Default-deny, ownership-derived-from-session authorization (`BR-36`, §5.2).
3. **Clinic never sees clinical content** — the strongest boundary proposed here
   (`BR` §5.2-3, `Q-04`).
4. Doctor's patient access is *relationship-derived*, not permanent (`BR-13`).
5. Verification gates all capability for doctors and clinics (`BR-20`–`BR-24`).
6. `404` instead of `403` for other patients' resources (`BR-12`).
7. Appointment lifecycle with explicit role-limited transitions (`§6.6`).
8. Audited, reason-required admin actions and an append-only audit log
   (`BR-16`, `BR-18`).
9. Reviews are appointment-verified and one-per-appointment (`BR-32`).
10. Guests get catalog read-only; every other path requires authentication.

**Blocking before implementation**

- `Q-01` (missing brief/`01` doc) — affects confidence in `[ASG]` tagging.
- `Q-02` (clinic model) — changes the data model, not the rules.
- `Q-10` (cutoff/refund numbers) — needed for `payments` + `appointments`.
- `Q-05` (record-access window) — needed for `records`.

---

*No application code, authentication, or database functionality was written or
modified in producing this document.*
