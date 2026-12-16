# Git Commit Compliance Tracker

**Project:** CareSync — Assignment-10_CAT_0001
**Requirement:** `M-1a` ≥ **20** meaningful commits on the **client** repo · `M-1b` ≥ **12** meaningful commits on the **server** repo
**Last verified:** 2026-12-17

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
| **Mixed commits** | If a commit touches both apps (must be avoided), it is recorded once, under the repo whose changes dominate, and flagged. |
| **History is preserved** | No rebase, amend-after-push, force push or history rewrite of published commits. |

Classification codes: **BE** = backend implementation · **FE** = frontend implementation ·
**DOC** = documentation · **SCAFFOLD** = generated boilerplate.

---

## 2. Current status

| Target | Required | Achieved | Remaining |
| --- | --- | --- | --- |
| Frontend implementation commits (`CareSync`) | 20 | **6** | **14** |
| Backend implementation commits (`CareSync-Server`) | 12 | **1** | **11** |
| Documentation commits (not counted) | — | 4 recorded + this commit | — |
| Scaffold commits (not counted) | — | 1 | — |

**Status: below target on both repos.** The gap is expected — implementation has not started (Phoenix
scope: documentation/requirements stage only). Every subsequent phase in
`docs/requirements/05-module-dependencies.md` §4 is budgeted to close it with genuine commits.

---

## 3. Backend repository — `CareSync-Server`

`https://github.com/Saif-nyt/CareSync-Server.git` · branch `main`

| # | Hash | Date | Message | Class | Counts? | Modules / scope |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `ed3e9f4` | 2026-12-17 | `first commit` | DOC | No | `README.md` only (203 lines) — 1 file, docs only |
| 2 | `721cf61` | 2026-12-17 | `chore: initialize CareSync project structure` | **BE** | **Yes (1)** | `index.ts` entry point, `src/config/*` (env, database, auth), `src/controllers/*`, `src/middlewares/*`, `src/routes/*`, `src/services/*`, `src/types/*`, `src/utils/*` — 29 files, 4547 insertions |
| 3 | `0b51b7d` | 2026-12-17 | `docs: add functional requirements, compliance matrix, module dependencies and git tracker` | DOC | No | `docs/requirements/03`–`05`, `docs/git-commit-tracker.md`, `docs/requirements/assignment-requirements.md` — 5 files, docs only |

**Backend achieved: 1**

Notes:
- `ed3e9f4` is excluded because it contains no application code. Recording it as a backend commit would
  misrepresent documentation work as implementation.
- `721cf61` is large because it bundled the foundation. Future backend commits are to be **phase-scoped**
  (one module or tightly related change per commit) so the count reflects real increments.

---

## 4. Frontend repository — `CareSync`

`https://github.com/Saif-nyt/CareSync.git` · branch `main`

| # | Hash | Date | Message | Class | Counts? | Modules / scope |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `8720694` | 2026-12-16 | `Initial commit from Create Next App` | SCAFFOLD | No | Tool-generated Next.js 16 boilerplate — not authored project work |
| 2 | `92b6e07` | 2026-12-17 | `first commit` | DOC | No | `README.md` +1 line — 1 file, docs only |
| 3 | `c7d5c64` | 2026-12-17 | `chore(ui): add CareSync design tokens, UI primitives and placeholder data` | **FE** | **Yes (1)** | `globals.css` token layer, `components/ui/*`, `components/common/*`, toast provider, `lib/*`, `hooks/*`, `data/*`, plus the `better-auth`/`zod`/`lucide-react`/`clsx`/`tailwind-merge` dependency changes and `.env.example` |
| 4 | `8d87782` | 2026-12-17 | `feat(layout): add responsive site shell with auth-aware navigation` | **FE** | **Yes (2)** | `components/layout/*` (header, footer, nav, mobile nav, user menu), `app/layout.tsx` |
| 5 | `8fa30ed` | 2026-12-17 | `feat(home): build the CareSync homepage` | **FE** | **Yes (3)** | `components/home/*` (hero, search, featured, departments, workflow, trust, CTA), `app/page.tsx` |
| 6 | `ef653cb` | 2026-12-17 | `feat(catalog): add specialist catalogue, profile and informational pages` | **FE** | **Yes (4)** | `app/specialists/**`, `app/departments`, `app/about`, `app/contact`, `components/contact/*`, `components/specialists/specialists-browser.tsx`, `app/{loading,error,not-found}.tsx` |
| 7 | `db3386b` | 2026-12-17 | `feat(auth): add sign-in and registration pages` | **FE** | **Yes (5)** | `components/auth/*`, `app/login`, `app/register` |
| 8 | `7aa4f13` | 2026-12-17 | `fix(layout): stop the guest header overflowing at 390px` | **FE** | **Yes (6)** | `components/layout/user-menu.tsx` — responsive fix found by browser verification |

**Frontend achieved: 6**

Notes:
- No frontend implementation commit exists yet. The working tree currently holds uncommitted dependency
  changes (`package.json`, `package-lock.json` adding `better-auth` and `zod`). These are **dependency
  setup**, not a feature; when committed they are to be recorded honestly as `FE-SETUP` and counted only
  if the commit also lands real source changes. Current intent: fold them into the Phase 0 authentication
  UI commit so the commit represents genuine work.

---

## 5. Remaining targets by phase

Commit budget from `docs/requirements/05-module-dependencies.md` §4. This table is the plan the tracker
will be reconciled against after each phase.

| Phase | Backend commits planned | Frontend commits planned |
| --- | --- | --- |
| 0 · Foundation (auth UI, toast system, guards) | 0 (already in `721cf61`) | **3 — delivered** (5 commits actual) |
| 0b · JWT credential (CH-3, doc 06) | 1 | 1 |
| 1 · Reference data (departments/specialties) | 1 | 1 |
| 2 · Provider profiles (doctor, clinic) | 2 | 2 |
| 3 · Verification gate + admin queue | 2 | 2 |
| 4 · Discovery & search (`CH-4`) | 2 | 3 |
| 5 · Availability slots (`CH-2`) | 2 | 2 |
| 6 · Appointments (`CH-2`, `CH-3`) | 3 | 3 |
| 7 · Records (notes, prescriptions) | 2 | 2 |
| 8 · Reviews & ratings | 1 | 1 |
| 9 · Analytics (`CH-1`) | 2 | 2 |
| 10 · Public site (home, nav, footer, about, contact, profile) | 0 | 4 |
| 11 · Contact & support tickets | 1 | 1 |
| 12 · Hardening, deployment, README | 1 | 2 |
| **Totals** | **23** | **29** |
| **Target** | **12** | **20** |
| **Headroom** | +11 | +9 |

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

---

## 7. Repository & submission compliance

| Item | Requirement | Status |
| --- | --- | --- |
| `M-1a` Frontend commits | ≥20 meaningful | **6 / 20** — in progress |
| `M-1b` Backend commits | ≥12 meaningful | **1 / 12** — not met |
| `SUB-3` Client repo public | Must be public | Unverified — confirm the GitHub visibility flag |
| `SUB-4` Server repo public | Must be public | Unverified — confirm the GitHub visibility flag |
| `M-2` README (both repos) | Name, summary, live URL, 3 test credentials, setup, features | Partial — server README exists without live URL/credentials |
| `M-3` Secret hygiene | No secrets committed | Verified clean as of the last audit |
| Push safety | Never force push; verify remote before pushing | Both remotes verified; `main` in sync with `origin/main` |

**Remote verification (last checked)**

| Repo | Remote | Local vs remote |
| --- | --- | --- |
| `CareSync-Server` | `https://github.com/Saif-nyt/CareSync-Server.git` | in sync (0 ahead / 0 behind) |
| `CareSync` | `https://github.com/Saif-nyt/CareSync.git` | in sync (0 ahead / 0 behind) — pushed |

---

## 8. Maintenance

Update this file at the end of every phase:

1. Add one row per new commit to the correct table, with its true classification.
2. Recompute §2 counts and §5 remaining.
3. Re-run the §6 commands and confirm the numbers agree with `git`.
4. Commit the update **together with** the phase's documentation, not as a standalone bump.

> A documentation commit that only bumps these numbers is a **DOC** commit and moves neither target.
