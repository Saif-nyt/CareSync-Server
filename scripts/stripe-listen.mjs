#!/usr/bin/env node
/**
 * Local Stripe webhook forwarder for CareSync.
 *
 * Uses the same Test/Sandbox API key as the local backend (from .env) instead
 * of the Stripe CLI's globally selected account, forwards the six payment
 * lifecycle events to the local API, and syncs the listener's signing secret
 * into the untracked local .env without printing it.
 *
 * Usage:
 *   npm run stripe:listen
 *
 * Keep this process running while testing local Checkout payments. Restart the
 * local API if the .env signing secret changed.
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const envPath = path.join(root, '.env');

function readEnv() {
  if (!fs.existsSync(envPath)) return {};
  return Object.fromEntries(
    fs
      .readFileSync(envPath, 'utf8')
      .split('\n')
      .filter((line) => line && !line.startsWith('#') && line.includes('='))
      .map((line) => {
        const index = line.indexOf('=');
        return [
          line.slice(0, index).trim(),
          line.slice(index + 1).trim().replace(/^['"]|['"]$/g, ''),
        ];
      }),
  );
}

function syncWebhookSecret(secret) {
  const raw = fs.readFileSync(envPath, 'utf8');
  const line = `STRIPE_WEBHOOK_SECRET=${secret}`;
  const next = /^STRIPE_WEBHOOK_SECRET=.*$/m.test(raw)
    ? raw.replace(/^STRIPE_WEBHOOK_SECRET=.*$/m, line)
    : `${raw.trimEnd()}\n${line}\n`;
  if (next !== raw) {
    fs.writeFileSync(envPath, next);
    console.log('[stripe-listen] signing secret synced to local .env');
  } else {
    console.log('[stripe-listen] local .env already has the active signing secret');
  }
}

const parsed = readEnv();
const secretKey = process.env.STRIPE_SECRET_KEY || parsed.STRIPE_SECRET_KEY;
if (!secretKey) {
  console.error('[stripe-listen] STRIPE_SECRET_KEY is missing from .env');
  process.exit(1);
}
if (!secretKey.startsWith('sk_test_') && !secretKey.startsWith('rk_test_')) {
  console.error('[stripe-listen] refusing to start: local .env STRIPE_SECRET_KEY is not a test-mode key');
  process.exit(1);
}

const events = [
  'checkout.session.completed',
  'checkout.session.async_payment_succeeded',
  'checkout.session.async_payment_failed',
  'checkout.session.expired',
  'payment_intent.payment_failed',
  'charge.refunded',
].join(',');

const forwardTo = process.env.STRIPE_FORWARD_TO || 'http://localhost:5001/api/webhooks/stripe';
const stripeBin = process.env.STRIPE_BIN || 'stripe';

const child = spawn(
  stripeBin,
  ['listen', '--events', events, '--forward-to', forwardTo],
  {
    cwd: root,
    env: { ...process.env, STRIPE_API_KEY: secretKey },
    stdio: ['ignore', 'pipe', 'pipe'],
  },
);

let synced = false;
let preSecretBuffer = '';
let flushTimer;

function redact(value) {
  return value
    .replace(/whsec_[A-Za-z0-9]+/g, 'whsec_[redacted]')
    .replace(/(sk_|rk_)[A-Za-z0-9_]+/g, '[redacted-key]');
}

function output(stream, text) {
  const safe = redact(text);
  if (safe) stream.write(safe);
}

function handleChunk(stream, chunk) {
  const text = chunk.toString();
  if (synced) {
    output(stream, text);
    return;
  }
  preSecretBuffer += text;
  const match = preSecretBuffer.match(/whsec_[A-Za-z0-9]+/);
  if (match) {
    synced = true;
    clearTimeout(flushTimer);
    syncWebhookSecret(match[0]);
    output(stream, preSecretBuffer);
    preSecretBuffer = '';
    return;
  }
  clearTimeout(flushTimer);
  flushTimer = setTimeout(() => {
    if (!synced && preSecretBuffer) {
      output(stream, preSecretBuffer);
      preSecretBuffer = '';
    }
  }, 1500);
}

child.stdout.on('data', (chunk) => handleChunk(process.stdout, chunk));
child.stderr.on('data', (chunk) => handleChunk(process.stderr, chunk));

child.on('exit', (code, signal) => {
  clearTimeout(flushTimer);
  if (preSecretBuffer) {
    output(process.stdout, preSecretBuffer);
    preSecretBuffer = '';
  }
  if (signal) console.error(`[stripe-listen] stripe CLI stopped (${signal})`);
  process.exit(code ?? 0);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    child.kill(signal);
  });
}
