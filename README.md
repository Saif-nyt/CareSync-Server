# CareSync API — Next-Gen Telehealth & Specialist Care Booking Platform

Backend API for **CareSync**, a role-based healthcare booking platform that connects patients with
credential-verified doctors and clinics. It is a modular **Express 5 + TypeScript (ESM)** service
backed by **MongoDB** and **Better Auth**, with server-side authorization for patients, operators
(doctors and clinics) and administrators.

---

## Live deployment

| Surface | URL |
| --- | --- |
| Frontend (Vercel production) | https://care-sync-h.vercel.app (`https://care-sync-theta.vercel.app` redirects to the same deployment) |
| Backend API (Vercel production) | https://care-sync-server-gcg4.vercel.app |
| API health check | https://care-sync-server-gcg4.vercel.app/api/health |
| API (local development) | http://localhost:5001 |
| Frontend (local development) | http://localhost:3000 |

The public API is deployed in Stripe **test mode** (`liveMode: false`). The production
`FRONTEND_URL` allow-list contains both frontend origins above so credentialed auth requests work
from either domain. In local development the frontend connects to
`NEXT_PUBLIC_AUTH_URL=http://localhost:5001`.

---

## Demo access

The deployed environment includes the following dedicated **synthetic demo accounts** so evaluators
can explore every role. Passwords follow the policy (minimum 6 characters, with at least one
uppercase and one lowercase letter) and are stored only as Better Auth password hashes. They are
demo credentials only — never reuse them for real accounts or commit real secrets.

| Role | Email | Password | What to explore |
| --- | --- | --- | --- |
| **Admin** | `admin@caresync.com` | `Admin@1234` | Verification queues, badge visibility toggle, users, departments, appointments, analytics, transactions, support inbox and audit log |
| **Doctor / Operator** | `doctor@caresync.com` | `Doctor@1234` | Genuine non-demo verified practitioner (Dr River Rahman, Cardiology, ৳1,200 fee) with published future availability; queue, explicit attendance check-in, patient medical history, clinical notes, prescriptions and analytics |
| **Patient** | `rina.92085@example.com` | `Password123` | Patient account (Rina Akter) with a completed paid appointment, receipt/invoice, consultation record and review; medical profile, symptom log and AI Health Assistant |

Locally, create your own patient or doctor account from the Register page, and use the admin
account provisioned on startup from `ADMIN_EMAIL` / `ADMIN_PASSWORD` in the untracked `.env`.
On a fresh database the doctor and patient demo accounts can be recreated through the normal
registration endpoints (`/api/auth/sign-up/email` with `providerType` `DOCTOR` / `PATIENT`),
followed by profile submission and admin verification.

> Rotate or replace these demo credentials before real clinical use. No production secrets or
> environment values are committed to this repository.
>
> Note: `ENABLE_DEMO_DOCTORS=true` is set in production so the curated demo catalogue is visible.
> Curated demo profiles (`fixtureSource: doctors-json-seed`) are labelled **DEMO PROFILE** and are
> blocked from clinical notes, prescriptions and live-mode payments. The genuine non-demo
> practitioner profile (`isTestFixture: false`) is not subject to those restrictions.

---

## Tech stack

| Concern | Choice |
| --- | --- |
| Runtime | Node.js 20+ |
| Language | TypeScript (ESM, `NodeNext` resolution) |
| HTTP framework | Express 5 |
| Database | MongoDB (`mongodb` driver) |
| Authentication | Better Auth 1.x (session cookies + JWT/JWKS plugin) |
| Validation | Zod 4 |
| Security | Helmet, CORS allow-list, rate limiting, server-side role guards |
| Logging | Morgan + small internal logger |
| Dev / build | `tsx watch` / `tsc` |

---

## Key features

- **Authentication & roles** — Better Auth email/password sessions (httpOnly, credentialed cookies),
  Google OAuth when configured, and a JWT plugin exposing `GET /api/auth/jwks` and
  `GET /api/auth/token`. `role` (`USER`, `OPERATOR`, `ADMIN`), `providerType`
  (`PATIENT`, `DOCTOR`, `CLINIC`) and `verificationStatus` are **derived by the server** on signup
  and can never be set by a client. Passwords are validated server-side (6+ characters with upper
  and lower case) through a Better Auth hook.
- **Departments** — six seeded medical departments with search conditions; admins create, edit and
  delete departments (deletions are blocked while practitioners are attached) with audit entries.
- **Practitioner profiles** — doctors complete a professional profile (qualifications, registration
  number, experience, fee, location, consultation modes, languages), add credential links, and are
  re-queued for verification when their registration number changes.
- **Clinic profiles** — clinic operator accounts manage their clinic's name, description, address,
  contact details, hours and facilities. Profiles start `PENDING`, can be rejected with reviewer
  notes, resubmitted, and approved; only verified active clinics appear in the public directory.
- **Admin verification** — review queues for pending doctors and clinics, approve/reject with
  reviewer notes; decisions update the linked user account and are written to the audit trail.
- **User administration** — search/filter users, change roles (self-change blocked), suspend and
  reactivate accounts. Suspension immediately revokes doctor/clinic listing visibility.
- **Compound discovery search (CH-4)** — doctors searchable by free text, department, specialty,
  location, fee range and mode, with allow-listed sorting and server-side pagination. Only verified,
  active practitioners are returned.
- **Availability slots (CH-2)** — doctors create, update and remove slots; overlapping and duplicate
  start times are rejected with `409`.
- **Booking & appointments** — patients book available slots; concurrent double-booking is prevented;
  a role-aware transition matrix drives `PENDING → CONFIRMED → IN_PROGRESS → COMPLETED` plus
  cancellation and no-show rules. The treating practitioner can explicitly check a patient in via
  `POST /api/appointments/:id/attendance` (idempotent, preserves `CONFIRMED` status and the
  existing `IN_PROGRESS`/`COMPLETED` workflow, and is audit-logged). Admin cancellations and status
  overrides are audited.
- **Clinical records & prescriptions** — doctors write consultation notes and prescriptions only for
  their own in-progress/completed consultations; patients read their own notes, prescriptions,
  medical profile and symptom logs. A verified doctor with a `CONFIRMED`, `IN_PROGRESS` or
  `COMPLETED` appointment for the patient can read a privacy-limited history through
  `GET /api/records/doctor/patient/:patientId/history` (identifiers and emergency contact removed,
  client-supplied ids ignored, access audit-logged). Unrelated doctors, patients, admins and clinic
  accounts are refused. Clinics have no clinical-record access.
- **Reviews & moderation** — patients review completed appointments; doctors can reply once;
  administrators list all reviews, hide/restore them, and hidden reviews are excluded from public
  lists, doctor rating recomputation and analytics averages.
- **Stripe payments** — patients pay consultation fees through Stripe-hosted Checkout. The API
  derives the payable amount from the server-side appointment fee and charges it in its own
  currency (BDT) at 1:1 — ৳1,200 becomes `unit_amount: 120000`, `currency: 'bdt'` — with Stripe
  Adaptive Pricing disabled so the hosted page always shows the BDT consultation fee. It creates
  (or safely reuses) one open Checkout Session per appointment, verifies webhook signatures
  against the raw request body, and updates payment/appointment state only from verified Stripe
  events. Transactions store Stripe session/PaymentIntent ids, booking references, amounts,
  currencies, statuses and timestamps, and webhook processing is idempotent via a Stripe event-id
  ledger. The webhook handler re-derives the expected BDT minor-unit amount from the appointment
  fee and rejects (auto-refunds) any session whose amount or currency does not match; pending
  payments created under the old FX-conversion rules are expired and replaced on the next
  checkout attempt. `GET /api/payments/me`,
  `GET /api/payments/appointment/:appointmentId`, `GET /api/payments/:id` and the admin
  `GET /api/payments/admin` audit expose payment status and history.
- **Payments & appointment consistency** — cancelling an appointment cancels its open payment and
  expires the Stripe session; a payment that still completes afterwards is refunded automatically
  via Stripe and recorded as `REFUNDED`, never marking a cancelled appointment paid.
- **Analytics (CH-1)** — MongoDB aggregation pipelines power operator and platform analytics
  (appointments, completion counts, ratings, top specialties, monthly volume). Revenue is the real
  sum of `PAID` appointments confirmed by Stripe webhooks (`paymentAnalyticsAvailable: true`);
  pending, failed, cancelled, expired and refunded transactions are excluded.
- **Profile & support** — account profile updates, avatar uploads via ImgBB when configured, saved
  specialists, contact/support tickets with admin resolution, and an append-only audit log.
- **AI Health Assistant** — authenticated patients chat with CareSync's AI Health Assistant from
  `/assistant`. The Express API calls Google Gemini through the official `@google/genai` SDK
  (Interactions API, default model `gemini-helium`) with CareSync's system instructions, bounded
  stateless conversation history, per-user rate limits, timeouts and bounded retries. Conversations
  are private to their owner, stored in MongoDB with a 30-day TTL and can be deleted by the owner.
  Potential emergencies receive deterministic, immediate emergency guidance on the server without
  calling Gemini. For standard, non-emergency replies that name a CareSync department, the API
  grounds up to four verified, publicly bookable specialists from the real catalogue
  (`searchDoctors` + `listPublicSlots`) and attaches their real fee, rating and next available
  slots to the message (`recommendations`). Emergency replies never include recommendations.
  The Gemini key stays server-side; see [AI Health Assistant](#ai-health-assistant).
- **Public trust metrics & testimonials** — `GET /api/public/trust` computes genuine platform
  metrics (completed consultations, verified specialists, departments, average rating) and
  approved patient testimonials via MongoDB aggregation. Fixtures/demo profiles, cancelled
  appointments and hidden reviews are excluded; patient names are reduced to a privacy-safe
  form (for example `Rina A.`).
- **Verification badge visibility** — administrators can hide or show the public "Verified"
  badge independently of verification status (`PATCH /api/admin/doctors/:id/badge`, audited).
  Badge visibility can never verify an unverified practitioner; public doctor payloads expose
  `verifiedBadgeVisible`.
- **Clinic-affiliated availability** — a doctor can be affiliated with a verified, active clinic
  by an administrator (`PATCH /api/admin/doctors/:id/clinic`). `GET /api/slots/me/affiliations`
  lists usable clinics and `POST/PATCH /api/slots` accepts `clinicId` only for those clinics;
  independent practice (`clinicId: null`) remains the default.
- **Consultation-note attachments** — doctors can attach up to two PDF/PNG/JPEG/WebP files
  (≤1.5 MB each, magic-byte validated) to a consultation note. Files are stored privately in
  MongoDB (`recordAttachments`) and served only through the authenticated
  `GET /api/records/attachments/:id` endpoint to the owning patient, authoring doctor or an admin.
- **Downloadable PDF invoices** — `GET /api/payments/:id/invoice` generates a PDF invoice with
  `pdf-lib` from the verified payment record (patient, doctor, doctor registration number,
  appointment date/time, booking reference, Stripe transaction id, fee, currency, status, payment
  date). Access is restricted to the owning patient, treating doctor and administrators.
- **Profile image URL validation** — optional `image` URL at registration is validated server-side
  (absolute `http(s)` only, ≤500 chars, no embedded credentials) on user create and update.
- **Security hardening** — the global `/api` quota is mounted before Better Auth, and sign-in,
  sign-up, password-reset and change-password endpoints share a MongoDB-backed per-IP credential
  limiter. A CSRF guard rejects cross-site cookie-authenticated mutations, non-JSON form bodies
  are no longer parsed, Bearer JWTs are valid only while their backing Better Auth session exists
  (sign-out revokes them immediately), `trust proxy` is one hop in production only, MongoDB pool
  size and idle time are bounded, public support submissions are rate-limited, and review replies
  require a verified practitioner.

---

## API surface

All application responses use the envelope `{ success, message, data }`. Better Auth endpoints under
`/api/auth/*` use Better Auth's own payload shapes.

| Area | Base path | Highlights |
| --- | --- | --- |
| Health | `/api/health` | Liveness plus database connectivity |
| Auth | `/api/auth/*` | Better Auth: `sign-up/email`, `sign-in/email`, `sign-out`, `get-session`, `change-password`, `reset-password`, `jwks`, `token`; optional `/callback/google` |
| Account | `/api/account` | `GET /auth-options`, `GET /me`, `POST /operator-request` |
| Departments | `/api/departments` | `GET` public; `POST`, `PATCH /:id`, `DELETE /:id` admin (audited) |
| Doctors | `/api/doctors` | `GET /search`, `GET /:key`, `GET/PUT /me/profile`, `POST /me/credentials` |
| Clinics | `/api/clinics` | `GET /` verified directory, `GET /:id` with affiliated doctors, `GET/PUT /me/profile` |
| Slots | `/api/slots` | `GET /`, `GET /doctor/:doctorId`, `GET /me/affiliations` (clinics usable by the signed-in doctor), `POST /`, `PATCH /:id`, `DELETE /:id` |
| Appointments | `/api/appointments` | `POST /`, `GET /`, `GET /:id`, `POST /:id/cancel`, `PATCH /:id/status` |
| Payments | `/api/payments` | `GET /config`, `POST /checkout` (patient starts/resumes Stripe Checkout), `GET /me` (patient history), `GET /appointment/:appointmentId`, `GET /:id`, `GET /:id/invoice` (PDF invoice), `GET /admin` (admin transaction audit) |
| Stripe webhook | `/api/webhooks/stripe` | `POST` only — raw-body signature verification (`Stripe-Signature`), idempotent processing of `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`, `payment_intent.payment_failed`, `charge.refunded` |
| Records | `/api/records` | `GET/PUT /me/profile`, `GET/POST /me/symptoms`, `GET /me`, `GET /appointment/:id`, `POST /consultation-note` (optional validated attachments), `GET /attachments/:id` (authenticated download), `POST /prescriptions` |
| Reviews | `/api/reviews` | `GET /doctor/:doctorId`, `GET /me`, `POST /`, `POST /:id/reply` |
| Profile | `/api/profile` | `GET /me`, `PATCH /`, `POST /avatar`, `GET/POST/DELETE /saved` |
| Analytics | `/api/analytics` | `GET /operator`, `GET /platform` |
| Public | `/api/public` | `GET /trust` — genuine platform metrics and approved patient testimonials |
| Contact | `/api/contact` | `POST /` public submission; `GET /`, `PATCH /:id` admin inbox |
| AI Assistant | `/api/assistant` | `POST /chat` (message + optional `conversationId`), `GET /conversations`, `GET /conversations/:id`, `DELETE /conversations/:id` — authenticated, owner-scoped |
| Admin | `/api/admin` | `GET/POST` doctors verification, `PATCH /doctors/:id/badge` (badge visibility), `PATCH /doctors/:id/clinic` (clinic affiliation), `GET/POST` clinics verification, users roles/suspend/reactivate, `GET /audit-logs`, `GET/PATCH` reviews moderation |

### AI Health Assistant

- **Provider and API** — Google Gemini through the official `@google/genai` SDK (`^3.12.0`) using
  the **Interactions API** (`ai.interactions.create`, GA and recommended for new projects). The
  model comes from `GEMINI_MODEL` (code default `gemini-helium`). Both `gemini-helium` and
  `gemini-3.5-flash-lite` are current official models supported on the Interactions API.
  **Production quota note:** on the Gemini **Free Tier**, `gemini-helium` is limited to
  **20 requests/day** per project (Google returned `429` with that limit during live verification),
  so the deployed environment sets `GEMINI_MODEL=gemini-3.5-flash-lite`; enable billing or increase
  quota before switching back to `gemini-helium`. See
  <https://ai.google.dev/gemini-api/docs/choosing-a-model> and
  <https://ai.google.dev/gemini-api/docs/rate-limits>.
- **Stateless, privacy-conscious conversations** — requests set `store: false`, so Gemini does not
  retain chats for server-side state. CareSync stores each conversation and its messages in MongoDB
  keyed by user, sends only the last 12 turns / 12,000 characters of context, and preserves the
  provider's model steps (including thought signatures) so stateless multi-turn reasoning stays
  correct. `assistantConversations` and `assistantMessages` documents expire through a 30-day TTL
  index (`AI_CONVERSATION_RETENTION_DAYS`).
- **Emergency safety net** — before any Gemini call, a deterministic keyword/pattern screener
  detects potentially urgent symptoms (chest pain, severe breathing difficulty, stroke signs,
  severe bleeding, loss of consciousness, seizure, suicidal intent/self-harm) across English,
  common English misspellings, Bangla (Bengali script) and common Banglish transliterations, and
  returns immediate emergency guidance with the target-region numbers for Bangladesh: **999**
  (National Emergency Service, including ambulance) and **16263** (Shastho Batayon national health
  line). It ignores explicit negations and historical mentions, and still answers when
  `GEMINI_API_KEY` is missing or Gemini is unavailable. This is conservative keyword screening —
  **not clinical triage**, and it cannot reliably diagnose or exclude an emergency.
- **Patient-only access** — `/api/assistant/*` requires authentication and `role === "USER"`;
  operator and admin accounts receive `403`. Conversations are scoped by `userId` on every read,
  continuation and delete; a non-owner receives `404` (no conversation enumeration).
- **Safety and abuse controls** — the system instruction forbids diagnosis, prescribing, changing
  prescribed medication and guaranteeing outcomes; safety settings are left at Gemini's defaults;
  request bodies are strict (`message` + optional `conversationId` only), so browsers cannot inject
  system instructions, models or generation config. The chat limit (`AI_RATE_LIMIT_MAX` per
  `AI_RATE_LIMIT_WINDOW_MS` per authenticated user) uses an atomic MongoDB-backed fixed-window
  counter (`rateLimitBuckets`, TTL-indexed) so separate serverless/Vercel instances share one quota
  and concurrent requests cannot bypass it; `429` responses include `Retry-After`. Credential
  endpoints use a MongoDB-backed per-IP limiter ahead of Better Auth; the global `/api` quota
  remains an in-memory per-instance limiter.
  `GEMINI_TIMEOUT_MS` bounds each attempt and `GEMINI_MAX_RETRIES` bounds retries for transient
  failures only (429/5xx/network/timeout) with exponential backoff and jitter. Logs contain error
  classifications and status codes only — never API keys, prompts or medical content.
- **Privacy guarantees and limits** — conversations and messages are stored in MongoDB with
  `userId` ownership fields and a 30-day `expiresAt` TTL index; deleting a conversation removes
  its messages first and then the conversation document. MongoDB TTL deletion is asynchronous
  (the TTL monitor typically runs about once a minute), so expired documents may persist briefly
  after `expiresAt` until the monitor runs, and message documents therefore have their own TTL plus
  owner-scoped queries. `store: false` opts out of Gemini's provider-side interaction storage, but
  prompts are still processed by Google under the Gemini API terms. This implementation is not a
  regulatory compliance certification (e.g. HIPAA/GDPR); database access controls, network
  isolation and encryption at rest depend on the deployment environment and require separate
  assessment.
- **Errors** — `400` invalid input, `401` unauthenticated, `403` non-patient account, `404`
  conversation not found or not owned, `422` `SAFETY_BLOCKED`, `429` rate limit (CareSync or
  Gemini), `502` `AI_INVALID_RESPONSE`, `503` `AI_NOT_CONFIGURED` / `AI_UNAVAILABLE`, `504`
  `AI_TIMEOUT`. Provider failures never return an empty `200`; provider errors are normalised to
  static client messages without provider internals, API keys or prompts.
- **Chat request / response** — `POST /api/assistant/chat`
  ```json
  { "conversationId": "optional-existing-id", "message": "What does a blood pressure reading mean?" }
  ```
  responds with the standard envelope where `data` is
  `{ conversation, messages: [userMessage, assistantMessage], emergency }`. Assistant messages
  include `kind: "standard" | "emergency"`. Provider steps and user ids are never returned.

### Authorization model

- `USER` — patients: own appointments, records, profile, reviews, saved specialists and AI Health
  Assistant conversations.
- `OPERATOR` — doctors and clinics. Doctors manage slots, queue and clinical records for their own
  appointments. Clinics manage only their clinic profile; clinical records remain restricted.
  The AI Health Assistant is patient-only (`403`).
- `ADMIN` — verification queues, user management, departments, appointments oversight, review
  moderation, support inbox, audit log and platform analytics. Admins cannot change or suspend
  their own account from these endpoints. The AI Health Assistant is patient-only (`403`).
- **Better Auth JWT** — the JWT plugin issues standards-compliant JWTs verifiable through
  `GET /api/auth/jwks`; the browser app primarily uses the signed httpOnly session cookie with
  `credentials: "include"`.

---

## Local setup

### Prerequisites

- Node.js 20 or newer
- npm
- MongoDB running locally (`mongodb://127.0.0.1:27017/caresync`) or a MongoDB Atlas connection string

### 1. Install dependencies

```bash
npm install
```

### 2. Configure environment

```bash
cp .env.example .env
```

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `NODE_ENV` | No | `development` | `development` \| `test` \| `production` |
| `PORT` | No | `5001` | API port (5000 is taken by AirPlay on macOS) |
| `FRONTEND_URL` | No | `http://localhost:3000` | Comma-separated CORS/trusted origins |
| `MONGODB_URI` | **Yes** | — | MongoDB connection string including database name |
| `BETTER_AUTH_URL` | **Yes** | `http://localhost:5001` | Public URL of this API (used in OAuth callbacks and auth config) |
| `BETTER_AUTH_SECRET` | **Yes** | — | Signing secret, at least 32 characters (`openssl rand -base64 32`) |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | No | — | Enables Google sign-in only when both are set |
| `IMGBB_API_KEY` | No | — | Enables avatar uploads; blank returns an actionable `422` |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | No | — | Provisions the demo administrator on startup when both are set |
| `RATE_LIMIT_WINDOW_MS`, `RATE_LIMIT_MAX`, `AUTH_RATE_LIMIT_MAX` | No | `60000`, `120`, `20` | Global and auth rate-limit tuning |
| `STRIPE_SECRET_KEY` | For payments | — | Stripe secret key (`sk_test_…` in sandbox). Never exposed to the frontend |
| `STRIPE_WEBHOOK_SECRET` | For webhooks | — | Signing secret (`whsec_…`) for `POST /api/webhooks/stripe`; from the Stripe Dashboard endpoint or `stripe listen` |
| `PAYMENT_FEE_CURRENCY` | No | `BDT` | Currency consultation fees are stored and charged in. Checkout Sessions are created in this same currency at 1:1 in minor units (BDT 1,200 → `unit_amount: 120000`, `currency: 'bdt'`) with Adaptive Pricing disabled. No FX conversion is performed; the legacy `PAYMENT_CURRENCY` / `PAYMENT_FX_RATE` variables are ignored and must not be set |
| `GEMINI_API_KEY` | For AI chat | — | Gemini API key from <https://aistudio.google.com/apikey>; server-side only. Blank returns `503 AI_NOT_CONFIGURED` for normal chat (emergency guidance still works) |
| `GOOGLE_API_KEY` | No | — | Fallback env name for the Gemini key (`GEMINI_API_KEY` takes precedence) |
| `GEMINI_MODEL` | No | `gemini-helium` | Gemini model ID used with the Interactions API. Production sets `gemini-3.5-flash-lite` because `gemini-helium` is capped at 20 requests/day on the Free Tier |
| `GEMINI_THINKING_LEVEL` | No | `low` | `minimal` \| `low` \| `medium` \| `high` \| `xhigh` |
| `GEMINI_TIMEOUT_MS`, `GEMINI_MAX_RETRIES` | No | `20000`, `1` | Per-attempt timeout and bounded retries for transient Gemini failures |
| `AI_RATE_LIMIT_WINDOW_MS`, `AI_RATE_LIMIT_MAX` | No | `60000`, `20` | Per-authenticated-user chat rate limit |
| `AI_CONVERSATION_RETENTION_DAYS` | No | `30` | Days before MongoDB TTL removes a conversation and its messages |

Never commit `.env`; only `.env.example` belongs in git. Never put `GEMINI_API_KEY` in a
`NEXT_PUBLIC_*` variable or in the frontend project: all Gemini calls go through this API.

### 3. Run the API

```bash
npm run dev          # tsx watch on http://localhost:5001
# or
npm run build && npm start
npm run typecheck    # TypeScript check without emitting
```

Startup connects to MongoDB, ensures indexes, seeds departments and (when configured) the
administrator account. On first run against an empty database, the six departments are seeded
automatically.

### 4. Development sample doctor catalogue

`scripts/data/sample-doctors.json` contains 50 synthetic doctor profiles for local development
and UI testing. The importer resolves the real department records, creates Better Auth
`OPERATOR`/`DOCTOR` accounts, and marks every profile with `isTestFixture: true` plus
`fixtureSource: "doctors-json-seed"`. It is idempotent and never overwrites real profiles or
existing appointment/review/record/payment data.

```bash
npm run seed:doctors                 # dry-run against the local DB
npm run seed:doctors -- --apply      # import/idempotent repair in local development
```

Curated fixtures are hidden by default. To view them in the local specialist catalogue, set
`INCLUDE_TEST_FIXTURES=true` in your untracked `.env` and restart the API (it is also enabled in
this workspace). The flag only admits `fixtureSource: "doctors-json-seed"` fixtures and is always
forced off when `NODE_ENV=production` or when running on Vercel. E2E automation fixtures remain
hidden in every environment.

### 5. Verification scripts

With MongoDB and the API running:

```bash
bash scripts/verify-api.sh          # end-to-end API checks (106 assertions)
bash scripts/verify-booking.sh      # booking pipeline + collision checks (12 assertions)
npm run verify:payments             # Stripe payment lifecycle checks (204 assertions)
npm run verify:security             # auth rate limits, CSRF, JWT revocation & URL scheme checks (21 assertions)
npm run verify:doctors              # isolated catalogue integrity checks (71 assertions)
npm run verify:doctor-fixtures      # isolated fixture import, availability & booking checks
npm run verify:availability-browser # local browser test: doctor pages + UI booking (Chrome + dev servers)
npm run test:assistant              # AI assistant unit + end-to-end tests (mock Gemini, no API key needed)
npm run test:assistant:audit        # audit follow-ups: emergency matrix, 16-message history, shared limiter
npm run verify:assistant-browser    # AI assistant real-browser test (Chrome + built frontend + mock Gemini)
npm run verify:assistant-live       # real Gemini API request using the configured backend key (SKIPPED if absent)
```

`npm run test:assistant` runs `test:assistant:unit` (provider errors/retries/timeouts, emergency
screener, prompt/schema injection checks, history builder, service ownership),
`test:assistant:e2e` (real Express API + dedicated throwaway MongoDB database + real
`@google/genai` SDK pointed at a local mock Gemini endpoint: auth, validation, multi-turn history,
isolation, safety blocks, retries, timeouts, rate limiting, missing key, no secret leakage), and
`test:assistant:audit` (16-user-message stateless continuity, patient-only RBAC, TTL indexes,
deletion cleanup, cross-instance concurrent rate-limit atomicity and expiry, expanded emergency
detection matrix). These tests require a reachable local MongoDB from `MONGODB_URI` and never call
the real Gemini API.
`npm run verify:assistant-browser` additionally requires built frontend assets
(`cd ../frontend/caresync && npm run build`), free ports 5001/3000 and a local Chrome/Chromium
(override with `CHROME_PATH`); it starts its own API, frontend and mock Gemini, then cleans up.
`npm run verify:assistant-live` performs real two-turn Gemini requests through the API using the
configured backend key (Turn 1 asks for a specific phrase, Turn 2 follows up on “that specialist”),
verifies persistence and auth/ownership, deletes the test conversation, and prints `SKIPPED`
(exit 0) if no key is configured — it never prints the key. To run it against the deployed backend:
`CARESYNC_TEST_EMAIL=<patient-email> CARESYNC_TEST_PASSWORD=<password> npm run verify:assistant-live -- --base-url https://care-sync-server-gcg4.vercel.app`.

The sample-doctor importer also generates 21 future, non-overlapping 30-minute slots per
fixture doctor across the next seven working days (Asia/Dhaka), using the same slot schema and
booking pipeline as real doctors. Re-running it is idempotent and never overwrites booked slots.
Public availability endpoints only return upcoming `AVAILABLE` slots for publicly eligible
doctors, so fixture slots stay hidden unless the appropriate explicit flag is enabled.

Local development uses `INCLUDE_TEST_FIXTURES=true` (never effective on Vercel/production).
For the deployed demo environment, use the separate explicit `ENABLE_DEMO_DOCTORS=true`
setting. It only admits curated `doctors-json-seed` profiles, which are returned with
`isDemoProfile: true` and labelled **DEMO PROFILE** in the UI; E2E fixtures never qualify.
Demo booking/checkout is blocked server-side whenever live Stripe credentials are configured,
and clinical notes/prescriptions are rejected for demo practitioners. Non-local seeding also
requires an explicit `SEED_DOCTOR_PASSWORD` (use a throwaway password; do not reuse one).

The shell scripts exercise real Better Auth cookie-jar sessions and create temporary test accounts,
slots, appointments and clinics. They read `ADMIN_PASSWORD` from `.env`.

`npm run verify:features` runs the compliance-remediation suite (89 checks) against an isolated
test database: public trust metrics/testimonials, admin badge visibility toggle + audit, profile
image URL validation, clinic-affiliated slots, consultation-note attachments and PDF invoices.

`npm run verify:security` runs 21 end-to-end checks against an isolated test database: credential
rate limiting before Better Auth, immediate JWT rejection after sign-out, CSRF rejection of
disallowed origins and form bodies, JSON-only parsing, and image URL scheme validation.

`npm run verify:payments` is self-contained: it starts a test API instance with a local mock
Stripe API and signs webhook payloads with the Stripe SDK, so it never contacts Stripe or makes
charges. It covers successful payment, failed payment, cancellation, session expiry, invalid
webhook signatures, duplicate deliveries, duplicate/concurrent checkout attempts, role and
ownership checks, manipulated amounts, BDT minor-unit pricing for several fees and doctors,
Adaptive Pricing being disabled, webhook amount/currency mismatch, legacy mispriced pending
payments (expired and replaced on checkout; auto-refunded if a legacy session completes),
appointment cancellation consistency, automatic refunds, refund webhooks, analytics, transaction
audit and JWT access.

### 6. Stripe sandbox setup

1. Add `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` to `.env` (values only in your local env,
   never committed). Keep `PAYMENT_FEE_CURRENCY=BDT`: appointment fees are stored in BDT and the
   Checkout Session is created in BDT directly (`unit_amount = fee × 100`, for example ৳1,200 →
   `120000`, `currency: 'bdt'`). Stripe supports BDT as a presentment currency for this account
   (`GET /v1/country_specs/US` lists `bdt`); charges settle in the account's default currency.
   `adaptive_pricing` is explicitly disabled on every session so Stripe never converts the
   charge to another currency, and there is no exchange-rate step. Do not set
   `PAYMENT_CURRENCY` or `PAYMENT_FX_RATE` — they are legacy variables from the old conversion
   model and are ignored.
2. Forward webhooks locally:
   ```bash
   npm run stripe:listen
   ```
   This helper reads the Test/Sandbox `STRIPE_SECRET_KEY` from `.env` (ignoring any other
   account selected in the global Stripe CLI), forwards the six payment lifecycle events to
   `http://localhost:5001/api/webhooks/stripe`, and syncs the active listener signing secret
   into the untracked local `.env` without printing it. Restart the API once if the secret
   changed. Keep the listener running while testing local Checkout. Never copy the production
   Dashboard endpoint signing secret into the local `.env`.
3. In the Stripe Dashboard (or via the Stripe API) register the production webhook endpoint
   `https://<api-origin>/api/webhooks/stripe` and subscribe to:
   `checkout.session.completed`, `checkout.session.async_payment_succeeded`,
   `checkout.session.async_payment_failed`, `checkout.session.expired`,
   `payment_intent.payment_failed`, `charge.refunded`. Put that endpoint's signing secret in
   the deployed `STRIPE_WEBHOOK_SECRET`.
4. Use Stripe test cards (`4242 4242 4242 4242` succeeds; `4000 0000 0000 9995` is declined) or
   `stripe trigger`. Payments are recorded as paid only after the signed webhook is processed.

### 7. Run the frontend

The Next.js client lives in the sibling `frontend/caresync` repository. It expects
`NEXT_PUBLIC_AUTH_URL=http://localhost:5001` and runs at `http://localhost:3000`. Use
`http://localhost:3000` (not `127.0.0.1`) in the browser so Better Auth origins and cookies match.

---

## Project structure

```text
Assignment 10/
├── index.ts                      # Single entry point: Express pipeline, routes, server lifecycle
├── src/
│   ├── config/                   # env validation, MongoDB client, Better Auth instance
│   ├── db/                       # collection names, typed accessors, indexes
│   ├── middlewares/              # auth guards, validation, rate limiting, error handling
│   ├── modules/
│   │   ├── admin/                # verification queues, users, clinics, audit, review moderation
│   │   ├── analytics/            # operator and platform aggregation pipelines
│   │   ├── appointments/         # booking, listing, cancellation and status transitions
│   │   ├── assistant/            # AI Health Assistant: Gemini client, history, emergency screener, routes
│   │   ├── clinics/              # clinic profiles, public directory, admin verification support
│   │   ├── contact/              # support ticket submission and admin inbox
│   │   ├── departments/          # department CRUD with reference-data seeding
│   │   ├── doctors/              # practitioner profiles, search, credentials
│   │   ├── profile/              # account profile, avatar upload, saved specialists
│   │   ├── records/              # patient medical profile, symptoms, notes, prescriptions
│   │   ├── reviews/              # patient reviews, doctor replies, moderation
│   │   └── slots/                # availability management and collision guards
│   ├── routes/                   # health and account routes outside feature modules
│   ├── services/                 # audit trail, account provisioning, startup seeding
│   ├── types/                    # roles, provider types, verification states
│   └── utils/                    # ApiError, response envelopes, pagination, logger
├── scripts/                      # verification scripts (API, booking, payments, assistant, browser)
├── tests/assistant/              # AI assistant unit + end-to-end tests (node:test + tsx)
├── docs/                         # requirements, compliance matrix, git commit tracker
├── .env.example
└── package.json
```

---

## Audit log

Administrative actions are append-only (`auditLogs` collection, no update/delete API): doctor and
clinic verification decisions, user role changes, suspensions and reactivations, department
create/update/delete, review hide/restore, and appointment cancellation/status overrides.
