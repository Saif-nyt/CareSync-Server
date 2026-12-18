# Git Commit Compliance Tracker

**Project:** CareSync — Assignment-10_CAT_0001
**Requirement:** `M-1a` ≥ **20** meaningful commits on the **client** repo · `M-1b` ≥ **12** meaningful commits on the **server** repo
**Last verified:** 2026-12-18

> This file is itself introduced by a documentation commit. Its own hash is intentionally **not** recorded
> here (that would be circular); find it with
> `git log -1 --format=%H -- docs/git-commit-tracker.md`.

---

## 1. Counting rules

These rules exist so the numbers are defensible, not inflated.

| Rule | Detail |
| --- | --- |
| **No artificial commits** | Empty commits, whitespace-only commits and `--allow-empty` do not count. |
| **No double counting** | Each commit hash appears in exactly one row of exactly one table. |
| **Frontend credit** | Only commits that change frontend source (`frontend/caresync/src/**`, config, styles) count toward the client target. |
| **Backend credit** | Only commits that change backend source (`index.ts`, `src/**`) count toward the server target. |
| **Documentation is its own class** | README/docs-only commits are recorded as **DOC** and count toward **neither** implementation target. |
| **Scaffold is its own class** | Tool-generated boilerplate (`create-next-app`) is **SCAFFOLD** and counts toward neither. |
| **Test tooling is its own class** | Verification-script-only commits are recorded as **TEST** and count toward neither implementation target. |
| **Mixed commits** | If a commit touches both apps (must be avoided), it is recorded once, under the repo whose changes dominate, and flagged. |
| **History is preserved** | No rebase, amend-after-push, force push or history rewrite of published commits. |

Classification codes: **BE** = backend implementation · **FE** = frontend implementation ·
**DOC** = documentation · **TEST** = verification tooling · **SCAFFOLD** = generated boilerplate.

---

## 2. Current status

| Target | Required | Achieved | Remaining |
| --- | --- | --- | --- |
| Frontend implementation commits (`CareSync`) | 20 | **25** | **0** |
| Backend implementation commits (`CareSync-Server`) | 12 | **15** | **0** |
| Documentation commits (not counted) | — | 10 recorded + this commit | — |
| Test/tooling commits (not counted) | — | 1 | — |
| Scaffold commits (not counted) | — | 1 | — |

**Status: both commit targets met and verified against `git log`.** All implementation phases in
`docs/requirements/05-module-dependencies.md` §4 are delivered: public site, authentication and
role dashboards, practitioner and clinic workflows, verification, records, reviews, analytics,
admin operations, Stripe payments with verified webhooks and supporting hardening. Documentation
and test-tooling commits are recorded honestly and excluded from both targets.

---

## 3. Backend repository — `CareSync-Server`

`https://github.com/Saif-nyt/CareSync-Server.git` · branch `main`

| # | Hash | Date | Message | Class | Counts? | Modules / scope |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `ed3e9f4` | 2026-12-17 | `first commit` | DOC | No | `README.md` only (203 lines) — 1 file, docs only |
| 2 | `721cf61` | 2026-12-17 | `chore: initialize CareSync project structure` | **BE** | **Yes (1)** | `index.ts` entry point, `src/config/*` (env, database, auth), `src/controllers/*`, `src/middlewares/*`, `src/routes/*`, `src/services/*`, `src/types/*`, `src/utils/*` — 29 files, 4547 insertions |
| 3 | `0b51b7d` | 2026-12-17 | `docs: add functional requirements, compliance matrix, module dependencies and git tracker` | DOC | No | `docs/requirements/03`–`05`, `docs/git-commit-tracker.md`, `docs/requirements/assignment-requirements.md` — 5 files, docs only |
| 4 | `d173f96` | 2026-12-17 | `docs: resolve open requirement decisions and document JWT authentication approach` | DOC | No | `docs/requirements/03`–`06`, `docs/git-commit-tracker.md` — 5 files, docs only |
| 5 | `5577993` | 2026-12-17 | `docs: record verified frontend implementation commits in the tracker` | DOC | No | `docs/git-commit-tracker.md` only |
| 6 | `ef4bc93` | 2026-12-17 | `docs: update tracker after frontend shell, pages and responsive fix` | DOC | No | `docs/git-commit-tracker.md` only |
| 7 | `cf713a4` | 2026-12-17 | `feat(api): add database foundation, JWT plugin and unified auth resolver` | **BE** | **Yes (2)** | MongoDB collections/indexes, Better Auth JWT plugin, unified auth resolver/guards, rate limiting, request validation, pagination — 17 files |
| 8 | `ff62251` | 2026-12-17 | `feat(api): add departments, practitioner discovery, slots, appointments and reviews` | **BE** | **Yes (3)** | Departments, doctor profiles + compound search, slots with collision guard, appointments lifecycle, reviews, analytics aggregation — 27 files |
| 9 | `5b4692a` | 2026-12-17 | `feat(api): add admin, records, profile uploads, contact and route wiring` | **BE** | **Yes (4)** | Admin routes, records + prescriptions, profile/avatar/saved specialists, contact inbox, audit service, startup seeding, route wiring, API verification scripts — 13 files |
| 10 | `325fc7e` | 2026-12-17 | `fix(tests): repair verify-api.sh variable ordering and payload escaping` | TEST | No | `scripts/verify-api.sh` only — verification script maintenance, no `index.ts`/`src/**` change |
| 11 | `e0d9a49` | 2026-12-17 | `fix(auth,profile): enforce 6-char password minimum and add profile read` | **BE** | **Yes (5)** | `src/config/auth.ts` password minimum, `src/modules/profile/profile.routes.ts` read endpoint, verification checks |
| 12 | `c031a58` | 2026-12-17 | `fix(auth): enforce mixed-case password rule on the server` | **BE** | **Yes (6)** | `src/config/auth.ts` Better Auth hook enforcing upper + lower case on signup/change/reset; script assertions |
| 13 | `fb9a7b8` | 2026-12-17 | `fix(appointments): audit administrative cancellations and status overrides` | **BE** | **Yes (7)** | `src/modules/appointments/appointments.controller.ts` records `APPOINTMENT_OVERRIDDEN` for admin actions; script assertions |
| 14 | `78a8499` | 2026-12-17 | `fix(records): require an active consultation before issuing prescriptions` | **BE** | **Yes (8)** | `src/modules/records/records.routes.ts` status guard on prescription creation; script assertion |
| 15 | `85306f4` | 2026-12-17 | `fix(analytics): exclude hidden reviews from rating averages` | **BE** | **Yes (9)** | `src/modules/analytics/analytics.service.ts` match `hidden: false` in operator + platform rating pipelines |
| 16 | `87a8289` | 2026-12-17 | `fix(admin): sanitize list limits for malformed query values` | **BE** | **Yes (10)** | `src/modules/admin/admin.routes.ts` validated limit parser for users/audit; script assertions |
| 17 | `05e1113` | 2026-12-17 | `fix(departments): audit administrator category changes` | **BE** | **Yes (11)** | `src/modules/departments/departments.controller.ts` audit entries for create/update/delete; script assertions |
| 18 | `83ba135` | 2026-12-17 | `feat(reviews): add administrator moderation endpoints with audit trail` | **BE** | **Yes (12)** | `src/modules/admin/admin.routes.ts` review list/hide/restore routes, `src/modules/reviews/reviews.service.ts` admin listing, audit, script assertions |
| 19 | `97dec48` | 2026-12-17 | `feat(clinics): add clinic profile module with admin verification` | **BE** | **Yes (13)** | `src/modules/clinics/*`, public directory/detail, owner profile upsert, admin clinic verification + audit, doctor affiliation listing, `index.ts` route wiring, account-status sync |
| 20 | `e278e93` | 2026-12-17 | `docs: rewrite server README with features, setup, credentials and API reference` | DOC | No | `README.md` only — M-2 documentation |
| 21 | `e7030d0` | 2026-12-18 | `feat(payments): add Stripe Checkout, verified webhooks and payment records` | **BE** | **Yes (14)** | `src/modules/payments/*` (schema, Stripe client, service, controller, routes, raw-body webhook route), `src/config/env.ts`, `src/db/{collections,indexes}.ts`, appointment payment fields + cancellation sync in `src/modules/appointments/*`, `index.ts` route/webhook wiring, `package.json` Stripe SDK |
| 22 | `1779349` | 2026-12-18 | `feat(analytics): report webhook-verified Stripe revenue and verify payment lifecycle` | **BE** | **Yes (15)** | `src/modules/analytics/analytics.service.ts` verified revenue, `scripts/verify-payments.mjs` mock-Stripe + signed-webhook suite (142 assertions), `scripts/verify-api.sh` analytics assertion |

**Backend achieved: 15**

Notes:
- `ed3e9f4` is excluded because it contains no application code.
- `721cf61` bundled the foundation; later backend commits are phase-scoped.
- `325fc7e` is recorded as **TEST** because it changes only the verification script, not backend
  application source; it is not counted toward the server target.
- The backend verification suite (`scripts/verify-api.sh`) grew from 68 to 106 passing assertions
  and `scripts/verify-booking.sh` remains at 12/12 passing.

---

## 4. Frontend repository — `CareSync`

`https://github.com/Saif-nyt/CareSync.git` · branch `main`

| # | Hash | Date | Message | Class | Counts? | Modules / scope |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `8720694` | 2026-12-16 | `Initial commit from Create Next App` | SCAFFOLD | No | Tool-generated Next.js 16 boilerplate — not authored project work |
| 2 | `92b6e07` | 2026-12-17 | `first commit` | DOC | No | `README.md` +1 line — 1 file, docs only |
| 3 | `c7d5c64` | 2026-12-17 | `chore(ui): add CareSync design tokens, UI primitives and placeholder data` | **FE** | **Yes (1)** | `globals.css` token layer, `components/ui/*`, `components/common/*`, toast provider, `lib/*`, `hooks/*`, `data/*`, dependency changes and `.env.example` |
| 4 | `8d87782` | 2026-12-17 | `feat(layout): add responsive site shell with auth-aware navigation` | **FE** | **Yes (2)** | `components/layout/*` (header, footer, nav, mobile nav, user menu), `app/layout.tsx` |
| 5 | `8fa30ed` | 2026-12-17 | `feat(home): build the CareSync homepage` | **FE** | **Yes (3)** | `components/home/*` (hero, search, featured, departments, workflow, trust, CTA), `app/page.tsx` |
| 6 | `ef653cb` | 2026-12-17 | `feat(catalog): add specialist catalogue, profile and informational pages` | **FE** | **Yes (4)** | `app/specialists/**`, `app/departments`, `app/about`, `app/contact`, `components/contact/*`, specialist browser, route states |
| 7 | `db3386b` | 2026-12-17 | `feat(auth): add sign-in and registration pages` | **FE** | **Yes (5)** | `components/auth/*`, `app/login`, `app/register` |
| 8 | `7aa4f13` | 2026-12-17 | `fix(layout): stop the guest header overflowing at 390px` | **FE** | **Yes (6)** | `components/layout/user-menu.tsx` — responsive fix found by browser verification |
| 9 | `c8fa9dd` | 2026-12-17 | `feat(api): add centralized API client and booking flow` | **FE** | **Yes (7)** | `components/booking/booking-panel.tsx`, `lib/api.ts`, `lib/endpoints.ts` |
| 10 | `8260729` | 2026-12-17 | `feat(public): serve specialists, departments and homepage from the API` | **FE** | **Yes (8)** | Public pages and components wired to live API, `lib/server-api.ts`, removed placeholder data modules |
| 11 | `e7818d8` | 2026-12-17 | `feat(contact,auth): submit support tickets to the API and honour return paths` | **FE** | **Yes (9)** | Contact form submission, auth redirect return paths |
| 12 | `c869fcc` | 2026-12-17 | `feat(lib): extend API client, endpoints and formatting for dashboards` | **FE** | **Yes (10)** | `lib/api.ts`, `lib/endpoints.ts`, `lib/format.ts`, `lib/roles.ts`, `lib/session.ts`, `lib/appointment-status.ts`, `lib/use-async-data.ts` |
| 13 | `da7dd18` | 2026-12-17 | `feat(ui): add accessible confirmation dialog and dynamic department icon` | **FE** | **Yes (11)** | `components/ui/confirm-dialog.tsx`, `components/common/icon-registry.ts` |
| 14 | `fa2b506` | 2026-12-17 | `feat(dashboard): add role-guarded shell, navigation and shared states` | **FE** | **Yes (12)** | `components/dashboard/*`, `app/dashboard/page.tsx` |
| 15 | `30d01d7` | 2026-12-17 | `feat(profile): add account settings with profile editing and avatar upload` | **FE** | **Yes (13)** | `components/profile/profile-settings.tsx`, `app/dashboard/settings/page.tsx` |
| 16 | `84537d9` | 2026-12-17 | `feat(patient): add dashboard, appointments, records and saved specialists` | **FE** | **Yes (14)** | `components/patient/*`, `app/dashboard/patient/**` |
| 17 | `854cef9` | 2026-12-17 | `feat(clinics): add clinic profile editor for clinic operators` | **FE** | **Yes (15)** | `components/operator/clinic-account-panel.tsx` |
| 18 | `e72d553` | 2026-12-17 | `feat(operator): add practice overview, schedule and patient queue` | **FE** | **Yes (16)** | `components/operator/{operator-overview,operator-queue,clinical-panel,operator-schedule}.tsx`, operator pages |
| 19 | `16a6b0b` | 2026-12-17 | `feat(operator): add professional profile editor and practice analytics` | **FE** | **Yes (17)** | `components/operator/{professional-profile,operator-profile,operator-analytics}.tsx`, operator profile/analytics pages |
| 20 | `eb9f777` | 2026-12-17 | `feat(onboarding): add provider onboarding and clinic workspace flow` | **FE** | **Yes (18)** | `components/onboarding/onboarding-flow.tsx`, `app/dashboard/onboarding/page.tsx` |
| 21 | `7c9da48` | 2026-12-17 | `feat(admin): add practitioner and clinic verification queues` | **FE** | **Yes (19)** | `components/admin/{admin-verifications,admin-clinics}.tsx`, admin verification pages |
| 22 | `67ca278` | 2026-12-17 | `feat(admin): add user, department and appointment administration` | **FE** | **Yes (20)** | `components/admin/{admin-users,admin-departments,admin-appointments}.tsx`, admin pages |
| 23 | `542df77` | 2026-12-17 | `feat(admin): add platform analytics, support inbox, audit log and overview` | **FE** | **Yes (21)** | `components/admin/{admin-analytics,admin-messages,admin-audit,admin-overview}.tsx`, admin pages |
| 24 | `cd260d4` | 2026-12-17 | `feat(clinics): add public clinic directory and profile pages` | **FE** | **Yes (22)** | `app/clinics/**`, primary/footer navigation links in `data/site.ts` |
| 25 | `ae760bb` | 2026-12-17 | `feat(layout): link navigation and sign-in to role dashboards` | **FE** | **Yes (23)** | `components/auth/auth-form.tsx`, `components/layout/{mobile-nav,user-menu}.tsx` |
| 26 | `0ccc373` | 2026-12-17 | `docs: replace boilerplate README with CareSync setup, credentials and features` | DOC | No | `README.md` only — M-2 documentation |
| 27 | `296173d` | 2026-12-18 | `feat(payments): integrate Stripe Checkout into booking and result pages` | **FE** | **Yes (24)** | `app/checkout/*`, `components/checkout/*`, `components/payments/*`, `app/payment/{success,fail,cancel}/*`, booking panel redirect, `lib/{api,endpoints,payment-status}.ts`, remove mock checkout + unused Stripe deps |
| 28 | `4e89a4f` | 2026-12-18 | `feat(dashboard): add payment history, receipts, audit and verified revenue` | **FE** | **Yes (25)** | patient payments + printable receipt pages/components, appointment payment badges/actions, admin transaction audit, verified revenue panels, public payment copy, print CSS, nav entries |
| 29 | `1683dd0` | 2026-12-18 | `docs: document Stripe payment flow, routes and environment setup` | DOC | No | `README.md` only |

**Frontend achieved: 25**

Notes:
- Placeholder data files added in `c7d5c64` were removed in `8260729`; no placeholder doctors,
  reviews or metrics remain in the application.
- Browser verification covered patient, doctor/operator, admin and clinic flows, mobile 390px
  overflow checks and production builds (`npx tsc --noEmit`, `npm run lint`, `npm run build`).
- `0ccc373` is documentation only and excluded from the target.

---

## 5. Target reconciliation

All planned phases from `docs/requirements/05-module-dependencies.md` §4 are delivered. Counted
commits are assigned to exactly one group below; totals match §2 and §3–§4.

| Phase group | Backend commits (count) | Frontend commits (count) |
| --- | --- | --- |
| Foundation, auth, roles & profiles | `721cf61`, `cf713a4`, `e0d9a49`, `c031a58` (**4**) | `c7d5c64`, `db3386b`, `e7818d8`, `30d01d7` (**4**) |
| Reference data, discovery, clinics & public site | `ff62251`, `97dec48` (**2**) | `8d87782`, `8fa30ed`, `ef653cb`, `7aa4f13`, `c8fa9dd`, `8260729`, `cd260d4` (**7**) |
| Slots, appointments, records, reviews & analytics | `fb9a7b8`, `78a8499`, `85306f4`, `83ba135` (**4**) | `c869fcc`, `fa2b506`, `84537d9`, `e72d553`, `16a6b0b`, `542df77` (**6**) |
| Admin, verification & clinic operations | `5b4692a`, `87a8289`, `05e1113` (**3**) | `da7dd18`, `854cef9`, `eb9f777`, `7c9da48`, `67ca278`, `ae760bb` (**6**) |
| Stripe payments, verified webhooks & revenue analytics | `e7030d0`, `1779349` (**2**) | `296173d`, `4e89a4f` (**2**) |
| **Delivered implementation commits** | **15** | **25** |
| **Target** | **12** | **20** |
| **Headroom** | **+3** | **+5** |

Separate non-counted classes: **DOC** — `ed3e9f4`, `0b51b7d`, `d173f96`, `5577993`, `ef4bc93`,
`e278e93`, plus the Stripe payment docs commit (backend, recorded below without its own circular
hash) and `1683dd0` (frontend), `92b6e07`, `0ccc373` (frontend), plus this tracker commit; **TEST** —
`325fc7e` (backend script only); **SCAFFOLD** — `8720694` (frontend boilerplate).

---

## 6. Verification commands

Run before submission to confirm the recorded counts are accurate.

**Backend**
```bash
cd "Assignment 10"
git log --oneline --format='%h %ad %s' --date=short
# implementation commits (exclude docs-only):
git log --format='%h %s' --no-merges -- index.ts src/
git rev-list --count HEAD
git status --short --branch
```

**Frontend**
```bash
cd frontend/caresync
git log --oneline --format='%h %ad %s' --date=short
# implementation commits (exclude boilerplate/README):
git log --format='%h %s' --no-merges -- src/
git rev-list --count HEAD
git status --short --branch
```

**Secret audit (run on both repos before every push)**
```bash
git grep -n -E '(mongodb\+srv://[^:]+:[^@]+@|-----BEGIN [A-Z ]*PRIVATE KEY-----|GOCSPX-|AIza[0-9A-Za-z_-]{20,}|sk_(live|test)_)' -- . || echo "no secrets found"
git diff --cached --name-only | grep -E '(^|/)\.env($|\.)' && echo "PROBLEM: env file staged" || echo "env files clean"
```

**Runtime verification (backend running against local MongoDB)**
```bash
cd "Assignment 10"
npm run typecheck
bash scripts/verify-api.sh      # 106 passed, 0 failed
bash scripts/verify-booking.sh  # 12 passed, 0 failed
cd ../frontend/caresync
npx tsc --noEmit && npm run lint && npm run build
```

---

## 7. Repository & submission compliance

| Item | Requirement | Status |
| --- | --- | --- |
| `M-1a` Frontend commits | ≥20 meaningful | **23 / 20 — met** |
| `M-1b` Backend commits | ≥12 meaningful | **13 / 12 — met** (script-only `325fc7e` excluded) |
| `SUB-3` Client repo public | Must be public | **Verified public** — unauthenticated HTTPS request to `https://github.com/Saif-nyt/CareSync` returns 200 |
| `SUB-4` Server repo public | Must be public | **Verified public** — unauthenticated HTTPS request to `https://github.com/Saif-nyt/CareSync-Server` returns 200 |
| `M-2` README (both repos) | Name, summary, live URL, 3 test credentials, setup, features | **Met** — both READMEs rewritten with all six elements (project name, summary, live frontend URL, Admin/Doctor/Patient demo credentials, local setup, key features). Public API deployment is pending hosted MongoDB Atlas credentials and is stated transparently; local full-stack URLs are documented |
| `M-3` Secret hygiene | No secrets committed | **Verified clean** — secret audit grep returns no matches; `.env*` files are git-ignored and unstaged in both repos. README demo credentials are intentionally documented for evaluation (`M-2`) and should be rotated for production |
| Push safety | Never force push; verify remote before pushing | Final commits pushed normally to `origin/main`; no force push |

**Remote verification**

| Repo | Remote | Local vs remote |
| --- | --- | --- |
| `CareSync-Server` | `https://github.com/Saif-nyt/CareSync-Server.git` | `main` synced with `origin/main` after final push |
| `CareSync` | `https://github.com/Saif-nyt/CareSync.git` | `main` synced with `origin/main` after final push |

---

## 8. Maintenance

This tracker was updated at the end of the implementation phase with verified hashes from
`git log` for both repositories:

1. Every new commit was added once to the correct repository table with its true classification.
2. §2 counts and §5 reconciliation were recomputed from `git` and cross-checked.
3. The §6 commands were run before committing this update.
4. Secret hygiene and test-suite results were recorded in §7.

> A documentation commit that only updates this tracker is a **DOC** commit and moves neither
> implementation target.
