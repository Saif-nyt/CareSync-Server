# CareSync API

Backend service for **CareSync — Next-Gen Telehealth & Specialist Care Booking Platform**.

This repository currently contains the **project initialization stage only**: a
modular Express + TypeScript application skeleton with centralized configuration,
security middleware, request parsing, JSON 404 handling, a central error handler
and a health-check endpoint.

> **Status:** initialization. No database, no authentication and no feature
> modules are implemented yet.

---

## Tech stack

| Concern            | Choice                                   |
| ------------------ | ---------------------------------------- |
| Runtime            | Node.js (>= 20)                          |
| Language           | TypeScript (ESM, `NodeNext` resolution)  |
| HTTP framework     | Express 5                                |
| Validation         | Zod                                      |
| Security headers   | Helmet                                   |
| CORS               | `cors`                                   |
| Request logging    | Morgan + a small internal logger         |
| Config             | `dotenv` + Zod-validated environment     |
| Dev runner / build | `tsx` (watch) / `tsc`                    |

Planned for later stages: **MongoDB** (Mongoose) and **Better Auth**.

---

## Project structure

```text
Assignment 10/
├── index.ts                    # SINGLE entry point: Express init, middleware,
│                               # route registration, server start, shutdown
├── src/
│   ├── config/
│   │   ├── auth.ts             # Better Auth instance (MongoDB adapter, roles)
│   │   ├── database.ts         # shared MongoClient + Db helpers
│   │   ├── env.ts              # Zod-validated environment configuration
│   │   └── index.ts            # config barrel
│   ├── controllers/            # HTTP concerns only (parse, authorize, respond)
│   │   ├── account.controller.ts
│   │   └── health.controller.ts
│   ├── services/               # business logic + persistence
│   │   └── account.service.ts
│   ├── routes/                 # routers, mounted from index.ts
│   │   ├── account.routes.ts
│   │   └── health.routes.ts
│   ├── middlewares/
│   │   ├── auth.middleware.ts  # requireAuth / requireRole / optionalAuth
│   │   ├── error-handler.ts    # central error handler + normalization
│   │   ├── not-found.ts        # JSON 404 for unmatched routes
│   │   └── index.ts
│   ├── utils/
│   │   ├── api-error.ts        # ApiError with HTTP status helpers
│   │   ├── api-response.ts     # sendSuccess / sendError envelope helpers
│   │   ├── async-handler.ts    # async route wrapper
│   │   ├── logger.ts           # minimal leveled logger
│   │   └── index.ts
│   └── types/
│       ├── auth.ts             # roles, provider types, verification states
│       ├── express.d.ts        # `req.auth` augmentation
│       └── index.ts            # shared application types
├── docs/
├── .env.example
├── .gitignore
├── package.json
├── tsconfig.json
└── README.md
```

### Adding a feature

Each feature gets a router in `src/routes/`, a controller in `src/controllers/`
and any persistence in `src/services/`. Register the router in `index.ts`:

```ts
import { appointmentRoutes } from './src/routes/appointment.routes.js';

app.use('/api/appointments', appointmentRoutes);
```

Reserved features: `users`, `doctors`, `clinics`, `departments`, `specialties`,
`verifications`, `availability`, `appointments`, `payments`, `records`,
`reviews`, `assistant`, `analytics`, `notifications`.

---

## Getting started

### 1. Install dependencies

```bash
npm install
```

### 2. Configure the environment

```bash
cp .env.example .env
```

| Variable       | Required | Default                 | Description                                          |
| -------------- | -------- | ----------------------- | ---------------------------------------------------- |
| `NODE_ENV`     | no       | `development`           | `development` \| `test` \| `production`               |
| `PORT`         | no       | `5001`                  | Port the HTTP server listens on                      |
| `FRONTEND_URL` | no       | `http://localhost:3000` | CORS origin(s); comma-separated for multiple origins |
| `DATABASE_URL` | no       | —                       | Reserved for the future MongoDB integration          |

`FRONTEND_URL` is validated at startup: an invalid value aborts the process with
a readable message instead of failing later at request time.

`.env` is git-ignored. Only `.env.example` is committed — never put real secrets
in it.

### 3. Run

```bash
npm run dev        # development server with hot reload (tsx watch)
npm run build      # compile TypeScript to dist/
npm start          # run the compiled build (node dist/server.js)
npm run typecheck  # type-check without emitting
```

The API is served from `http://localhost:5001` by default.

> **Why not 5000?** On macOS the AirPlay Receiver (`ControlCenter`) listens on
> port 5000 and replies `403 Forbidden` to every request, which makes the API
> look broken. Port 5001 is the default here; set `PORT` to anything you like.
> If a request returns `403` with `X-Apple-*` headers, another process owns the
> port — check with `lsof -nP -iTCP:$PORT -sTCP:LISTEN`.

---

## Response envelope

Every response uses the same shape.

Success:

```json
{
  "success": true,
  "message": "CareSync API is running",
  "data": { "status": "healthy" }
}
```

Failure:

```json
{
  "success": false,
  "message": "Route GET /api/nope not found"
}
```

---

## Endpoints

### `GET /api/health`

Liveness probe.

```bash
curl http://localhost:5001/api/health
```

```json
{
  "success": true,
  "message": "CareSync API is running",
  "data": {
    "status": "healthy"
  }
}
```

Any other path returns `404` with the failure envelope above.

---

## Error handling

All errors — thrown, async, or forwarded via `next(error)` — pass through
`src/middlewares/error-handler.ts`:

| Source                              | Status | Message                  |
| ----------------------------------- | ------ | ------------------------ |
| `ApiError.*` helpers                | custom | custom                   |
| Unknown route                       | 404    | `Route <METHOD> <path> not found` |
| `ZodError`                          | 400    | `Validation failed` (+ `errors.issues`) |
| Malformed JSON body                 | 400    | `Invalid JSON payload`   |
| Disallowed CORS origin              | 403    | `Origin "..." is not allowed by CORS` |
| Anything else                       | 500    | error message in dev, `Internal server error` in production |

Throw an operational error anywhere with:

```ts
throw ApiError.notFound('Doctor not found');
```
# CareSync-Server
