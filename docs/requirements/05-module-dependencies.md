# 05 — Module Dependencies & Implementation Order

**Project:** CareSync — Next-Gen Telehealth & Specialist Care Booking Platform
**Status:** Draft — awaiting approval
**Companions:** `03-functional-requirements.md` (FR IDs), `04-assignment-compliance-matrix.md` (challenges & coverage), `02-user-roles-permissions.md` (authorization)

This document does not restate requirements. It answers one question: **in what order can these modules
be built, and what blocks what.**

---

## 0. Conventions

**Module codes** are defined in `03-functional-requirements.md` §1.

| Notation | Meaning |
| --- | --- |
| `A → B` | `B` depends on `A`; `A` must exist first. |
| **Hard dependency** | `B` cannot be built or tested at all without `A`. |
| **Soft dependency** | `B` can be built with `A` stubbed, but cannot be verified end-to-end. |
| **Gate** | `A` decides *whether* `B` is allowed at runtime (not a build-order dependency). |

---

## 1. Module dependency graph

```mermaid
graph TD
    subgraph Foundation[Phase 0 — Foundation · EXISTS]
        ENV[config/env]
        DB[config/database]
        AUTH[AUTH · Better Auth]
        CORE[core error handling · response envelope · logger]
    end

    subgraph Reference[Phase 1 — Reference data]
        DEPT[DEPT · departments & specialties]
    end

    subgraph Providers[Phase 2–3 — Providers]
        DOCTOR[DOCTOR · profiles & credentials]
        CLINIC[CLINIC · profiles & affiliations]
        VERIFY[Admin verification · gate]
    end

    subgraph Catalog[Phase 4 — Catalog]
        DISCOVERY[DISCOVERY · search CH-4]
    end

    subgraph Booking[Phase 5–6 — Booking core]
        SLOT[SLOT · availability CH-2]
        APPT[APPT · appointments CH-2 CH-3]
    end

    subgraph Clinical[Phase 7–8 — Clinical & feedback]
        RECORD[RECORD · notes & prescriptions]
        REVIEW[REVIEW · ratings]
    end

    subgraph Insight[Phase 9 — Insight]
        ANALYTICS[ANALYTICS · aggregation CH-1]
    end

    subgraph UI[Phase 10–12 — Experience]
        DASHPAT[DASH-PAT]
        DASHOP[DASH-OP]
        DASHADMIN[DASH-ADMIN]
        SITE[SITE · public pages]
        CONTACT[CONTACT · support]
    end

    subgraph Later[Deferred]
        PAY[PAY]
        AI[AI]
    end

    ENV --> DB --> AUTH --> CORE
    CORE --> DEPT
    DEPT --> DOCTOR
    DEPT --> CLINIC
    DOCTOR --> VERIFY
    CLINIC --> VERIFY
    VERIFY --> DISCOVERY
    DOCTOR --> DISCOVERY
    DISCOVERY --> SLOT
    VERIFY --> SLOT
    SLOT --> APPT
    APPT --> RECORD
    APPT --> REVIEW
    APPT --> ANALYTICS
    REVIEW --> ANALYTICS
    APPT --> DASHPAT
    SLOT --> DASHOP
    APPT --> DASHOP
    RECORD --> DASHOP
    ANALYTICS --> DASHOP
    DOCTOR --> DASHADMIN
    VERIFY --> DASHADMIN
    APPT --> DASHADMIN
    ANALYTICS --> DASHADMIN
    DEPT --> SITE
    DISCOVERY --> SITE
    APPT --> SITE
    AUTH --> SITE
    CONTACT --> SITE
    ANALYTICS --> PAY
    APPT --> PAY
    DEPT --> AI
    DISCOVERY --> AI
```

---

## 2. Dependency table

| Module | Hard dependencies | Soft dependencies | Depended on by | Why the edge exists |
| --- | --- | --- | --- | --- |
| `AUTH` | config/env, MongoDB | — | **Everything** | Every protected route resolves identity and role from the session. |
| `USER` | `AUTH` | `PATIENT`, `DOCTOR`, `CLINIC` | `SITE` (`P-9`) | Profile page is role-agnostic; role-specific fields live in the domain modules. |
| `DEPT` | `AUTH` (admin writes) | — | `DOCTOR`, `CLINIC`, `DISCOVERY`, `SITE`, `AI` | Doctors and clinics reference a specialty/department id; the homepage renders the six cards. |
| `DOCTOR` | `AUTH`, `DEPT`, `CLINIC` (affiliation) | `USER` | `DISCOVERY`, `SLOT`, `VERIFY`, `DASHADMIN` | A bookable doctor needs a profile, specialty and verification state. |
| `CLINIC` | `AUTH`, `DEPT` | — | `DOCTOR`, `SLOT` | Slot creation injects clinic affiliation from the session. |
| verification (inside `DASHADMIN`) | `DOCTOR`, `CLINIC` | — | `DISCOVERY`, `SLOT` | **Gate**: unverified providers are excluded from search and cannot receive bookings. |
| `DISCOVERY` | `DOCTOR`, `DEPT`, verification | `REVIEW` (ratings for sort) | `SITE`, `DASHPAT`, `AI` | Search filters on specialty/fee/location; "top-rated" needs ratings. |
| `SLOT` | `DOCTOR`, `CLINIC`, verification | — | `APPT`, `DASHOP` | Slots are the bookable inventory. |
| `APPT` | `SLOT`, `AUTH` | `PAY` | `RECORD`, `REVIEW`, `ANALYTICS`, all dashboards | An appointment is the link that authorises everything downstream. |
| `RECORD` | `APPT` | — | `DASHOP`, `DASHPAT` | Clinical notes/prescriptions are scoped to an appointment relationship. |
| `REVIEW` | `APPT` (must be `COMPLETED`) | — | `ANALYTICS`, `DISCOVERY` | Review eligibility is proven by a completed appointment. |
| `ANALYTICS` | `APPT`, `REVIEW` | `PAY` | `DASHOP`, `DASHADMIN` | Aggregates appointments + ratings; revenue stays `0` until `PAY`. |
| `DASH-PAT` | `APPT`, `RECORD`, `REVIEW` | `PAY` | — | Patient sees only their own rows. |
| `DASH-OP` | `SLOT`, `APPT`, `RECORD`, `ANALYTICS` | — | — | The operator workspace. |
| `DASH-ADMIN` | `DOCTOR`, `CLINIC`, `DEPT`, `APPT`, `ANALYTICS` | `PAY` | — | Verification + oversight. |
| `SITE` | `AUTH`, `DEPT`, `DISCOVERY` | `REVIEW`, `CONTACT` | — | Public pages render live data; navbar is auth-aware. |
| `CONTACT` | `AUTH` (admin read) | — | `SITE` | Contact page posts tickets; admin lists them. |
| `PAY` *(deferred)* | `APPT`, `ANALYTICS` | — | `DASH-PAT`, `DASH-ADMIN` | Populates the nullable payment reference on appointments. |
| `AI` *(deferred)* | `DEPT`, `DISCOVERY` | — | — | Triage recommends departments and specialists. |

---

## 2.1 External service dependencies

Services that live outside the repository. Each one is a **blocker** for the feature that uses it until
configured.

| Service | Used by | Credential | Status |
| --- | --- | --- | --- |
| **Google OAuth** | `AUTH` (`FR-AUTH-05`, `AU-4`) | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | ⚠️ **Not configured** — empty in every env file |
| **ImgBB** | `USER` (`FR-USER-02`, `P-9`) | `IMGBB_API_KEY` | ⚠️ **Not configured** |
| **OpenStreetMap / Leaflet** | `CONTACT` (`FR-CON-04`, `P-8`) | none (tile server) | No key required |
| **MongoDB Atlas** | everything | `MONGODB_URI` | Local MongoDB in dev; Atlas needed for deployment |
| **JWT JWKS** | `AUTH` (`CH-3`) | internal (`jwks` collection, plugin-managed) | No external dependency |

---

## 3. Feature relationships

Chains that cross module boundaries. Each is a vertical slice, not a single module.

| Chain | Path | Risk if built out of order |
| --- | --- | --- |
| **Provider onboarding** | register → operator profile → credentials → admin verification → appears in search | Doctors visible/bookable before verification (`BR-38`) |
| **Discovery** | department seed → doctor specialty → verified filter → fee/location filters → sort → paginate | Search returns unverified or unbookable doctors |
| **Booking** | slot create → overlap unique index → patient books → collision guard → `PENDING` → confirm | Double bookings (`CH-2`); slot deleted under a live appointment |
| **Consultation** | appointment `IN_PROGRESS` → note/prescription → patient views/downloads | Records readable without a relationship (`BR-13`) |
| **Feedback loop** | `COMPLETED` → review → doctor average → featured specialists + `CH-1` analytics | Ratings without a completed appointment (`BR-47`); featured list never updates |
| **Analytics** | appointments + reviews → `$match/$group/$project` → operator & admin dashboards | Revenue fabricated before payments exist (`BR-40`) |
| **Public site** | department cards + featured specialists + search → hero/all-doctors pages | Static placeholder content violates `M-5` |

---

## 4. Recommended implementation order

Ordered by dependency, not by size. Each phase is a candidate for **meaningful, non-artificial commits**
(the assignment requires **≥12 backend** and **≥20 frontend** — see `git-commit-tracker.md`).

| Phase | Backend deliverables | Frontend deliverables | Commit budget (BE/ FE) |
| --- | --- | --- | --- |
| **0 · Foundation** | env validation, Mongo connection, error handler, response envelope, Better Auth, `requireAuth`/`requireRole`, `/api/health`, `/api/account/*` | auth client, provider, register/login pages, AuthGuard, toast system | **BE 1** (done) / FE 2–3 |
| **0b · JWT credential (CH-3)** | `jwt()` plugin, `jwks` collection, `resolveAuthContext` (cookie **or** Bearer), JWT test suite — design in `06-jwt-authentication-approach.md` | fetch/attach Bearer token for API calls needing it | BE 1 / FE 1 |
| **1 · Reference data** | `DEPT` model + seed six specialties, admin CRUD | department cards component, `useDepartments` hook | BE 1 / FE 1 |
| **2 · Provider profiles** | `DOCTOR` + `CLINIC` models, profile create/update, credential upload | operator profile form, doctor detail page shell | BE 2 / FE 2 |
| **3 · Verification gate** | verification submit, admin approve/reject, badge toggle, suspend/reactivate, role change | admin verification queue + document viewer | BE 2 / FE 2 |
| **4 · Discovery & search** (`CH-4`) | `/api/doctors/search` compound filters + sort + `skip`/`limit`, compound indexes | All Doctors page, filters, pagination, featured specialists | BE 2 / FE 3 |
| **5 · Availability** (`CH-2` part 1) | `SLOT` model, unique/partial indexes, CRUD, overlap rejection | schedule manager (create/edit/delete slots) | BE 2 / FE 2 |
| **6 · Appointments** (`CH-2`, `CH-3`) | booking with collision guard, status transitions, cancellation, queue, attendance | booking flow, patient appointments, operator queue | BE 3 / FE 3 |
| **7 · Records** | consultation notes, prescriptions, download, access checks | note editor, prescription view, patient records page | BE 2 / FE 2 |
| **8 · Reviews** | review create/validate, aggregate rating | review form + display on doctor profile | BE 1 / FE 1 |
| **9 · Analytics** (`CH-1`) | `/api/analytics/operator` pipeline, platform overview | operator analytics cards, admin overview charts | BE 2 / FE 2 |
| **10 · Public site** | — | homepage sections, navbar, footer, About, Contact, profile page | FE 4 |
| **11 · Contact & support** | ticket model + submit + admin list | contact form, hotlines, map, ticket UI | BE 1 / FE 1 |
| **12 · Hardening & deploy** | rate limiting, indexes audit, prod env, deploy | responsive/a11y pass, empty states, deploy, README | BE 1 / FE 2 |
| **13 · Deferred** | `PAY`, `AI` | payment pages, assistant UI | — |

**Indicative totals:** backend ≈ **22** commits, frontend ≈ **28** commits — comfortably above the
`12`/`20` minimums if each phase is committed as coherent units rather than one bulk commit.

> Phase 12 must produce the README with live URL and three sets of test credentials (`M-2`, `Q-13`).

---

## 5. Critical integration dependencies

The seven places where a wrong early decision is expensive to undo.

| # | Dependency | Why it is critical | Decision needed by |
| --- | --- | --- | --- |
| 1 | **One authorization source of truth** | Every protected route reads role/ownership from a single resolved context, whether the caller presents a session cookie or a Bearer JWT. If any module adds its own role check — or trusts the `role` claim inside a JWT — `CH-3` and doc 02 `BR-34` are violated. | Phase 0 / 0b (`06-jwt-authentication-approach.md` §6.1) |
| 2 | **Uniqueness indexes before real data** | `CH-2` safety depends on a unique partial index on `appointments {doctorId, slotId}` and `slots {doctorId, date, startTime}`. Adding them after duplicates exist requires a data migration. | Phase 5 — **before** any booking data |
| 3 | **Verification state as a query-level gate** | Excluding unverified providers must happen in the database query, not the UI, or `BR-38` leaks. | Phase 4 |
| 4 | **Nullable payment fields on `Appointment`** | `PY*` is deferred; if appointment documents have no payment slot, adding one later touches every read path. | Phase 6 |
| 5 | **Response envelope + list pagination contract** | `{ success, message, data }` and `{ items, page, limit, total, totalPages }` are consumed by every page. Changing them late is a cross-cutting rewrite. | Phase 1 (freeze early) |
| 6 | **Doctor↔clinic↔specialty references** | Slots inject `doctorId`/`clinicId` from the session and discovery filters by specialty; the reference shape must be fixed before either. | Phase 2 |
| 7 | **Review → rating aggregation shape** | `CH-1` averages ratings per doctor and `P-2` sorts by rating. A denormalised `ratingAvg` on the doctor document must be chosen deliberately (denormalise vs `$lookup`). | Phase 8 |

### Deferred-integration seams

Reserved now so payment/AI can be added without restructuring:

| Seam | Reserved for | Must exist by |
| --- | --- | --- |
| `/api/payments/*` route slot + `payments` collection | `PY-1`, `PY-4` | Phase 6 |
| `SSLCOMMERZ_*` / `STRIPE_*` entries in `.env.example` | `PY-2`, `M-3` | Phase 12 |
| `/payment/{success,fail,cancel}` frontend route slots | `PY-3` | Phase 10 |
| `AI_*` entries in `.env.example`, `/api/assistant/*` slot, `/assistant` page | `AI-1`, `AI-2` | Phase 12 |
| `paymentStatus` defaults to `NOT_APPLICABLE` on appointments | `BR-40` | Phase 6 |

---

## 6. Parallelisation opportunities

Once the contract freezes in §5 are in place, these can proceed concurrently:

| Track A (backend) | Track B (frontend) | Shared contract |
| --- | --- | --- |
| Phases 1–3 (reference data, providers, verification) | Design system, navbar, footer, toast provider | Envelope + role shape |
| Phase 4 (`CH-4` search) | All Doctors page + homepage sections | Search query/response contract |
| Phases 5–6 (slots, appointments) | Booking flow + dashboards | Appointment DTO + status enum |
| Phases 7–9 (records, reviews, analytics) | Records, reviews, analytics UI | Record DTO + analytics payload |

Frontend work on a page may start as soon as its backend contract is frozen, even if the endpoint returns
empty data — this is what makes the 20/12 split achievable without artificial commits.

---

## 7. Risk register

| Risk | Trigger | Mitigation |
| --- | --- | --- |
| Duplicate appointments under concurrency | `CH-2` implemented as a check-then-write | Unique partial index is the authority (doc 03 §3.2) |
| Unverified doctors bookable | Filter applied only in the UI | Query-level gate + automated test (`BR-38`) |
| Clinical data leak to clinics | Clinic treated as a doctor everywhere | Approve `Q-05` before Phase 7 |
| Fabricated revenue | Placeholder numbers in dashboards | `BR-40`: real `0` + explicit empty state |
| Commit shortfall at submission | Bulk "everything" commits | Commit per phase; tracker in `docs/git-commit-tracker.md` |
| Route-reload 404 on deploy | Client-side routing without rewrites | Verify hard refresh on a private route (`M-6`) |
| Secret leakage | Copying `.env` into the repo | `.gitignore` + `git grep` audit before each push |
| Payment/AI bolt-on churn | Seams not reserved now | §5 reserved seams |
| **Stale role in a JWT** | Authorization trusting the signed `role` claim | Re-derive the role server-side on every request; keep the TTL short (`06-jwt-authentication-approach.md` §6.1) |
| **Two credential paths diverging** | A JWT middleware that bypasses `requireRole` | Both credentials resolve through one `resolveAuthContext()`; no route inspects tokens |

---

*Documentation only. No application code was written or modified in producing this document.*
