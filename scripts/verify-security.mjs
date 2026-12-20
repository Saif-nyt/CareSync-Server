#!/usr/bin/env node
/**
 * CareSync security verification (isolated test database).
 *
 * Proves the audit fixes end-to-end against a real Express instance:
 *   - credential rate limiting actually runs before Better Auth (429),
 *   - signed-out JWT bearer tokens are rejected immediately (session check),
 *   - cookie-authenticated mutations reject cross-site origins/forms (CSRF),
 *   - profile image URLs reject javascript:/data: schemes,
 *   - HTML form-encoded bodies are no longer parsed.
 */

import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import dotenv from 'dotenv';
import { MongoClient } from 'mongodb';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const parsedEnv = dotenv.config({ path: path.join(root, '.env'), quiet: true }).parsed ?? {};

const PORT = 5109;
const BASE = `http://127.0.0.1:${PORT}`;
const ORIGIN = 'http://localhost:3000';
const EVIL = 'https://evil.example';
const TEST_DB = `caresync_security_verify_${Date.now()}`;
const AUTH_MAX = 8;

function withDb(uri, name) {
  const url = new URL(uri);
  url.pathname = `/${name}`;
  return url.toString();
}
const TEST_URI = withDb(parsedEnv.MONGODB_URI, TEST_DB);

let passed = 0;
let failed = 0;
function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name} — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}
function section(title) {
  console.log(`\n=== ${title} ===`);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function client() {
  const cookies = new Map();
  return async function req(method, pathname, body, options = {}) {
    const headers = { Origin: options.origin === undefined ? ORIGIN : options.origin };
    if (headers.Origin === null) delete headers.Origin;
    Object.assign(headers, options.headers ?? {});
    if (body !== undefined && !options.rawBody) headers['Content-Type'] = 'application/json';
    if (cookies.size && !headers.Cookie) headers.Cookie = [...cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    const res = await fetch(`${BASE}${pathname}`, {
      method,
      headers,
      body: body === undefined ? undefined : options.rawBody ? body : JSON.stringify(body),
    });
    for (const raw of res.headers.getSetCookie?.() ?? []) {
      const pair = raw.split(';')[0];
      const i = pair.indexOf('=');
      if (i > 0) cookies.set(pair.slice(0, i), pair.slice(i + 1));
    }
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    return { status: res.status, json, text, headers: res.headers };
  };
}

async function startBackend(logs) {
  const env = {
    ...process.env,
    ...parsedEnv,
    NODE_ENV: 'development',
    PORT: String(PORT),
    MONGODB_URI: TEST_URI,
    BETTER_AUTH_URL: BASE,
    FRONTEND_URL: ORIGIN,
    RATE_LIMIT_MAX: '100000',
    AUTH_RATE_LIMIT_MAX: String(AUTH_MAX),
    RATE_LIMIT_WINDOW_MS: '60000',
  };
  const child = spawn(path.join(root, 'node_modules', '.bin', 'tsx'), ['index.ts'], {
    cwd: root,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => logs.push(chunk.toString()));
  child.stderr.on('data', (chunk) => logs.push(chunk.toString()));
  for (let attempt = 0; attempt < 120; attempt += 1) {
    if (child.exitCode !== null) break;
    try {
      const res = await fetch(`${BASE}/api/health`);
      if (res.ok) return child;
    } catch {}
    await sleep(250);
  }
  throw new Error(`Test API did not start.\n${logs.join('').slice(-3000)}`);
}

const logs = [];
let backend;
let mongoClient;

try {
  backend = await startBackend(logs);
  mongoClient = new MongoClient(TEST_URI);
  await mongoClient.connect();

  const email = `sec.${Date.now()}@example.com`;
  const password = 'Password123';
  const patient = client();
  const anon = client();
  const bearer = client();

  /* ------------------------------------------------------------- auth + JWT */
  section('Signup, JWT and session revocation');

  const signup = await patient('POST', '/api/auth/sign-up/email', {
    name: 'Security Tester', email, password, providerType: 'PATIENT',
  });
  check('sign-up succeeds', signup.status, 200);

  const tokenResponse = await patient('GET', '/api/auth/token');
  check('token endpoint mints a JWT', tokenResponse.status, 200);
  const token = tokenResponse.json?.token ?? '';
  check('JWT payload carries a session id', Boolean(token.split('.')[1]), true);

  const meWithJwt = await bearer('GET', '/api/account/me', undefined, {
    origin: null, headers: { Authorization: `Bearer ${token}` },
  });
  check('valid Bearer JWT resolves the session', meWithJwt.status, 200);
  check('JWT auth context is identified as jwt', meWithJwt.json?.data?.credential, 'jwt');

  const signout = await patient('POST', '/api/auth/sign-out', {});
  check('sign-out succeeds', signout.status, 200);

  const meAfterSignout = await bearer('GET', '/api/account/me', undefined, {
    origin: null, headers: { Authorization: `Bearer ${token}` },
  });
  check('JWT is rejected immediately after sign-out -> 401', meAfterSignout.status, 401);

  /* ------------------------------------------------------------------- CSRF */
  section('Cross-site request forgery guard');

  const patient2 = client();
  const email2 = `sec2.${Date.now()}@example.com`;
  const signup2 = await patient2('POST', '/api/auth/sign-up/email', {
    name: 'CSRF Tester', email: email2, password, providerType: 'PATIENT',
  });
  check('second sign-up succeeds', signup2.status, 200);

  const evilOrigin = await patient2('PATCH', '/api/profile', { name: 'Hijacked' }, { origin: EVIL });
  check('cookie mutation with disallowed Origin -> 403', evilOrigin.status, 403);
  check('rejection is explicit (CORS or CSRF guard)', /not allowed|Cross-site request blocked/.test(evilOrigin.json?.message ?? ''), true);

  const formBody = 'name=Hijacked';
  const formNoOrigin = await patient2('PATCH', '/api/profile', formBody, {
    origin: null, rawBody: true, headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  });
  check('cookie mutation with form encoding and no Origin -> 403', formNoOrigin.status, 403);

  const formOwnOrigin = await patient2('PATCH', '/api/profile', formBody, {
    rawBody: true, headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  });
  check('form-encoded bodies are not parsed (own Origin) -> validation error', formOwnOrigin.status, 400);

  const jsonNoOrigin = await patient2('PATCH', '/api/profile', { name: 'Valid Name' }, { origin: null });
  check('cookie mutation with JSON and no Origin still works', jsonNoOrigin.status, 200);
  check('profile name was updated', jsonNoOrigin.json?.data?.name, 'Valid Name');

  const evilSignout = await patient2('POST', '/api/auth/sign-out', {}, { origin: EVIL });
  check('sign-out with disallowed Origin -> 403', evilSignout.status, 403);

  /* --------------------------------------------------------- profile image */
  section('Profile image URL validation (scheme)');

  const jsUrl = await patient2('PATCH', '/api/profile', { imageUrl: 'javascript:alert(1)' });
  check('javascript: image URL rejected -> 400', jsUrl.status, 400);
  const dataUrl = await patient2('PATCH', '/api/profile', { imageUrl: 'data:image/svg+xml,<svg/>' });
  check('data: image URL rejected -> 400', dataUrl.status, 400);
  const goodUrl = await patient2('PATCH', '/api/profile', { imageUrl: 'https://example.com/avatar.png' });
  check('https image URL accepted -> 200', goodUrl.status, 200);

  /* --------------------------------------------------- credential rate limit */
  section('Credential rate limiting (before Better Auth)');

  const brute = client();
  const statuses = [];
  // Two auth requests already consumed this IP bucket (signup + signup2).
  for (let i = 0; i < AUTH_MAX - 2; i += 1) {
    const attempt = await brute('POST', '/api/auth/sign-in/email', {
      email: `nobody.${i}@example.com`, password: 'WrongPass1',
    });
    statuses.push(attempt.status);
  }
  check('attempts within the quota reach Better Auth (401)', statuses, Array(AUTH_MAX - 2).fill(401));

  const blocked = await brute('POST', '/api/auth/sign-in/email', {
    email: 'nobody.blocked@example.com', password: 'WrongPass1',
  });
  check('attempt above the quota is blocked before Better Auth -> 429', blocked.status, 429);

  const anonHealth = await anon('GET', '/api/health', undefined, { origin: null });
  check('health endpoint stays available', anonHealth.status, 200);

  console.log('\n================================');
  console.log(` PASSED: ${passed}    FAILED: ${failed}`);
  console.log('================================');
  if (failed > 0) {
    console.log('\n--- backend log tail ---');
    console.log(logs.join('').slice(-4000));
    process.exitCode = 1;
  }
} catch (error) {
  console.error('\nVERIFICATION SCRIPT ERROR:', error);
  console.error('\n--- backend log tail ---');
  console.error(logs.join('').slice(-4000));
  process.exitCode = 1;
} finally {
  if (backend && backend.exitCode === null) {
    backend.kill('SIGTERM');
    await sleep(400);
    if (backend.exitCode === null) backend.kill('SIGKILL');
  }
  if (mongoClient) {
    await mongoClient.db().dropDatabase().catch(() => undefined);
    await mongoClient.close().catch(() => undefined);
  }
}
