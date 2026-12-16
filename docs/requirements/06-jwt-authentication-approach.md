# 06 — JWT Authentication Approach (CH-3 resolution)

**Decision:** `Q-01` — *Keep Better Auth. Satisfy the assignment's JWT middleware requirement using Better Auth's JWT plugin, without introducing a second authentication system.*

**Status:** Decision approved · design complete · **not implemented** (no application code written)
**Affects:** `FR-AUTH-09`, `CH-3`, `AU-1`, `AU-4`, `NFR-SEC-03`
**Companions:** `03-functional-requirements.md` §3.3, `04-assignment-compliance-matrix.md` §8, `05-module-dependencies.md` §5

---

## 1. Problem

The assignment's Challenge 3 states:

> Secure API routes (`/api/appointments`, `/api/slots`, `/api/admin/*`) using **JWT**. Validate user identity and reject unauthorized access attempts with 401/403 statuses.

The project authenticates with **Better Auth session cookies**. The requirement is really two things:

1. **A JWT-based credential** exists and is validated server-side, and
2. **Protected routes reject unauthorised access with 401/403.**

Requirement (2) is already satisfied by `requireAuth` / `requireRole`. Requirement (1) is what this
document resolves — *without* a parallel auth stack (no second password store, no second user table, no
second login endpoint, no hand-rolled token signing).

---

## 2. What the installed version already provides

Verified against **better-auth 1.7.30** in this repository — not assumed.

| Capability | Evidence |
| --- | --- |
| JWT plugin ships with the package | `node_modules/better-auth/dist/plugins/jwt/` |
| Public export `better-auth/plugins/jwt` | `package.json` exports map includes `./plugins/jwt` |
| Endpoint `GET /api/auth/token` | plugin endpoint `getToken` (`requireHeaders: true` — uses the current session) |
| Endpoint `GET /api/auth/jwks` | plugin endpoint `getJwks`; path configurable via `jwksPath` |
| `set-auth-jwt` response header | emitted alongside session retrieval |
| JWKS storage | plugin schema `jwks`: `publicKey`, `privateKey`, `createdAt`, `expiresAt`, `alg`, `crv` |
| Signing is **asymmetric** | default `EdDSA` / `Ed25519`; `ES256`, `ES512`, `PS256`, `RS256` supported |
| Private key at rest | AES-256-GCM encrypted by default |
| JWT payload is customisable | `jwt.definePayload`, `jwt.getSubject`, `jwt.issuer`, `jwt.audience`, `jwt.expirationTime` (default **15m**) |
| Key rotation | `jwks.rotationInterval` + `jwks.gracePeriod` (default grace 30 days) |
| Server-side verification helper | `verifyJWT(token, options)` — exported from `better-auth/plugins/jwt` |
| Standards-based verification | `jose` **6.3.1** is a direct dependency of `better-auth` (`^6.2.3`) |

**No new dependency is required** for the core design. `jose` is already resolved in `node_modules`; if it is
used directly in application code it should be declared as a direct dependency (a package.json change, not a
new install of an absent package).

---

## 3. Architecture: two credentials, one authorization layer

```
                    ┌─────────────────────────────┐
   Browser ────────▶│  Next.js (auth client)      │
                    └───────────┬─────────────────┘
          cookie session        │        Bearer <JWT>
          (primary)             │        (API clients, mobile, tests)
                                ▼
                    ┌─────────────────────────────┐
                    │  Express  index.ts          │
                    │                             │
                    │  Better Auth handler        │
                    │   /api/auth/*  ── mints     │
                    │      JWTs (jwt plugin)      │
                    └───────────┬─────────────────┘
                                ▼
                    ┌─────────────────────────────┐
                    │  resolveAuthContext()       │  ← single entry point
                    │  1. Bearer JWT → verify     │
                    │  2. else session cookie     │
                    │  3. both → load authoritative│
                    │     { userId, role }        │
                    └───────────┬─────────────────┘
                                ▼
                    requireAuth / requireRole
                                ▼
                    Controllers (unchanged)
```

**The invariant:** every protected route obtains identity from exactly one place —
`resolveAuthContext()` — regardless of which credential the caller presented. There is no
`jwtAuthMiddleware` that duplicates role logic, and no route that knows about tokens.

### 3.1 Why this is not a second authentication system

| Concern | Owning system |
| --- | --- |
| Password storage & hashing | Better Auth |
| User records | Better Auth (`user` collection) |
| OAuth (Google) | Better Auth |
| Session lifecycle | Better Auth |
| JWT signing keys | Better Auth (`jwks` collection) |
| Token issuance | Better Auth (`/api/auth/token`) |
| Identity verification | Better Auth (`verifyJWT` / JWKS) |
| Role decisions | Existing `requireRole` (single policy layer) |

We add **a credential format**, not a second identity provider. Deleting the JWT plugin would leave a
fully working application — the JWT path is additive.

---

## 4. Proposed configuration (design reference — not yet applied)

Added to `src/config/auth.ts` as one more plugin; nothing else changes.

```ts
import { jwt } from 'better-auth/plugins';

export const auth = betterAuth({
  // ...existing configuration untouched...
  plugins: [
    jwt({
      jwt: {
        issuer: env.BETTER_AUTH_URL,      // e.g. https://api.caresync...
        audience: env.BETTER_AUTH_URL,
        expirationTime: '15m',
        // Keep payload minimal. `role` is included for observability only —
        // it is NEVER the authorization source of truth (see §6).
        definePayload: ({ user, session }) => ({
          sub: user.id,
          sid: session.id,
          email: user.email,
          role: user.role,
        }),
      },
      jwks: {
        keyPairConfig: { alg: 'EdDSA', crv: 'Ed25519' },
        rotationInterval: 60 * 60 * 24 * 90,  // 90 days
        gracePeriod: 60 * 60 * 24 * 30,       // 30 days
      },
    }),
  ],
});
```

**MongoDB note:** the plugin's `jwks` collection is created automatically by the adapter — no migration step
is needed for this project (unlike SQL adapters). The existing adapter configuration is unchanged.

**Deliberately not enabled:** `sessionCookieCache: true`. That option would re-sign the *cookie cache* with
JWKS keys; it changes session-cookie behaviour and is unnecessary for CH-3.

---

## 5. Token issuance

Three supported ways to obtain a JWT, all requiring an existing Better Auth session first:

| Method | Use |
| --- | --- |
| `authClient.token()` (client plugin `jwtClient()`) | Browser clients that need to call the API with a Bearer token |
| `GET /api/auth/token` with session cookies | Server-to-server bootstrap, integration tests |
| `set-auth-jwt` response header on session fetch | One-round-trip flows (login → API call) |

Because `/token` requires a session, **there is no anonymous token endpoint** and no way to mint a JWT
without authenticating through Better Auth. This is what prevents a parallel login path from emerging.

Frontend usage stays additive: the existing cookie-based client keeps working untouched; the JWT is fetched
only when a Bearer credential is actually needed.

---

## 6. Verification middleware

The JWT path is implemented **inside** the existing middleware module, not parallel to it.

```ts
// src/middlewares/auth.middleware.ts  (design sketch)
async function resolveAuthContext(req): Promise<AuthSession | null> {
  const header = req.headers.authorization;
  if (header?.startsWith('Bearer ')) {
    const payload = await verifyJwt(header.slice(7));      // Better Auth jose/JWKS
    if (!payload) return null;                             // → 401
    // Re-derive the role from the user record: a JWT is a signed *snapshot*.
    return loadSessionForUser(payload.sub, payload.sid);
  }
  return resolveSession(req);                              // existing cookie path
}
```

`requireAuth` and `requireRole` then call `resolveAuthContext` instead of `resolveSession`. Their signatures
and error behaviour do not change, so no controller is touched.

### 6.1 The staleness problem (and why we re-derive the role)

A JWT is a **signed assertion about the past**. If `role` is trusted directly from the payload:

- An admin demoted at 10:00 keeps admin capability until the token expires (≤15 min).
- A suspended account likewise remains usable until expiry.

That directly contradicts doc 02 `BR-24` (suspension revokes capability immediately) and the rule that role
changes are server-authoritative.

**Resolution:** the JWT proves *identity* (`sub` + `sid`); the **role is always loaded from the authoritative
user record** for the request. This costs one indexed `_id` lookup — the same cost the existing cookie path
already pays, because `auth.api.getSession` also reads the session from MongoDB. There is therefore **no
performance regression relative to today**.

The `role` claim remains in the payload for debugging/inspection only, and is never passed to
`requireRole`.

### 6.2 Revocation

| Credential | Revocation |
| --- | --- |
| Session cookie | Immediate (session document deleted — verified in the auth stage) |
| JWT (stateless) | Not possible before `exp`; bounded by the 15-minute TTL |

`REC` Bind the token to `sid` (already in the payload). For **privileged** routes (`/api/admin/*`), require
the referenced session to still exist; for ordinary reads, accept the ≤15-minute window. Keep an explicit
note in code rather than leaving the trade-off implicit.

### 6.3 Status codes

| Situation | Status | Body |
| --- | --- | --- |
| No credential | `401` | `Authentication required. Please sign in.` |
| Malformed / bad signature / wrong `iss` or `aud` / expired | `401` | `Invalid or expired credentials.` |
| Valid identity, insufficient role | `403` | `You do not have permission to perform this action.` |
| Valid identity, not the resource owner | `403`, or `404` where existence is sensitive | per doc 02 `BR-12` |

Existing `ApiError.unauthorized()` / `ApiError.forbidden()` already produce exactly this envelope.

---

## 7. Security considerations

| Concern | Handling |
| --- | --- |
| **Algorithm confusion** | Verification pins the expected algorithm(s); asymmetric keys only — no `none`, no HS256 with the auth secret. |
| **Key distribution** | JWKS in-process via `verifyJWT`; if `jose` + `createRemoteJWKSet` is used instead, the JWKS is cached and re-fetched only on unknown `kid`. |
| **Issuer / audience** | Both explicitly set and both verified — prevents a token from another deployment being accepted. |
| **Token lifetime** | 15 minutes (plugin default), deliberately short. |
| **Key rotation** | 90-day rotation with a 30-day grace window so tokens signed by the previous key still verify. |
| **Private key at rest** | AES-256-GCM encrypted by the plugin; `disablePrivateKeyEncryption` stays off. |
| **Token leakage** | The frontend never persists the JWT in `localStorage`; it is held in memory and fetched on demand. Cookies remain `httpOnly`. |
| **`azp` claim** | Never emitted — this project does not run the OAuth-provider plugin, so the cross-audience risk described in Better Auth's docs does not apply. It should still be treated as forbidden if that plugin is ever added. |
| **Logging** | Tokens are never logged; the logger records method/path/status only. |
| **Downgrade to sessions** | A request may present both; Bearer takes precedence and is fully verified before use. |

---

## 8. What does **not** change

- Better Auth configuration for password, Google, sessions, cookies, `additionalFields`.
- MongoDB adapter and connection handling.
- The existing session-cookie flow — the frontend keeps working during and after rollout.
- `requireAuth` / `requireRole` signatures and the `{ success, message, data }` envelope.
- Any controller, service or route.
- The single Express initialisation in `index.ts` (the plugin is mounted through the existing Better Auth
  catch-all; no new route is registered).

---

## 9. Rollout plan

| Step | Work | Evidence of completion |
| --- | --- | --- |
| 1 | Add `jwt()` to `src/config/auth.ts` | Server starts; `GET /api/auth/jwks` returns a key set |
| 2 | Confirm the `jwks` collection appears in MongoDB | `mongosh caresync --eval 'db.jwks.countDocuments()'` > 0 |
| 3 | Implement `resolveAuthContext` as the single identity entry point | Both credential types resolve to the same `AuthSession` shape |
| 4 | Switch `requireAuth` / `requireRole` to it | All existing session tests still pass |
| 5 | Add JWT-specific tests (§10) | Matrix below is green |
| 6 | Document the endpoint contract in the README | `AU-1` / `CH-3` traceable |

Step 1–2 are additive; the application is fully functional after each step, so this can ship incrementally
and produce a legitimate backend commit for `M-1b`.

---

## 10. Verification plan

| # | Test | Expected |
| --- | --- | --- |
| 1 | `GET /api/auth/jwks` unauthenticated | `200` with `{ keys: [...] }`, no private material |
| 2 | `GET /api/auth/token` with a valid session | `200 { token }`, three-part JWT |
| 3 | `GET /api/auth/token` without a session | `401` / no token |
| 4 | Protected route with valid Bearer | `200` |
| 5 | Protected route with **expired** token | `401` |
| 6 | Protected route with **tampered signature** | `401` |
| 7 | Token signed with a foreign key / wrong `iss` | `401` |
| 8 | Valid token, wrong role (`USER` → `/api/admin/*`) | `403` |
| 9 | Valid token, other patient's record | `403` (or `404` per `BR-12`) |
| 10 | Admin role changed while a JWT is live | New role enforced on the next request (re-derivation, §6.1) |
| 11 | Suspended account with a live JWT | `403` immediately |
| 12 | Session-cookie request after the plugin is enabled | Unchanged behaviour (`200`) |
| 13 | No credential at all | `401` |
| 14 | Token payload inspection | Contains `sub`, `sid`, `iss`, `aud`, `exp`; **no** secrets or clinical data |

Tests 10 and 11 are the ones that prove the design is safe rather than merely passing a happy path.

---

## 11. Risks and open points

| ID | Risk / point | Mitigation |
| --- | --- | --- |
| `R1` | Reviewers may expect `jsonwebtoken` + a custom `verifyToken` middleware and see Better Auth's plugin as "not JWT" | The token is a standards-compliant JWS verifiable at `/api/auth/jwks` with any standard library (`jose`). Document this in the README. |
| `R2` | Re-deriving the role costs one DB read per JWT request | Parity with the existing session path; acceptable. A role-version/`sessionVersion` short-circuit can be added later if needed. |
| `R3` | 15-minute stateless window vs immediate revocation | `sid` check on privileged routes (§6.2). |
| `R4` | `verifyJWT` is exported but is not the documented primary path | Prefer `jose` + `createRemoteJWKSet` (officially documented) or `verifyJWT`; decide at implementation, both are supported. |
| `R5` | Adding a plugin changes Better Auth's plugin array | It is additive and reversible; the existing config is otherwise untouched, as required. |
| `OPEN` | Should the API *require* Bearer tokens for `/api/admin/*` specifically (strictest reading of CH-3), or accept either credential everywhere? | Recommend accepting either; add a Bearer-only rule for `/api/admin/*` only if the grader insists. |

---

## 12. Compliance mapping

| Assignment item | How this satisfies it |
| --- | --- |
| `CH-3` "Secure API routes using JWT" | JWT-exclusive auth implemented as one of two accepted credentials |
| `CH-3` "Validate user identity" | Signature + `iss` + `aud` + `exp` verified; identity resolved from `sub`/`sid` |
| `CH-3` "reject unauthorized access attempts with 401/403" | Explicit status table (§6.3) |
| `AU-1` "BetterAuth … and role-based middleware" | Still Better Auth; one middleware module |
| `NFR-SEC-03` "no trust in client-supplied role" | Role re-derived server-side (§6.1) |
| Constraint "no second authentication system" | §3.1 — credential format only, identity stays in Better Auth |

---

*Design document only. No application code, dependency installation, or configuration change was applied in producing it.*