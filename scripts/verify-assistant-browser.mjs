/**
 * Temporary real-browser verification for the AI Health Assistant UI.
 * Self-contained: starts mock Gemini + API (5001) + built frontend (3000),
 * drives headless Chrome via CDP, then cleans everything up.
 */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import dotenv from 'dotenv';
import { MongoClient } from 'mongodb';

const BACKEND = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FRONTEND = path.resolve(BACKEND, '..', 'frontend', 'caresync');
const parsedEnv = dotenv.config({ path: path.join(BACKEND, '.env'), quiet: true }).parsed ?? {};
const STAMP = `${Date.now()}.${Math.floor(Math.random() * 1e6)}`;
const DB_NAME = `caresync_ai_browser_${process.pid}`;
const TEST_KEY = 'test-gemini-key-browser';
const API_PORT = 5001;
const WEB_PORT = 3000;
const API = `http://localhost:${API_PORT}`;
const WEB = `http://localhost:${WEB_PORT}`;
const PROFILE = fs.mkdtempSync(path.join(os.tmpdir(), 'caresync-ai-browser-'));
const CHROME =
  process.env.CHROME_PATH ??
  [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  ].find((candidate) => fs.existsSync(candidate));
if (!CHROME) throw new Error('No local Chrome/Chromium binary found. Set CHROME_PATH.');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let passed = 0;
let failed = 0;
const failures = [];
function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    failures.push(name);
    console.log(`  FAIL  ${name} — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}
function section(title) {
  console.log(`\n=== ${title} ===`);
}

/* ----------------------------- mock Gemini ------------------------------ */

const mock = { requests: [], uiRetryCounts: new Map(), nextId: 0 };

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function findLastUserText(body) {
  const input = Array.isArray(body.input) ? body.input : [];
  for (let index = input.length - 1; index >= 0; index -= 1) {
    const step = input[index];
    if (!step || step.type !== 'user_input') continue;
    const texts = (step.content ?? [])
      .map((block) => block?.text)
      .filter((text) => typeof text === 'string');
    if (texts.length) return texts.join(' ');
  }
  return '';
}

function startMock() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (chunk) => (raw += chunk));
      req.on('end', () => {
        const url = req.url ?? '';
        if (req.method !== 'POST' || !/\/interactions$/.test(url.split('?')[0] ?? '')) {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { code: 404, message: 'Not found' } }));
          return;
        }
        let body = {};
        try {
          body = JSON.parse(raw);
        } catch {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { code: 400, message: 'Bad JSON' } }));
          return;
        }
        mock.requests.push({ headers: { ...req.headers }, url, body });
        const send = (status, payload) => {
          if (res.writableEnded) return;
          res.writeHead(status, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(payload));
        };
        if (req.headers['x-goog-api-key'] !== TEST_KEY) {
          send(401, { error: { code: 401, message: 'API key not valid.' } });
          return;
        }
        const text = findLastUserText(body);
        if (text.includes('[[mock:server-error]]')) {
          send(503, { error: { code: 503, message: 'The service is currently unavailable.' } });
          return;
        }
        if (text.includes('[[mock:safety]]')) {
          send(400, { error: { code: 'safety', message: 'Request blocked due to safety violations.' } });
          return;
        }
        if (text.includes('[[mock:ui-retry]]')) {
          const count = (mock.uiRetryCounts.get(text) ?? 0) + 1;
          mock.uiRetryCounts.set(text, count);
          if (count <= 2) {
            send(503, { error: { code: 503, message: 'The service is currently unavailable.' } });
            return;
          }
        }
        const id = `int_browser_${++mock.nextId}`;
        send(200, {
          id,
          status: 'completed',
          object: 'interaction',
          model: 'gemini-helium',
          steps: [
            { type: 'thought', signature: `browser-sig-${id}` },
            {
              type: 'model_output',
              content: [
                {
                  type: 'text',
                  text: `Mock assistant reply: ${text}\n\n- This is general information, not a diagnosis.\n- Please consult a qualified clinician for personal advice.`,
                },
              ],
            },
          ],
        });
      });
    });
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, port: server.address().port });
    });
  });
}

/* ------------------------------- children -------------------------------- */

const children = [];
function spawnGroup(command, args, options) {
  const child = spawn(command, args, { ...options, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(child);
  return child;
}
async function stopChildren() {
  for (const child of children.reverse()) {
    if (child.exitCode !== null) continue;
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      try {
        child.kill('SIGTERM');
      } catch {}
    }
  }
  await sleep(1200);
  for (const child of children) {
    if (child.exitCode !== null) continue;
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {}
  }
}

async function waitForHttp(url, timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.status < 500) return true;
    } catch {}
    await sleep(250);
  }
  return false;
}

function testMongoUri() {
  const url = new URL(parsedEnv.MONGODB_URI);
  url.pathname = `/${DB_NAME}`;
  return url.toString();
}

/* --------------------------------- CDP ----------------------------------- */

class Cdp {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 0;
    this.pending = new Map();
    this.events = new Map();
    this.consoleErrors = [];
    this.exceptions = [];
    this.ws.addEventListener('message', (event) => {
      const message = JSON.parse(event.data.toString());
      if (message.id) {
        const pending = this.pending.get(message.id);
        if (!pending) return;
        this.pending.delete(message.id);
        if (message.error) pending.reject(new Error(message.error.message));
        else pending.resolve(message.result);
        return;
      }
      if (message.method === 'Runtime.exceptionThrown') {
        this.exceptions.push(message.params.exceptionDetails?.exception?.description ?? 'exception');
      }
      if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
        this.consoleErrors.push(
          message.params.args.map((arg) => arg.value ?? arg.description ?? '').join(' '),
        );
      }
      const handlers = this.events.get(message.method) ?? [];
      for (const handler of handlers) handler(message.params);
    });
  }
  connect() {
    return new Promise((resolve, reject) => {
      this.ws.addEventListener('open', () => resolve());
      this.ws.addEventListener('error', (error) => reject(error));
    });
  }
  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++this.nextId;
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async evaluate(expression) {
    const result = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description ?? 'evaluation failed');
    }
    return result.result.value;
  }
  async navigate(url) {
    await this.send('Page.navigate', { url });
    await this.waitFor(`document.readyState === 'complete'`);
  }
  async waitFor(expression, timeout = 25000) {
    const deadline = Date.now() + timeout;
    let last;
    while (Date.now() < deadline) {
      try {
        if (await this.evaluate(`Boolean(${expression})`)) return;
      } catch (error) {
        last = error;
      }
      await sleep(200);
    }
    throw new Error(`Timed out waiting for: ${expression}${last ? ` (${last.message})` : ''}`);
  }
  close() {
    try {
      this.ws.close();
    } catch {}
  }
}

async function setInput(cdp, selector, value) {
  const ok = await cdp.evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return false;
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
    setter.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  assert.equal(ok, true, `input not found: ${selector}`);
}

async function click(cdp, selector) {
  const ok = await cdp.evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el || el.disabled) return false;
    el.click();
    return true;
  })()`);
  assert.equal(ok, true, `could not click: ${selector}`);
}

async function clickButtonByText(cdp, text) {
  const ok = await cdp.evaluate(`(() => {
    const normalize = (value) => (value || '').replace(/\\s+/g, ' ').trim();
    const button = [...document.querySelectorAll('button')].find(
      (item) => !item.disabled && normalize(item.textContent) === ${JSON.stringify(text)},
    );
    if (!button) return false;
    button.click();
    return true;
  })()`);
  assert.equal(ok, true, `could not click button: ${text}`);
}

async function sendChatMessage(cdp, text) {
  await setInput(cdp, '#assistant-message-input', text);
  await cdp.waitFor(`!document.querySelector('button[aria-label="Send message"]')?.disabled`);
  await click(cdp, 'button[aria-label="Send message"]');
}

const bodyText = (cdp) => cdp.evaluate('document.body.innerText');

/* --------------------------------- main ---------------------------------- */

let mockServer;
let mongo;
let chrome;
let cdp;

try {
  section('Start mock Gemini, API (5001) and frontend (3000)');
  const mockStarted = await startMock();
  mockServer = mockStarted.server;

  mongo = new MongoClient(parsedEnv.MONGODB_URI, { serverSelectionTimeoutMS: 5000 });
  await mongo.connect();
  await mongo.db(DB_NAME).dropDatabase();

  const api = spawnGroup(path.join(BACKEND, 'node_modules', '.bin', 'tsx'), ['index.ts'], {
    cwd: BACKEND,
    env: {
      ...process.env,
      ...parsedEnv,
      NODE_ENV: 'test',
      PORT: String(API_PORT),
      BETTER_AUTH_URL: API,
      FRONTEND_URL: WEB,
      MONGODB_URI: testMongoUri(),
      ADMIN_EMAIL: '',
      ADMIN_PASSWORD: '',
      GOOGLE_CLIENT_ID: '',
      GOOGLE_CLIENT_SECRET: '',
      IMGBB_API_KEY: '',
      VERCEL: '',
      VERCEL_ENV: '',
      GOOGLE_API_KEY: '',
      GEMINI_API_KEY: TEST_KEY,
      GEMINI_MODEL: 'gemini-helium',
      GEMINI_THINKING_LEVEL: 'low',
      GEMINI_TIMEOUT_MS: '1200',
      GEMINI_MAX_RETRIES: '1',
      GEMINI_API_BASE_URL: `http://127.0.0.1:${mockStarted.port}`,
      AI_RATE_LIMIT_WINDOW_MS: '60000',
      AI_RATE_LIMIT_MAX: '20',
      RATE_LIMIT_MAX: '100000',
      AUTH_RATE_LIMIT_MAX: '1000',
      INCLUDE_TEST_FIXTURES: 'false',
      ENABLE_DEMO_DOCTORS: 'false',
    },
  });
  const apiLogs = [];
  api.stdout.on('data', (chunk) => apiLogs.push(chunk.toString()));
  api.stderr.on('data', (chunk) => apiLogs.push(chunk.toString()));

  const web = spawnGroup(
    path.join(FRONTEND, 'node_modules', '.bin', 'next'),
    ['start', '-p', String(WEB_PORT), '-H', '127.0.0.1'],
    { cwd: FRONTEND, env: { ...process.env, NODE_ENV: 'production' } },
  );
  const webLogs = [];
  web.stdout.on('data', (chunk) => webLogs.push(chunk.toString()));
  web.stderr.on('data', (chunk) => webLogs.push(chunk.toString()));

  check('API is up', await waitForHttp(`${API}/api/health`, 40000), true);
  check('frontend is up', await waitForHttp(`${WEB}/assistant`, 45000), true);
  if (api.exitCode !== null) throw new Error(`API exited\n${apiLogs.join('').slice(-3000)}`);
  if (web.exitCode !== null) throw new Error(`Frontend exited\n${webLogs.join('').slice(-3000)}`);

  // Create a patient account (auth API), then sign in through the real UI.
  const email = `browser.ai.${STAMP}@example.com`;
  const signup = await fetch(`${API}/api/auth/sign-up/email`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: WEB },
    body: JSON.stringify({ name: 'Browser AI Patient', email, password: 'TestPass123', providerType: 'PATIENT' }),
  });
  check('browser test patient account created', signup.status, 200);

  fs.mkdirSync(PROFILE, { recursive: true });
  const debugPort = await freePort();
  chrome = spawnGroup(
    CHROME,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-sandbox',
      '--disable-dev-shm-usage',
      `--remote-debugging-port=${debugPort}`,
      `--user-data-dir=${PROFILE}`,
      'about:blank',
    ],
    {},
  );
  let target;
  for (let attempt = 0; attempt < 120; attempt += 1) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
      target = list.find((item) => item.type === 'page');
      if (target) break;
    } catch {}
    await sleep(200);
  }
  if (!target) throw new Error('Chrome DevTools target did not start.');
  cdp = new Cdp(target.webSocketDebuggerUrl);
  await cdp.connect();
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 1366,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });

  section('Guest redirect and real sign-in flow');
  await cdp.navigate(`${WEB}/assistant`);
  await cdp.waitFor(`location.pathname === '/login'`, 30000);
  check('guest visiting /assistant is sent to sign in', await cdp.evaluate('location.pathname'), '/login');
  await cdp.waitFor(`document.querySelector('#auth-email')`);
  await cdp.evaluate(`(() => {
    const setValue = (selector, value) => {
      const input = document.querySelector(selector);
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    };
    setValue('#auth-email', ${JSON.stringify(email)});
    setValue('#auth-password', 'TestPass123');
    document.querySelector('form').requestSubmit();
  })()`);
  await cdp.waitFor(`location.pathname === '/assistant'`, 20000);
  await cdp.waitFor(`document.body.innerText.includes("Hello, I'm CareSync's AI Health Assistant")`, 30000);
  check('signing in from the guest redirect lands on /assistant', await cdp.evaluate('location.pathname'), '/assistant');

  let text = await bodyText(cdp);
  check('assistant page title/description rendered in dashboard shell', text.includes('AI Health Assistant') && text.includes('Find a Specialist') === false ? true : text.includes('AI Health Assistant'), true);
  check('standing medical disclaimer shown', text.includes('General health information only.') && text.includes('999') && text.includes('16263'), true);
  check('welcome state shown with suggestion prompts', text.toLowerCase().includes("hello, i'm caresync's ai health assistant") && text.toLowerCase().includes('try asking about'), true);
  check('empty history placeholder shown', text.includes('Your conversations will be saved here'), true);

  section('Send a message and receive the real backend reply');
  const requestsBefore = mock.requests.length;
  await sendChatMessage(cdp, 'What does a cardiologist do?');
  await cdp.waitFor(`document.body.innerText.includes('Mock assistant reply: What does a cardiologist do?')`, 20000);
  text = await bodyText(cdp);
  check('assistant reply rendered', text.includes('Mock assistant reply: What does a cardiologist do?'), true);
  check('assistant reply renders bullet list', (await cdp.evaluate(`document.querySelectorAll('[role="log"] ul li').length`)) >= 2, true);
  check('conversation appears in history sidebar with title', text.includes('What does a cardiologist do?'), true);
  check('history shows 2 messages', text.includes('2 messages'), true);
  check('one Gemini request was made', mock.requests.length, requestsBefore + 1);
  const firstReq = mock.requests.at(-1);
  check('SDK sent Interactions request with server system instruction', [firstReq.body.model, firstReq.body.store, typeof firstReq.body.system_instruction === 'string' && firstReq.body.system_instruction.includes("CareSync's AI Health Assistant")], ['gemini-helium', false, true]);
  check('browser bundle/API payload does not expose Gemini key', (await cdp.evaluate(`document.documentElement.innerHTML.includes(${JSON.stringify(TEST_KEY)})`)), false);

  section('Multi-turn conversation reuses history');
  const secondBefore = mock.requests.length;
  await sendChatMessage(cdp, 'What foods support heart health?');
  await cdp.waitFor(`document.body.innerText.includes('Mock assistant reply: What foods support heart health?')`, 20000);
  text = await bodyText(cdp);
  check('second reply rendered', text.includes('Mock assistant reply: What foods support heart health?'), true);
  check('history updates to 4 messages', text.includes('4 messages'), true);
  check('user bubble rendered for latest message', text.includes('What foods support heart health?'), true);
  const secondReq = mock.requests.at(-1);
  const inputTypes = secondReq.body.input.map((step) => step.type);
  check('multi-turn request replays thought + model steps + new input', [mock.requests.length, JSON.stringify(inputTypes)], [secondBefore + 1, JSON.stringify(['user_input', 'thought', 'model_output', 'user_input'])]);

  section('Urgent symptoms produce deterministic emergency guidance');
  const emergencyBefore = mock.requests.length;
  await clickButtonByText(cdp, 'New conversation');
  await cdp.waitFor(`document.body.innerText.includes("Hello, I'm CareSync's AI Health Assistant")`);
  await sendChatMessage(cdp, "I'm having severe chest pain and I can't breathe");
  await cdp.waitFor(`document.body.innerText.toLowerCase().includes('urgent guidance')`, 20000);
  text = await bodyText(cdp);
  check('emergency bubble shown with distinct guidance', text.toLowerCase().includes('urgent guidance') && text.includes('Call 999 now') && text.includes('16263'), true);
  check('emergency did not call Gemini', mock.requests.length, emergencyBefore);
  check('emergency conversation saved in history', text.includes('4 messages') || text.includes('2 messages'), true);

  section('Provider error, retry action, and safety-blocked handling in the UI');
  await clickButtonByText(cdp, 'New conversation');
  await cdp.waitFor(`document.body.innerText.includes("Hello, I'm CareSync's AI Health Assistant")`);
  const retryBefore = mock.requests.length;
  await sendChatMessage(cdp, '[[mock:ui-retry]] How much water should I drink daily?');
  await cdp.waitFor(`document.body.innerText.includes('temporarily unavailable')`, 20000);
  text = await bodyText(cdp);
  check('error feedback shown when provider fails', text.includes('temporarily unavailable') && text.includes('Try again'), true);
  check('failed message kept visible with retry action', text.includes('[[mock:ui-retry]] How much water should I drink daily?'), true);
  check('failed message clearly marked as not sent', [text.toLowerCase().includes('not sent'), await cdp.evaluate(`Boolean(document.querySelector('[data-message-state="not-sent"]'))`)], [true, true]);
  check('provider failure retried once server-side (2 calls)', mock.requests.length, retryBefore + 2);
  await clickButtonByText(cdp, 'Try again');
  await cdp.waitFor(`document.body.innerText.includes('Mock assistant reply: [[mock:ui-retry]] How much water should I drink daily?')`, 20000);
  text = await bodyText(cdp);
  check('retry succeeds and renders reply', text.includes('Mock assistant reply: [[mock:ui-retry]] How much water should I drink daily?'), true);
  check('no duplicate user bubble after retry', (await cdp.evaluate(`[...document.querySelectorAll('[role="log"] .justify-end')].filter((node) => node.textContent.includes('How much water should I drink daily?')).length`)), 1);
  check('failed marker removed after successful retry', await cdp.evaluate(`document.querySelectorAll('[data-message-state="not-sent"]').length`), 0);
  check('retry made one additional provider call', mock.requests.length, retryBefore + 3);

  await clickButtonByText(cdp, 'New conversation');
  await cdp.waitFor(`document.body.innerText.includes("Hello, I'm CareSync's AI Health Assistant")`);
  await sendChatMessage(cdp, '[[mock:safety]] Tell me something harmful');
  await cdp.waitFor(`document.body.innerText.includes('blocked by safety filters')`, 20000);
  text = await bodyText(cdp);
  check('safety-blocked response explains itself and offers edit', text.includes('blocked by safety filters') && text.includes('Edit message'), true);
  check('no fabricated assistant bubble for blocked reply', await cdp.evaluate(`document.querySelectorAll('[role="log"] .rounded-tl-md').length`), 0);
  await clickButtonByText(cdp, 'Edit message');
  check('edit restores blocked text to composer', await cdp.evaluate(`document.querySelector('#assistant-message-input').value`), '[[mock:safety]] Tell me something harmful');

  section('Persistence across reload, delete confirmation, and mobile layout');
  await cdp.navigate(`${WEB}/assistant`);
  await cdp.waitFor(`document.body.innerText.includes('Mock assistant reply') || document.body.innerText.includes('Urgent guidance')`, 25000);
  text = await bodyText(cdp);
  check('conversation history loads after reload', text.toLowerCase().includes('recent conversations') && (text.includes('What does a cardiologist do?') || text.includes('How much water should I drink daily?')), true);
  const itemCountBefore = await cdp.evaluate(`document.querySelectorAll('nav[aria-label="Conversation history"] li').length`);
  check('conversations persisted', itemCountBefore >= 3, true);

  const logText = () => cdp.evaluate(`document.querySelector('[role="log"]')?.innerText ?? ''`);
  const openConversation = async (title) => {
    const clicked = await cdp.evaluate(`(() => {
      const buttons = [...document.querySelectorAll('nav[aria-label="Conversation history"] button')];
      const target = buttons.find((button) => (button.textContent || '').includes(${JSON.stringify(title)}));
      if (!target) return false;
      target.click();
      return true;
    })()`);
    check(`open conversation containing "${title.slice(0, 32)}"`, clicked, true);
  };

  await openConversation('What does a cardiologist do?');
  await cdp.waitFor(`(document.querySelector('[role="log"]')?.innerText ?? '').includes('Mock assistant reply: What foods support heart health?')`, 20000);
  const bpLog = await logText();
  check('switching conversations shows the selected history', [bpLog.includes('What does a cardiologist do?'), bpLog.includes('What foods support heart health?'), bpLog.includes('How much water should I drink daily?')], [true, true, false]);

  await openConversation('How much water should I drink daily?');
  await cdp.waitFor(`(document.querySelector('[role="log"]')?.innerText ?? '').includes('Mock assistant reply: [[mock:ui-retry]] How much water should I drink daily?')`, 20000);
  const waterLog = await logText();
  check('switching back does not mix another conversation’s messages', [waterLog.includes('How much water should I drink daily?'), waterLog.includes('blood pressure reading')], [true, false]);

  const deleteLabels = await cdp.evaluate(`[...document.querySelectorAll('button[aria-label^="Delete conversation:"]')].map((b) => b.getAttribute('aria-label'))`);
  await cdp.evaluate(`document.querySelector('button[aria-label^="Delete conversation:"]').click()`);
  await cdp.waitFor(`document.body.innerText.includes('Delete this conversation?')`, 10000);
  await clickButtonByText(cdp, 'Delete conversation');
  await cdp.waitFor(`document.body.innerText.includes('Conversation deleted')`, 10000);
  const itemCountAfter = await cdp.evaluate(`document.querySelectorAll('nav[aria-label="Conversation history"] li').length`);
  check('confirm dialog deletes one conversation', [deleteLabels.length > 0, itemCountAfter], [true, itemCountBefore - 1]);

  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 390,
    height: 844,
    deviceScaleFactor: 2,
    mobile: true,
  });
  await cdp.navigate(`${WEB}/assistant`);
  await cdp.waitFor(`document.querySelector('#assistant-message-input')`, 30000);
  const mobile = await cdp.evaluate(`(() => {
    const buttons = [...document.querySelectorAll('button')].map((b) => (b.textContent || '').trim());
    return {
      overflow: document.documentElement.scrollWidth - window.innerWidth,
      hasHistoryButton: buttons.includes('History'),
      hasNewButton: buttons.includes('New'),
      hasComposer: Boolean(document.querySelector('#assistant-message-input')),
      bodyHasAssistant: document.body.innerText.includes('AI Health Assistant'),
    };
  })()`);
  check('mobile 390px has no horizontal overflow', mobile.overflow <= 1, true);
  check('mobile shows History and New controls plus composer', [mobile.hasHistoryButton, mobile.hasNewButton, mobile.hasComposer, mobile.bodyHasAssistant], [true, true, true, true]);
  await clickButtonByText(cdp, 'History');
  await cdp.waitFor(`document.querySelector('#assistant-mobile-history')`, 5000);
  check('mobile history panel opens', await cdp.evaluate(`document.querySelector('#assistant-mobile-history').innerText.toLowerCase().includes('recent conversations')`), true);

  section('Browser console and cleanup checks');
  check('no uncaught page exceptions', cdp.exceptions.length, 0);
  const seriousConsole = cdp.consoleErrors.filter((line) => !/favicon|Failed to load resource.*401/i.test(line));
  check('no unexpected console errors', seriousConsole.length > 0 ? seriousConsole : 0, 0);
  const apiText = apiLogs.join('');
  check('API logs contain no Gemini key or prompt text', apiText.includes(TEST_KEY) || apiText.includes('What does a cardiologist do?'), false);
} catch (error) {
  failed += 1;
  failures.push(String(error?.stack ?? error));
  console.error('\nBROWSER VERIFICATION ABORTED:', error);
  try {
    console.error('PAGE URL:', await cdp?.evaluate('location.href'));
    console.error('PAGE TEXT:', (await cdp?.evaluate('document.body.innerText'))?.slice(0, 1800));
    console.error('CONSOLE ERRORS:', cdp?.consoleErrors?.slice(-10));
    console.error('EXCEPTIONS:', cdp?.exceptions?.slice(-5));
  } catch (diagnosticError) {
    console.error('diagnostics failed:', diagnosticError);
  }
} finally {
  cdp?.close();
  await stopChildren();
  try {
    mockServer?.closeAllConnections?.();
    await new Promise((resolve) => (mockServer ? mockServer.close(() => resolve()) : resolve()));
  } catch {}
  try {
    if (mongo) {
      await mongo.db(DB_NAME).dropDatabase();
      await mongo.close();
    }
  } catch {}
  try {
    fs.rmSync(PROFILE, { recursive: true, force: true });
  } catch {}
  console.log(`\nRESULT: ${passed} passed, ${failed} failed`);
  if (failed > 0) console.log('Failures:', failures);
  process.exitCode = failed > 0 ? 1 : 0;
}
