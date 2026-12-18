#!/usr/bin/env node
/**
 * Real-browser verification of the doctor-details booking journey.
 *
 * Requires the local dev API (http://localhost:5001) and frontend
 * (http://localhost:3000) to be running, plus a local Chrome/Chromium binary.
 * Uses Chrome DevTools Protocol with a headless instance — no extra packages.
 *
 * Verifies at least five doctor detail pages render the same Dhaka-time dates
 * and times as the availability API, then performs a real UI booking as a
 * patient and confirms the slot is persisted as BOOKED, hidden from the page,
 * rejected for a second patient, and restored after cancellation.
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import dotenv from 'dotenv';
import { MongoClient } from 'mongodb';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const parsedEnv = dotenv.config({ path: path.join(root, '.env'), quiet: true }).parsed ?? {};
const API = 'http://localhost:5001';
const WEB = 'http://localhost:3000';
const STAMP = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
const CHROME_PATH =
  process.env.CHROME_PATH ??
  [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  ].find((candidate) => fs.existsSync(candidate));

if (!CHROME_PATH) throw new Error('No local Chrome/Chromium binary found. Set CHROME_PATH.');
if (!parsedEnv.MONGODB_URI) throw new Error('MONGODB_URI is required in backend .env');
const mongoUrl = new URL(parsedEnv.MONGODB_URI);
if (!['localhost', '127.0.0.1', '::1'].includes(mongoUrl.hostname)) {
  throw new Error('Browser verification only runs against the local development database.');
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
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

async function apiJson(pathname, options = {}) {
  const res = await fetch(`${API}${pathname}`, {
    ...options,
    headers: {
      Origin: WEB,
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers ?? {}),
    },
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {}
  return { status: res.status, json, text, headers: res.headers };
}

function makeApiClient() {
  const cookies = new Map();
  return async (method, pathname, options = {}) => {
    const headers = { Origin: WEB, ...(options.headers ?? {}) };
    if (options.body !== undefined) headers['Content-Type'] = 'application/json';
    if (cookies.size > 0) {
      headers.Cookie = [...cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
    }
    const res = await fetch(`${API}${pathname}`, {
      method,
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
    for (const raw of res.headers.getSetCookie?.() ?? []) {
      const pair = raw.split(';')[0];
      const idx = pair.indexOf('=');
      if (idx > 0) cookies.set(pair.slice(0, idx), pair.slice(idx + 1));
    }
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {}
    return { status: res.status, json, text };
  };
}

function dhakaParts(value) {
  const date = new Date(value);
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Dhaka',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const get = (type) => parts.find((part) => part.type === type)?.value ?? '00';
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    time: `${get('hour')}:${get('minute')}`,
    dayLabel: date.toLocaleDateString('en-GB', {
      timeZone: 'Asia/Dhaka',
      weekday: 'short',
      day: 'numeric',
      month: 'short',
    }),
  };
}

class Cdp {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 0;
    this.pending = new Map();
    this.events = new Map();
  }

  async connect() {
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });
    this.ws.addEventListener('message', (event) => {
      const message = JSON.parse(event.data);
      if (message.id) {
        const pending = this.pending.get(message.id);
        if (!pending) return;
        this.pending.delete(message.id);
        if (message.error) pending.reject(new Error(message.error.message));
        else pending.resolve(message.result);
        return;
      }
      const handlers = this.events.get(message.method) ?? [];
      for (const handler of handlers) handler(message.params);
    });
  }

  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++this.nextId;
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  on(method, handler) {
    const list = this.events.get(method) ?? [];
    list.push(handler);
    this.events.set(method, list);
  }

  async evaluate(expression) {
    const result = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description ?? 'Page evaluation failed');
    }
    return result.result.value;
  }

  async navigate(url) {
    await this.send('Page.navigate', { url });
    await waitFor(async () => (await this.evaluate('document.readyState')) === 'complete');
  }

  async waitFor(expression, timeout = 20_000) {
    const deadline = Date.now() + timeout;
    let lastError;
    while (Date.now() < deadline) {
      try {
        if (await this.evaluate(expression)) return;
      } catch (error) {
        lastError = error;
      }
      await sleep(200);
    }
    throw new Error(`Timed out waiting for: ${expression}${lastError ? ` (${lastError.message})` : ''}`);
  }

  close() {
    try {
      this.ws.close();
    } catch {}
  }
}

async function waitFor(fn, timeout = 20_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await fn()) return;
    await sleep(200);
  }
  throw new Error('Timed out');
}

let chrome;
let cdp;
let dbClient;
const profileDir = `/private/var/folders/0j/08gkv5bn4fnbs223mgyqv7tc0000gn/T/opencode/caresync-browser-${STAMP}`;

async function main() {
  section('Setup accounts, browser and local servers');
  const health = await apiJson('/api/health');
  check('local API is running', health.status, 200);
  const web = await fetch(`${WEB}/specialists`);
  check('local frontend is running', web.status, 200);

  const patientA = makeApiClient();
  const patientB = makeApiClient();
  const emailA = `browser.avail.a.${STAMP}@example.com`;
  const emailB = `browser.avail.b.${STAMP}@example.com`;
  const signupA = await patientA('POST', '/api/auth/sign-up/email', {
    body: { name: 'Browser Availability A', email: emailA, password: 'Password123', providerType: 'PATIENT' },
  });
  const signupB = await patientB('POST', '/api/auth/sign-up/email', {
    body: { name: 'Browser Availability B', email: emailB, password: 'Password123', providerType: 'PATIENT' },
  });
  check('browser test patient accounts created', [signupA.status, signupB.status], [200, 200]);

  fs.mkdirSync(profileDir, { recursive: true });
  const debugPort = 9333;
  chrome = spawn(
    CHROME_PATH,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-sandbox',
      '--disable-dev-shm-usage',
      `--remote-debugging-port=${debugPort}`,
      `--user-data-dir=${profileDir}`,
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'ignore'] },
  );

  let target;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
      target = list.find((item) => item.type === 'page');
      if (target) break;
    } catch {}
    await sleep(200);
  }
  if (!target) throw new Error('Chrome DevTools page target did not start.');
  cdp = new Cdp(target.webSocketDebuggerUrl);
  await cdp.connect();
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Emulation.setTimezoneOverride', { timezoneId: 'Asia/Dhaka' });

  section('Five doctor details pages render matching dates and times');
  const catalogue = await apiJson('/api/doctors/search?limit=5&page=1');
  check('catalogue returns at least five doctors', catalogue.json?.data?.items?.length, 5);
  const doctors = catalogue.json.data.items;

  for (const doctor of doctors) {
    const detail = await apiJson(`/api/doctors/${doctor._id}`);
    const availability = await apiJson(`/api/slots/doctor/${doctor._id}`);
    const slots = availability.json?.data?.items ?? [];
    const firstDate = dhakaParts(slots[0].startAt).date;
    const firstDaySlots = slots.filter((slot) => dhakaParts(slot.startAt).date === firstDate);
    const expectedTimes = firstDaySlots.map((slot) => dhakaParts(slot.startAt).time);

    await cdp.navigate(`${WEB}/specialists/${doctor._id}`);
    await cdp.waitFor('document.body.innerText.includes("Choose a date")');
    const rendered = await cdp.evaluate(`(() => {
      const buttons = [...document.querySelectorAll('button')];
      const dayButtons = buttons.filter((button) => /slot/.test(button.textContent || ''));
      const timeButtons = buttons
        .map((button) => (button.textContent || '').trim())
        .filter((text) => /^\\d{2}:\\d{2}$/.test(text));
      return {
        heading: document.querySelector('h1')?.textContent?.trim() ?? '',
        firstDay: dayButtons[0]?.textContent?.replace(/\\s+/g, ' ').trim() ?? '',
        times: timeButtons,
        hasEmpty: document.body.innerText.includes('No availability right now'),
        bodyText: document.body.innerText,
      };
    })()`);

    check(`detail page returns doctor ${doctor.name}`, detail.json?.data?.name, doctor.name);
    check(`${doctor.name} page heading matches`, rendered.heading, doctor.name);
    check(`${doctor.name} shows no empty-availability message`, rendered.hasEmpty, false);
    check(
      `${doctor.name} first day label/count matches API`,
      [
        rendered.firstDay.includes(dhakaParts(firstDaySlots[0].startAt).dayLabel),
        rendered.firstDay.includes(`${expectedTimes.length} slot`),
      ],
      [true, true],
    );
    check(`${doctor.name} rendered times match Dhaka API times`, rendered.times, expectedTimes);
    check(
      `${doctor.name} page clearly labels demo profile`,
      [
        detail.json?.data?.isDemoProfile ? rendered.bodyText.includes("DEMO PROFILE") : true,
        detail.json?.data?.isDemoProfile ? rendered.bodyText.includes("not a real practitioner") : true,
      ],
      [true, true],
    );
  }

  await cdp.navigate(`${WEB}/specialists`);
  await cdp.waitFor('document.body.innerText.includes("DEMO PROFILE")');
  const catalogueText = await cdp.evaluate('document.body.innerText');
  check(
    'specialists catalogue cards label demo profiles',
    [catalogueText.includes("DEMO PROFILE"), catalogueText.includes("specialists available")],
    [true, true],
  );

  section('Signed-in patient selects slot and books through the UI');
  await cdp.navigate(`${WEB}/login`);
  await cdp.waitFor('Boolean(document.querySelector("#auth-email"))');
  await cdp.evaluate(`(() => {
    const setValue = (selector, value) => {
      const input = document.querySelector(selector);
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    };
    setValue('#auth-email', ${JSON.stringify(emailA)});
    setValue('#auth-password', 'Password123');
    document.querySelector('form').requestSubmit();
  })()`);
  await cdp.waitFor('location.pathname !== "/login"');

  const bookingDoctor = doctors[0];
  const bookingSlots = (await apiJson(`/api/slots/doctor/${bookingDoctor._id}`)).json.data.items;
  const bookingDate = dhakaParts(bookingSlots[0].startAt).date;
  const bookingDaySlots = bookingSlots.filter((slot) => dhakaParts(slot.startAt).date === bookingDate);
  const chosenSlot = bookingDaySlots[0];
  const chosenTime = dhakaParts(chosenSlot.startAt).time;
  const chosenDayLabel = dhakaParts(chosenSlot.startAt).dayLabel;

  await cdp.navigate(`${WEB}/specialists/${bookingDoctor._id}`);
  await cdp.waitFor('document.body.innerText.includes("Choose a date")');
  await cdp.evaluate(`(() => {
    const button = [...document.querySelectorAll('button')].find((item) => (item.textContent || '').trim() === ${JSON.stringify(chosenTime)});
    button.click();
  })()`);
  await cdp.waitFor(`(() => {
    const button = [...document.querySelectorAll('button')].find((item) => (item.textContent || '').trim() === ${JSON.stringify(chosenTime)});
    return button?.getAttribute('aria-pressed') === 'true';
  })()`);
  check('selected slot is visibly pressed in browser', true, true);

  await cdp.evaluate(`(() => {
    const button = [...document.querySelectorAll('button')].find((item) => (item.textContent || '').trim() === 'Continue');
    if (!button || button.disabled) throw new Error('Continue button unavailable');
    button.click();
  })()`);
  await cdp.waitFor('document.body.innerText.includes("Review your appointment")');
  const reviewText = await cdp.evaluate('document.body.innerText');
  check(
    'review shows selected doctor and time',
    [reviewText.includes(bookingDoctor.name), reviewText.includes(chosenDayLabel), reviewText.includes(chosenTime)],
    [true, true, true],
  );

  await cdp.evaluate(`(() => {
    const button = [...document.querySelectorAll('button')].find((item) => (item.textContent || '').includes('Continue to secure payment'));
    if (!button || button.disabled) throw new Error('Payment continuation unavailable');
    button.click();
  })()`);
  await cdp.waitFor('location.pathname.startsWith("/checkout")', 25_000);
  const checkoutUrl = await cdp.evaluate('location.href');
  check('booking redirects to checkout', checkoutUrl.includes('/checkout?appointmentId='), true);

  dbClient = new MongoClient(parsedEnv.MONGODB_URI);
  await dbClient.connect();
  const db = dbClient.db(mongoUrl.pathname.replace(/^\//, '') || 'caresync');
  const appointment = await db
    .collection('appointments')
    .find({ slotId: chosenSlot._id, patientName: 'Browser Availability A' })
    .sort({ createdAt: -1 })
    .limit(1)
    .next();
  check('appointment persisted with correct slot id and time', [
    Boolean(appointment),
    appointment?.slotId,
    appointment?.scheduledAt?.toISOString?.(),
  ], [true, chosenSlot._id, chosenSlot.startAt]);
  const bookedSlot = await db.collection('slots').findOne({ _id: chosenSlot._id });
  check('slot is now BOOKED in database', bookedSlot?.status, 'BOOKED');

  await cdp.navigate(`${WEB}/specialists/${bookingDoctor._id}`);
  await cdp.waitFor('document.body.innerText.includes("Choose a date")');
  const afterBookingTimes = await cdp.evaluate(`[...document.querySelectorAll('button')]
    .map((button) => (button.textContent || '').trim())
    .filter((text) => /^\\d{2}:\\d{2}$/.test(text))`);
  check(
    'booked slot time is no longer rendered on doctor page',
    [afterBookingTimes.length, afterBookingTimes.includes(chosenTime)],
    [bookingDaySlots.length - 1, false],
  );

  const conflict = await patientB('POST', '/api/appointments', { body: { slotId: chosenSlot._id } });
  check('second patient cannot book the same slot', conflict.status, 409);

  const myAppointments = await patientA('GET', '/api/appointments?scope=upcoming&limit=20');
  const found = myAppointments.json?.data?.items?.find((item) => item.slotId === chosenSlot._id);
  const cancel = await patientA('POST', `/api/appointments/${found?._id}/cancel`, {
    body: { reason: 'Browser verification cleanup' },
  });
  check('browser-created appointment cancelled cleanly', cancel.status, 200);
  const restored = (await apiJson(`/api/slots/doctor/${bookingDoctor._id}`)).json.data.items;
  check(
    'cancelled slot returns to public availability',
    restored.some((slot) => slot._id === chosenSlot._id),
    true,
  );

  console.log('\n================================');
  console.log(` PASSED: ${passed}    FAILED: ${failed}`);
  console.log('================================');
  if (failed > 0) process.exitCode = 1;
}

try {
  await main();
} catch (error) {
  console.error('VERIFY AVAILABILITY BROWSER ERROR:', error);
  process.exitCode = 1;
} finally {
  cdp?.close();
  if (chrome && chrome.exitCode === null) chrome.kill('SIGTERM');
  await dbClient?.close().catch(() => undefined);
  await sleep(300);
  fs.rmSync(profileDir, { recursive: true, force: true });
}
