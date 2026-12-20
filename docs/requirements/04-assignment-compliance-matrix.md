# 04 — Assignment Compliance Matrix

**Project:** CareSync — Next-Gen Telehealth & Specialist Care Booking Platform
**Assignment:** Assignment-10_CAT_0001
**Primary source:** `docs/requirements/assignment-requirements.md`
**Status:** Draft — awaiting approval
**Companions:** `03-functional-requirements.md` (FR IDs), `02-user-roles-permissions.md` (roles/authorization), `git-commit-tracker.md` (commit evidence)

---

## 0. How to read this document

### 0.1 Section codes

Section codes mirror the assignment's own headings, so traceability is direct.

| Code | Assignment section |
| --- | --- |
| `M-n` | Mandatory Requirements to Score 100% |
| `L-n` | Layout & Page Structure (Navbar / Footer) |
| `AU-n` | Authentication & Authorization System |
| `P-n` | Home & Key Pages Requirements |
| `D-n` | Dynamic Role-Based Dashboards |
| `PY-n` | Payment Integration |
| `AI-n` | AI Integration |
| `CH-n` | Technical Challenges (Mandatory 4) |
| `O-n` | Optional Requirements (For Distinction) |
| `ST-n` | Recommended Tech Stack Summary |
| `SUB-n` | What to Submit |

### 0.2 Status values

| Status | Meaning |
| --- | --- |
| **Existing** | Implemented and verified in the current codebase. |
| **Partial** | Partly implemented (e.g. backend done, UI missing). |
| **Planned** | Specified in doc 03, not yet built. |
| **Deferred** | In the assignment, excluded from this phase by stakeholder decision. |
| **Not Started** | No design or code decision recorded yet. |

### 0.3 Coverage summary

| Class | Count |
| --- | --- |
| Total assignment line items captured | **71** |
| Mandatory (`MVP`) | **60** |
| Optional (distinction) | **3** |
| Deferred (AI only — Stripe payments implemented) | **4** |

No mandatory requirement is silently omitted. Items that cannot be fully satisfied by code alone
(deployment, submission links, commit counts) are marked with their evidence source.

### 0.4 Resolved decisions (approved)

These were open in the first draft and are now binding. Requirements below reflect them.

| ID | Decision | Rows affected |
| --- | --- | --- |
| `Q-01` | Keep Better Auth; use its **JWT plugin** to satisfy `CH-3` — no second auth system. Design: `06-jwt-authentication-approach.md`. | `AU-1`, `CH-3` |
| `Q-02` | Password: **min 6, ≥1 uppercase, ≥1 lowercase** (assignment-exact). | `AU-5` |
| `Q-03` | **Use Google OAuth** — but no credentials exist in the environment. | `AU-4` |
| `Q-04` | **ImgBB** for avatar uploads. | `P-9` |
| `Q-05` | **Restricted clinic access** — scheduling and appointment operations only; no private clinical records by default. | `D-2.2` |
| `Q-08` | **No fabricated revenue** — show zero recorded revenue and state that payment analytics are unavailable until payment integration. | `D-1.2`, `D-2.3`, `D-3.2`, `D-3.3`, `CH-1` |
| `Q-09` | **OpenStreetMap** for the contact-page map. | `P-8` |
| `Q-13` | Demo credentials prepared **during deployment**. | `SUB-1`, `M-2` |
| `Q-15` | UI component library **deferred** to UI/UX planning. | `ST-2` |

Still open: `Q-07`, `Q-10`, `Q-11`, `Q-12`, `Q-14`, `Q-16` — see `03-functional-requirements.md` §9.2.

---

## 1. Mandatory requirements to score 100%

| ID | Assignment requirement | Functional requirement | Module | Priority | Status | Verification method |
| --- | --- | --- | --- | --- | --- | --- |
| `M-1a` | ≥20 meaningful commits on the **client** repository | — (process) | repo | Mandatory | **0 / 20** | `docs/git-commit-tracker.md`; `git rev-list --count` on the public client repo |
| `M-1b` | ≥12 meaningful commits on the **server** repository | — (process) | repo | Mandatory | **1 / 12** | `docs/git-commit-tracker.md`; `git rev-list --count` on the public server repo |
| `M-2` | README with project name, summary, live URL, test credentials (Admin/Doctor/Patient), local setup, key features | — (docs) | repo | Mandatory | Partial | README review against the 6 required elements |
| `M-3` | Env security: DB strings, JWT/secret keys, payment keys, AI keys in `.env` | `NFR-SEC-01` | config | Mandatory | Existing (secrets) / Planned (payment, AI slots) | `git grep` for secrets; `.env.example` completeness |
| `M-4` | Design standards: hierarchy, contrast, whitespace, typography, consistent card heights | `NFR-UX-02` | `SITE` | Mandatory | Not Started | Visual review at 4 breakpoints |
| `M-5` | Zero lorem ipsum; no `alert`/`confirm`/`prompt`; toasts instead | `NFR-UX-03`, `NFR-UX-06`, `FR-NOT-01` | `NOTIFY`, `SITE` | Mandatory | Not Started | Repo-wide grep for `alert(`/`confirm(`/`prompt(`; copy review |
| `M-6` | Deployed on Vercel/Render; zero CORS/404/504 on route reload; private routes persist auth on refresh | `NFR-DEP-01`, `NFR-DEP-02`, `FR-AUTH-07` | deployment | Mandatory | Not Started | Live URL smoke test incl. hard refresh on a private route |

---

## 2. Layout & page structure

### 2.1 `L-1` Navbar

| ID | Assignment requirement | Functional requirement | Module | Priority | Status | Verification |
| --- | --- | --- | --- | --- | --- | --- |
| `L-1a` | CareSync logo with modern healthcare icon | `FR-SITE-01` | `SITE` | Mandatory | Not Started | Visual check, all breakpoints |
| `L-1b` | Links: Home, Find Specialists, Clinics & Departments, How It Works, AI Health Assistant | `FR-SITE-02` | `SITE` | Mandatory | Not Started | Nav renders all five; AI link state per `Q-10` |
| `L-1c` | Unauthenticated: prominent Login + Register | `FR-SITE-03` | `SITE` | Mandatory | Not Started | Logged-out browser check |
| `L-1d` | Authenticated: avatar, name, role badge, dropdown (role-specific Dashboard, My Appointments/Schedule Queue, Profile Settings, Logout with toast) | `FR-SITE-04`, `FR-NOT-02` | `SITE`, `NOTIFY` | Mandatory | Not Started | Log in as each of the 3 roles; confirm dropdown content + logout toast |

### 2.2 `L-2` Footer

| ID | Assignment requirement | Functional requirement | Module | Priority | Status | Verification |
| --- | --- | --- | --- | --- | --- | --- |
| `L-2` | Brand logo, health disclaimer, copyright, quick nav links, social links with modern X logo | `FR-SITE-05` | `SITE` | Mandatory | Not Started | Footer render check; disclaimer text present |

---

## 3. Authentication & authorization

| ID | Assignment requirement | Functional requirement | Module | Priority | Status | Verification |
| --- | --- | --- | --- | --- | --- | --- |
| `AU-1` | BetterAuth / NextAuth or JWT + role-based middleware | `FR-AUTH-09` | `AUTH` | Mandatory | **Existing** | Better Auth 1.7 + `requireAuth`/`requireRole`; JWT plugin closes the literal JWT requirement (`Q-01`, doc 06) |
| `AU-2` | Roles: Admin, Operator (Doctor/Clinic), User (Patient) | `FR-AUTH-02`, `FR-AUTH-03` | `AUTH` | Mandatory | **Existing** | `role` + `providerType` in the user document |
| `AU-3` | Registration: Name, Email, Password, Role Selection (Patient or Doctor/Operator), Profile Image URL | `FR-AUTH-01`, `FR-AUTH-02`, `FR-USER-02` | `AUTH`, `USER` | Mandatory | Partial (backend Existing, UI Not Started) | Register form fields; `providerType` mapping; image URL validation `VAL-06` |
| `AU-4` | Login: email + password **and** Google OAuth | `FR-AUTH-04`, `FR-AUTH-05` | `AUTH` | Mandatory | Partial — **decision made, credential blocked** | Password login verified. `Q-03` resolved in favour of Google, but `GOOGLE_CLIENT_ID`/`SECRET` are empty in every env file (§9.3 of doc 03) |
| `AU-5` | Password validation: min 6, ≥1 uppercase, ≥1 lowercase | `FR-AUTH-08`, `VAL-05` | `AUTH` | Mandatory | **Decided — config change pending** | `Q-02` resolved: follow the assignment exactly. `minPasswordLength` 8 → 6 plus a case check. Verify by attempting invalid passwords |

---

## 4. Home & key pages

| ID | Assignment requirement | Functional requirement | Module | Priority | Status | Verification |
| --- | --- | --- | --- | --- | --- | --- |
| `P-1` | Animated hero banner + search bar (specialty or city) | `FR-SITE-06`, `FR-DISC-03` | `SITE`, `DISCOVERY` | Mandatory | Not Started | Hero animation plays; search returns filtered doctors |
| `P-2` | Featured Medical Specialists — top-rated verified doctors, dynamic from MongoDB | `FR-DISC-11` | `DISCOVERY` | Mandatory | Not Started | Change a doctor's rating → section updates |
| `P-3` | Browse by Department — interactive cards for the 6 specialties | `FR-SITE-08`, `FR-DEPT-01` | `DEPT`, `SITE` | Mandatory | Not Started | All six names present; each card links to a filtered listing |
| `P-4` | How CareSync Works — 4 steps (Find Doctor → Pick Slot → Instant Payment → Get Consultation) | `FR-SITE-09` | `SITE` | Mandatory | Not Started | Four steps render; step 3 labelled per `Q-10` |
| `P-5` | Trust metrics banner + testimonial slider | `FR-SITE-10` | `SITE` | Mandatory | Not Started | Metrics traceable to real data or labelled (`BR-41`) |
| `P-6` | All Doctors page: search, department filter, pricing filters, instant booking links | `FR-DISC-01`…`FR-DISC-10`, `FR-SITE-11` | `DISCOVERY` | Mandatory | Not Started | Paginated API response; filters combine (`CH-4`) |
| `P-7` | About Us: vision, mission, advisory team, partner medical centers, clinical standards | `FR-SITE-12` | `SITE` | Mandatory | Not Started | Content review, realistic copy (`M-5`) |
| `P-8` | Contact: form (Name/Email/Subject/Message), hotlines, emergency helpline, interactive map, ticket submission | `FR-CON-01`…`FR-CON-05` | `CONTACT` | Mandatory | Not Started | Submit ticket → persisted in MongoDB; map renders via **OpenStreetMap** (`Q-09` resolved) |
| `P-9` | My Profile: personal info, bio, phone, avatar upload via ImgBB | `FR-USER-01`, `FR-USER-02` | `USER` | Mandatory | Not Started | **ImgBB confirmed** (`Q-04`); upload → hosted URL stored; needs `IMGBB_API_KEY` |

---

## 5. Dynamic role-based dashboards

### 5.1 `D-1` Patient dashboard — `/dashboard/patient`

| ID | Assignment requirement | Functional requirement | Module | Priority | Status | Verification |
| --- | --- | --- | --- | --- | --- | --- |
| `D-1.1` | My Appointments: upcoming + completed, status badges (Pending/Confirmed/Completed/Cancelled) | `FR-DP-01`, `FR-DP-02`, `FR-APPT-11` | `DASH-PAT`, `APPT` | Mandatory | Not Started | Book → badge transitions; patient sees only own rows |
| `D-1.2` | Payment History: transaction records, download receipts | `FR-DP-07` | `DASH-PAT`, `PAY` | Mandatory | **Implemented** | `/dashboard/patient/payments` lists every transaction attempt (pending, paid, failed, cancelled, expired, refunded) with a printable receipt at `/dashboard/patient/payments/[id]` |
| `D-1.3` | Cancel pending appointment with real-time backend update | `FR-DP-03`, `FR-APPT-06` | `DASH-PAT`, `APPT` | Mandatory | Not Started | Cancel → status changes and slot is released (`BR-45`) |

### 5.2 `D-2` Operator dashboard — `/dashboard/operator`

| ID | Assignment requirement | Functional requirement | Module | Priority | Status | Verification |
| --- | --- | --- | --- | --- | --- | --- |
| `D-2.1` | Create/edit/remove slots; prevent multiple slots at the same time; fields date, start/end, fee, mode; doctorId, clinic affiliation, doctor name injected from session | `FR-SLOT-01`…`FR-SLOT-11`, `CH-2` | `SLOT` | Mandatory | Not Started | Overlap attempt → `409`; tampered `doctorId` in body ignored (`FR-SLOT-03`) |
| `D-2.2` | My Patients Queue: patient lists, medical history/symptom logs, mark attendance, Pending→In-Progress→Completed, digital prescriptions, downloadable consultation notes | `FR-DO-02`…`FR-DO-06`, `FR-REC-02`…`FR-REC-04` | `DASH-OP`, `RECORD` | Mandatory | Not Started | Status transitions enforced; unauthorised record read → `403`. **`Q-05` resolved: clinic sees scheduling/appointment data only — clinical records are doctor-and-patient only** |
| `D-2.3` | Analytics & Earnings: aggregation of total appointments, revenue, patient feedback scores | `FR-DO-07`, `CH-1` | `ANALYTICS` | Mandatory | **Implemented** | `GET /api/analytics/operator` returns pipeline output with real revenue from `PAID` appointments verified by Stripe webhook; refunded, failed, pending and cancelled payments excluded |

### 5.3 `D-3` Admin dashboard — `/dashboard/admin`

| ID | Assignment requirement | Functional requirement | Module | Priority | Status | Verification |
| --- | --- | --- | --- | --- | --- | --- |
| `D-3.1` | Doctor verification & management: review pending, inspect licence documents, approve/reject, toggle badges, suspend/reactivate, manage user roles | `FR-DA-01`…`FR-DA-07`, `FR-DOC-06`, `FR-DOC-07` | `DASH-ADMIN`, `DOCTOR` | Mandatory | Not Started | Non-admin → `403`; approve → doctor becomes bookable + badged |
| `D-3.2` | Global overview: total revenue, total users, active appointments, top specialties | `FR-DA-08`, `FR-AN-06` | `DASH-ADMIN`, `ANALYTICS` | Mandatory | **Implemented** | Aggregation matches live data; revenue is the verified sum of `PAID` appointments (Stripe webhook confirmed) |
| `D-3.3` | Transaction audit of payments via SSLCommerz/Stripe | `FR-DA-10` | `DASH-ADMIN`, `PAY` | Mandatory | **Implemented** | `/dashboard/admin/payments` + `GET /api/payments/admin` show every Stripe transaction with status, amounts, references, timestamps and refund-required flags |

---

## 6. Payment integration — **IMPLEMENTED (Stripe)**

Stripe-hosted Checkout is implemented end-to-end on the Express API and Next.js client (SSLCommerz
was not used). The API owns the Stripe secret key, webhook signing secret, amount calculation
(derived from the server-side appointment fee) and payment persistence; the frontend only redirects
to the Stripe-hosted Checkout URL and displays API-verified status.

| ID | Assignment requirement | Implementation | Priority | Status |
| --- | --- | --- | --- | --- |
| `PY-1` | Secure gateway connection confirming bookings (Stripe) | `POST /api/payments/checkout` creates/resumes one open Stripe Checkout Session per appointment; ownership, role, status and amount are verified server-side. Payment state changes only from signature-verified webhooks at `POST /api/webhooks/stripe` | Mandatory | **Implemented** |
| `PY-2` | Sandbox configuration on Express + Next.js | `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `PAYMENT_FEE_CURRENCY` documented in backend `.env.example`; `.env.example` contains names only; frontend holds no Stripe secrets. Consultation fees are charged in BDT directly (1,200 BDT → `unit_amount: 120000`, `currency: 'bdt'`) with Adaptive Pricing disabled; legacy `PAYMENT_CURRENCY` / `PAYMENT_FX_RATE` variables are ignored | Mandatory | **Implemented** |
| `PY-3` | Handle `/success`, `/fail`, `/cancel` redirects | `/payment/success` polls API status (never marks paid from redirect), `/payment/cancel` handles Stripe `cancel_url`, `/payment/fail` shows the webhook-recorded failure reason and retry path | Mandatory | **Implemented** |
| `PY-4` | Persist transaction ID, booking reference, status (Paid/Unpaid), timestamp | `payments` collection stores Stripe Session/PaymentIntent ids, booking reference, appointment/patient snapshots, fee & charge amounts, currencies, transaction status (`PENDING`/`PAID`/`FAILED`/`CANCELLED`/`EXPIRED`/`REFUNDED`), timestamps and failure reason; appointments mirror `paymentStatus`, `amountPaid`, `paymentReference`, `paidAt`. Stripe event ids are unique (`paymentWebhookEvents`) for idempotency | Mandatory | **Implemented** |

**Integrity guarantees:** amount comes from the appointment record (client body accepts only
`appointmentId`; extra fields are rejected with `400`); webhook signatures are verified on the raw
request body; duplicate event deliveries are idempotent; one open payment per appointment is
enforced by a unique partial index; cancelled appointments cancel/expire open checkout sessions and
a late successful payment is auto-refunded via Stripe and recorded as `REFUNDED`; analytics use
only verified `PAID` appointments. Covered by `npm run verify:payments` (142 assertions) and the
frontend E2E flow.

---

## 7. AI integration — **DEFERRED**

| ID | Assignment requirement | Reserved contract | Priority | Status |
| --- | --- | --- | --- | --- |
| `AI-1` | LLM provider on the backend (any AI SDK) | `/api/assistant/*` route slot, `AI_*` env slots | **Deferred** | Deferred |
| `AI-2` | Interactive chat interface for patients | `/assistant` page slot; navbar link disabled (`Q-10`) | **Deferred** | Deferred |
| `AI-3` | Symptom triage + department recommendation + specialist suggestion | Depends on `DEPT` + `DISCOVERY` (doc 05 §5) | **Deferred** | Deferred |
| `AI-4` | Safety disclaimer that AI advice ≠ professional medical advice | Mandatory on implementation | **Deferred** | Deferred |

---

## 8. Technical challenges (mandatory 4)

| ID | Assignment requirement | Functional requirement | Module | Priority | Status | Verification |
| --- | --- | --- | --- | --- | --- | --- |
| `CH-1` | `GET /api/analytics/operator` using `$match`, `$group`, `$project` → total revenue, monthly appointment volume, average patient ratings per doctor | `FR-AN-01`…`FR-AN-05`, §3.1 | `ANALYTICS` | Mandatory | Planned | Assert pipeline stages present; verify output against seeded appointments/reviews. **Revenue is the recorded total and is `0` until `PY*`** (`Q-08`) |
| `CH-2` | Before saving a booking, verify doctor ID + date + time are not already `CONFIRMED`; reject collisions cleanly | `FR-APPT-02`, `FR-APPT-04`, `FR-SLOT-06`, `FR-SLOT-07`, §3.2 | `APPT`, `SLOT` | Mandatory | Planned | Concurrent booking script → exactly one success, one `409`; unique index exists |
| `CH-3` | Secure `/api/appointments`, `/api/slots`, `/api/admin/*`; validate identity; reject with `401`/`403` | `FR-AUTH-09`, §3.3, **doc 06** | `AUTH` | Mandatory | Partial — middleware **Existing**, JWT plugin Planned | **`Q-01` resolved:** Bearer JWT (Better Auth JWT plugin, JWKS-verified) accepted alongside the session cookie through one authorization layer. Unauthenticated → `401`; wrong role → `403`; forged `role` in body ignored; stale JWT role re-derived server-side |
| `CH-4` | Compound filtering (department, min/max fee, location) + sorting + server-side `.skip()`/`.limit()` | `FR-DISC-04`…`FR-DISC-09`, §3.4 | `DISCOVERY` | Mandatory | Planned | Combined-filter query test; assert `skip`/`limit` applied and totals correct |

---

## 9. Optional requirements (for distinction)

| ID | Assignment requirement | Functional requirement | Module | Priority | Status | Verification |
| --- | --- | --- | --- | --- | --- | --- |
| `O-1` | Theme toggle (dark/light) with persisted preference | `FR-SITE-16` | `SITE` | Optional | Planned | Toggle survives reload |
| `O-2` | Downloadable PDF consultation invoice (doctor registration no., fee breakdown, payment confirmation) | `FR-REC-04` adjacent | `RECORD` | Optional | Planned — scope question `Q-11` | PDF downloads with correct details |
| `O-3` | Saved Specialists / Wishlist for patients | `FR-PAT-04` | `PATIENT` | Optional | Planned | Save → appears in list; scoped to the patient |

---

## 10. Recommended tech stack

| ID | Assignment recommendation | Decision | Status |
| --- | --- | --- | --- |
| `ST-1` | Next.js (App Router) + TypeScript | Adopted — Next.js 16.5, TS | Existing |
| `ST-2` | Tailwind CSS v4 + ShadCN UI / Hero UI / DaisyUI | Tailwind v4 present; component library **deferred to UI/UX planning** (`Q-15`) | Partial — deferred |
| `ST-3` | Framer Motion / Motion + Lucide React icons | Planned | Not Started |
| `ST-4` | BetterAuth with MongoDB adapter (or JWT) | Adopted — Better Auth 1.7 + `@better-auth/mongo-adapter` | Existing |
| `ST-5` | Express.js (Node.js) with modular pattern | Adopted — Express 5, single `index.ts` entry | Existing |
| `ST-6` | MongoDB Atlas | Local MongoDB in dev; Atlas for deployment (`NFR-DEP-04`) | Partial |
| `ST-7` | SSLCommerz Sandbox (recommended) / Stripe | **Stripe implemented** — hosted Checkout + verified webhooks (SSLCommerz not used) | Implemented |
| `ST-8` | Any AI SDK (Gemini/Vercel/OpenAI/Anthropic) | **Deferred** | Deferred |
| `ST-9` | Vercel (frontend) & Render / Vercel (backend) | Planned | Not Started |

---

## 11. Submission requirements

| ID | Assignment requirement | Value / expectation | Status |
| --- | --- | --- | --- |
| `SUB-1` | Admin credentials | `admin@caresync.com` / `Admin@1234` (given in brief) — must exist in the deployed DB | `Q-13` resolved: demo credentials prepared **during deployment** (admin + seeded doctor/operator + patient). Admin provisioning remains out-of-band (`FR-AUTH-11`) |
| `SUB-2` | Live site link | `https://caresync-health.vercel.app` (given) — must resolve to this build | Not Started |
| `SUB-3` | Public GitHub repository (client) | `https://github.com/Saif-nyt/CareSync` — must be public | Existing (public flag unverified) |
| `SUB-4` | Public GitHub repository (server) | `https://github.com/Saif-nyt/CareSync-Server` — must be public | Existing (public flag unverified) |
| `SUB-5` | Explanation video | `caresync-explanation-video.mp4` referenced by the brief | Not Started |

---

## 12. Cross-cutting delivery requirements

Repeated here because they are graded independently of features.

| Requirement | Evidence | Notes |
| --- | --- | --- |
| **≥20 meaningful client commits** | `docs/git-commit-tracker.md` | Currently **0**. Scaffold and README commits do **not** count. |
| **≥12 meaningful server commits** | `docs/git-commit-tracker.md` | Currently **1** (`721cf61`). |
| **Public repositories** | `SUB-3`, `SUB-4` | Must be public at submission time. |
| **README** (`M-2`) | README in each repo | Six required elements; test credentials for all three roles (`Q-13`). |
| **Env variable security** (`M-3`) | `git grep` for secrets; `.env.example` | Payment/AI key slots reserved but empty. |
| **Toast notifications, never browser alerts** (`M-5`) | Grep for `alert(`/`confirm(`/`prompt(` | Lint rule recommended to prevent regressions. |
| **Realistic medical content** (`M-5`) | Copy review | Includes seeded doctors, specialties, testimonials, hotlines. |
| **Route-reload integrity** (`M-6`) | Live smoke test | Hard-refresh a private route; expect session retained, no 404/504/CORS error. |
| **Deployment platforms** (`NFR-DEP-01`) | Vercel + Render | Both must serve without cold-start 504s. |

---

## 13. Compliance gaps and blockers

| # | Gap | Affects | Status | Resolution |
| --- | --- | --- | --- | --- |
| 1 | `assignment-requirements.md` was empty at task start | traceability | **Resolved** | Brief populated and re-read; matrix rebuilt against it. |
| 2 | Google OAuth credentials absent from every env file | `AU-4`, `Q-03` | **Open — blocking** | Decision recorded (use Google). Needs `GOOGLE_CLIENT_ID`/`SECRET` and callback URI `http://localhost:5001/api/auth/callback/google` (prod: `<API_URL>/api/auth/callback/google`). |
| 3 | Password rule mismatch (≥8/no-case vs brief) | `AU-5`, `Q-02` | **Resolved** | Follow the assignment: min 6 + ≥1 uppercase + ≥1 lowercase. Config edit at implementation. |
| 4 | `CH-3` says JWT; project uses sessions | `AU-1`, `CH-3`, `Q-01` | **Resolved** | Better Auth JWT plugin: JWKS-verified JWT accepted alongside the cookie, one authorization layer. Design in `06-jwt-authentication-approach.md`. |
| 5 | Revenue-dependent UI with payments deferred | `D-1.2`, `D-2.3`, `D-3.2`, `D-3.3`, `Q-08` | **Resolved** | Stripe payments implemented: payment history, receipts, transaction audit and revenue analytics are driven by verified payment records only (no fabricated figures). |
| 6 | Clinic clinical-access conflict (`D-2.2` vs doc 02) | `Q-05` | **Resolved** | Restricted clinic access approved: scheduling/appointment operations only; no private clinical records by default. |
| 7 | ImgBB key missing | `P-9`, `Q-04` | **Open — blocking** | Decision recorded (ImgBB). Needs `IMGBB_API_KEY`. |
| 8 | UI component library unchosen | `ST-2`, `Q-15` | **Deferred** | Selection postponed to UI/UX planning. |
| 9 | Map provider | `P-8`, `Q-09` | **Resolved** | OpenStreetMap (Leaflet), no key required. |
| 10 | Admin/doctor/patient test accounts for the README | `SUB-1`, `M-2`, `Q-13` | **Planned** | Demo credentials seeded during deployment. |
| 11 | Commit counts far below target | `M-1a`, `M-1b` | **Open** | Sequential meaningful commits per `05-module-dependencies.md` §4; tracked in `git-commit-tracker.md`. |
| 12 | Trust metrics source (`P-5`) | `Q-14` | **Open** | Compute from live data where possible; otherwise label as illustrative (`BR-41`). |
| 13 | PDF invoice scope (`O-2`) | `Q-11` | **Open** | Optional now as a consultation receipt; revisit with `PAY`. |

---

*Documentation only. No application code was written or modified in producing this document.*
