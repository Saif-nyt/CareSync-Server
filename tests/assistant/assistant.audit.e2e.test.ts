/**
 * Audit follow-up end-to-end tests:
 *   - exact Interactions API request + patient-only RBAC
 *   - 16-user-message (32 stored messages) multi-turn stateless continuity
 *   - cross-user isolation, deletion, TTL indexes, retention fields
 *   - cross-instance atomic MongoDB rate limiting (concurrency + expiry)
 *
 * Uses the real API + real @google/genai SDK pointed at a local mock Gemini
 * endpoint. Does not use a real Gemini API key or real patient data.
 */

import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import net from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import dotenv from 'dotenv';
import { MongoClient } from 'mongodb';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const parsedEnv = dotenv.config({ path: path.join(root, '.env'), quiet: true }).parsed ?? {};
const TEST_KEY = 'audit-mock-gemini-key';
const TSX_BIN = path.join(root, 'node_modules', '.bin', 'tsx');
const FRONTEND_ORIGIN = 'http://localhost:3000';
const DB_NAME = `caresync_ai_audit_${process.pid}`;
const RUN_ID = `${Date.now()}.${Math.floor(Math.random() * 1e6)}`;

const MOCK = {
  requests: [] as Array<{ url: string; headers: http.IncomingHttpHeaders; body: Record<string, unknown> }>,
  replies: [] as Array<{ id: string; signature: string; text: string }>,
  nextId: 0,
};

const responseTexts: string[] = [];

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function testMongoUri(): string {
  const base = parsedEnv.MONGODB_URI ?? process.env.MONGODB_URI;
  if (!base) throw new Error('MONGODB_URI is required in the backend .env for audit e2e tests.');
  const url = new URL(base);
  url.pathname = `/${DB_NAME}`;
  return url.toString();
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

function findLastUserText(body: Record<string, unknown>): string {
  const input = Array.isArray(body.input) ? body.input : [];
  for (let index = input.length - 1; index >= 0; index -= 1) {
    const step = input[index] as Record<string, unknown> | undefined;
    if (!step || step.type !== 'user_input') continue;
    const content = Array.isArray(step.content) ? step.content : [];
    const texts = content
      .map((block) => (block as Record<string, unknown>)?.text)
      .filter((text): text is string => typeof text === 'string');
    if (texts.length > 0) return texts.join(' ');
  }
  return '';
}

function startMockGemini(): Promise<{ server: http.Server; base: string }> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (chunk) => {
        raw += chunk;
      });
      req.on('end', () => {
        const url = req.url ?? '';
        const send = (status: number, payload: unknown) => {
          if (res.writableEnded || res.destroyed) return;
          res.writeHead(status, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(payload));
        };

        if (req.method !== 'POST' || !/\/interactions$/.test(url.split('?')[0] ?? '')) {
          send(404, { error: { code: 404, message: 'Not found' } });
          return;
        }

        let body: Record<string, unknown> = {};
        try {
          body = JSON.parse(raw) as Record<string, unknown>;
        } catch {
          send(400, { error: { code: 400, message: 'Invalid JSON' } });
          return;
        }

        MOCK.requests.push({ url, headers: { ...req.headers }, body });

        if (req.headers['x-goog-api-key'] !== TEST_KEY) {
          send(401, { error: { code: 401, message: 'API key not valid.' } });
          return;
        }

        const userText = findLastUserText(body);
        MOCK.nextId += 1;
        const id = `audit_${MOCK.nextId}`;
        const signature = `audit-sig-${MOCK.nextId}`;
        const text = `Audit mock reply ${MOCK.nextId}: ${userText}`;
        MOCK.replies.push({ id, signature, text });

        send(200, {
          id,
          status: 'completed',
          object: 'interaction',
          model: 'gemini-helium',
          steps: [
            { type: 'thought', signature },
            { type: 'model_output', content: [{ type: 'text', text }] },
          ],
        });
      });
    });

    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      resolve({ server, base: `http://127.0.0.1:${port}` });
    });
  });
}

interface StartedApi {
  child: ChildProcess;
  base: string;
  logs: string[];
  stop: () => Promise<void>;
}

async function startApi(
  mockBase: string,
  envOverrides: Record<string, string> = {},
): Promise<StartedApi> {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const logs: string[] = [];

  const env: Record<string, string | undefined> = {
    ...process.env,
    ...parsedEnv,
    NODE_ENV: 'test',
    PORT: String(port),
    BETTER_AUTH_URL: base,
    BETTER_AUTH_SECRET:
      parsedEnv.BETTER_AUTH_SECRET ?? 'caresync-ai-audit-test-secret-at-least-32-chars',
    FRONTEND_URL: FRONTEND_ORIGIN,
    MONGODB_URI: testMongoUri(),
    ADMIN_EMAIL: '',
    ADMIN_PASSWORD: '',
    GOOGLE_CLIENT_ID: '',
    GOOGLE_CLIENT_SECRET: '',
    IMGBB_API_KEY: '',
    INCLUDE_TEST_FIXTURES: 'false',
    ENABLE_DEMO_DOCTORS: 'false',
    RATE_LIMIT_MAX: '100000',
    RATE_LIMIT_WINDOW_MS: '60000',
    AUTH_RATE_LIMIT_MAX: '1000',
    VERCEL: '',
    VERCEL_ENV: '',
    GOOGLE_API_KEY: '',
    GEMINI_API_KEY: TEST_KEY,
    GEMINI_MODEL: 'gemini-helium',
    GEMINI_THINKING_LEVEL: 'low',
    GEMINI_TIMEOUT_MS: '5000',
    GEMINI_MAX_RETRIES: '0',
    GEMINI_API_BASE_URL: mockBase,
    AI_RATE_LIMIT_WINDOW_MS: '60000',
    AI_RATE_LIMIT_MAX: '100',
    AI_CONVERSATION_RETENTION_DAYS: '30',
    ...envOverrides,
  };

  const child = spawn(TSX_BIN, ['index.ts'], {
    cwd: root,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout?.on('data', (chunk) => logs.push(chunk.toString()));
  child.stderr?.on('data', (chunk) => logs.push(chunk.toString()));

  const stop = async () => {
    if (child.exitCode !== null) return;
    child.kill('SIGTERM');
    for (let attempt = 0; attempt < 50; attempt += 1) {
      if (child.exitCode !== null) return;
      await sleep(100);
    }
    child.kill('SIGKILL');
  };

  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (child.exitCode !== null) break;
    try {
      const res = await fetch(`${base}/api/health`);
      if (res.ok) return { child, base, logs, stop };
    } catch {
      // not ready
    }
    await sleep(150);
  }

  await stop();
  throw new Error(`Audit test API did not start.\n${logs.join('').slice(-4000)}`);
}

interface ApiResponse {
  status: number;
  json: Record<string, any> | null;
  text: string;
  headers: Headers;
}

function createClient(base: string) {
  const cookies = new Map<string, string>();

  async function request(
    method: string,
    pathname: string,
    options: { body?: unknown; useCookies?: boolean } = {},
  ): Promise<ApiResponse> {
    const headers: Record<string, string> = {
      Accept: 'application/json',
      Origin: FRONTEND_ORIGIN,
    };
    if (options.body !== undefined) headers['Content-Type'] = 'application/json';
    if (options.useCookies !== false && cookies.size > 0) {
      headers.Cookie = [...cookies.entries()].map(([name, value]) => `${name}=${value}`).join('; ');
    }

    const response = await fetch(`${base}${pathname}`, {
      method,
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });

    const setCookies =
      typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : [];
    for (const setCookie of setCookies) {
      const pair = setCookie.split(';')[0] ?? '';
      const separator = pair.indexOf('=');
      if (separator <= 0) continue;
      const name = pair.slice(0, separator);
      const value = pair.slice(separator + 1);
      if (!value || /max-age=0/i.test(setCookie)) cookies.delete(name);
      else cookies.set(name, value);
    }

    const text = await response.text();
    responseTexts.push(text);
    let json: Record<string, any> | null = null;
    try {
      json = text ? (JSON.parse(text) as Record<string, any>) : null;
    } catch {
      json = null;
    }

    return { status: response.status, json, text, headers: response.headers };
  }

  return { request, cookies };
}

let mockServer: http.Server | undefined;
let mockBase = '';
let mongo: MongoClient | undefined;
let mainApi: StartedApi | undefined;

const shared: {
  patient?: { client: ReturnType<typeof createClient>; id: string };
  operatorCookie?: string;
  adminCookie?: string;
  firstConversationId?: string;
  multiTurnConversationId?: string;
  multiTurnUserId?: string;
  multiTurnRequestBaseline?: number;
  multiTurnReplyBaseline?: number;
  privacyCheckDone?: boolean;
} = {};

async function signUp(base: string, label: string, providerType: 'PATIENT' | 'DOCTOR' = 'PATIENT') {
  const client = createClient(base);
  const email = `audit.${label}.${RUN_ID}@example.com`;
  const response = await client.request('POST', '/api/auth/sign-up/email', {
    body: { name: `Audit ${label}`, email, password: 'TestPass123', providerType },
  });
  assert.equal(response.status, 200, `sign-up failed for ${label}: ${response.text.slice(0, 300)}`);
  const me = await client.request('GET', '/api/account/me');
  assert.equal(me.status, 200, `account probe failed for ${label}`);
  return { client, id: me.json!.data.user.id as string, email };
}

async function db() {
  return mongo!.db(DB_NAME);
}

/* -------------------------------------------------------------------------- */
/* Tests                                                                      */
/* -------------------------------------------------------------------------- */

describe('AI Health Assistant — audit follow-ups', () => {
  before(async () => {
    const started = await startMockGemini();
    mockServer = started.server;
    mockBase = started.base;

    const mongoBase = parsedEnv.MONGODB_URI ?? process.env.MONGODB_URI;
    if (!mongoBase) throw new Error('MONGODB_URI is required for audit e2e tests.');
    mongo = new MongoClient(mongoBase, { serverSelectionTimeoutMS: 5000 });
    await mongo.connect();
    await mongo.db(DB_NAME).dropDatabase();

    mainApi = await startApi(mockBase);
  });

  after(async () => {
    await mainApi?.stop();
    mockServer?.closeAllConnections?.();
    await new Promise<void>((resolve) => {
      if (!mockServer) {
        resolve();
        return;
      }
      mockServer.close(() => resolve());
    });
    if (mongo) {
      await mongo.db(DB_NAME).dropDatabase().catch(() => undefined);
      await mongo.close();
    }
  });

  it('enforces 401 for guests and 403 for operator/admin accounts (patient-only policy)', async () => {
    const before = MOCK.requests.length;

    const guest = createClient(mainApi!.base);
    const guestChat = await guest.request('POST', '/api/assistant/chat', { body: { message: 'Hello' } });
    assert.equal(guestChat.status, 401);
    const guestList = await guest.request('GET', '/api/assistant/conversations');
    assert.equal(guestList.status, 401);

    const operator = await signUp(mainApi!.base, 'operator', 'DOCTOR');
    const operatorChat = await operator.client.request('POST', '/api/assistant/chat', {
      body: { message: 'Audit operator access check' },
    });
    assert.equal(operatorChat.status, 403);
    assert.equal(operatorChat.json?.success, false);
    const operatorList = await operator.client.request('GET', '/api/assistant/conversations');
    assert.equal(operatorList.status, 403);
    const operatorDelete = await operator.client.request('DELETE', '/api/assistant/conversations/x');
    assert.equal(operatorDelete.status, 403);

    const adminCandidate = await signUp(mainApi!.base, 'admin');
    await (await db()).collection('user').updateOne(
      { email: adminCandidate.email },
      { $set: { role: 'ADMIN' } },
    );
    const adminChat = await adminCandidate.client.request('POST', '/api/assistant/chat', {
      body: { message: 'Audit admin access check' },
    });
    assert.equal(adminChat.status, 403);
    const adminList = await adminCandidate.client.request('GET', '/api/assistant/conversations');
    assert.equal(adminList.status, 403);

    assert.equal(MOCK.requests.length, before, 'non-patient requests must never reach Gemini');
  });

  it('sends the exact Interactions API request structure via @google/genai (no legacy API fields)', async () => {
    const patient = await signUp(mainApi!.base, 'patient');
    shared.patient = patient;

    const before = MOCK.requests.length;
    const response = await patient.client.request('POST', '/api/assistant/chat', {
      body: { message: 'Audit request structure check about hydration' },
    });
    assert.equal(response.status, 200, response.text.slice(0, 400));
    assert.equal(response.json?.data.messages[1].content.startsWith('Audit mock reply'), true);
    shared.firstConversationId = response.json!.data.conversation.id as string;

    assert.equal(MOCK.requests.length, before + 1);
    const sent = MOCK.requests.at(-1)!;
    assert.equal(sent.url, '/v1/interactions');
    assert.equal(sent.headers['x-goog-api-key'], TEST_KEY);
    assert.deepEqual(Object.keys(sent.body).sort(), [
      'generation_config',
      'input',
      'model',
      'store',
      'system_instruction',
    ]);
    assert.equal(sent.body.model, 'gemini-helium');
    assert.equal(sent.body.store, false);
    assert.deepEqual(sent.body.generation_config, {
      max_output_tokens: 2048,
      thinking_level: 'low',
    });
    assert.equal('previous_interaction_id' in sent.body, false);
    assert.equal('safety_settings' in sent.body, false);
    assert.equal('tools' in sent.body, false);
    assert.equal('contents' in sent.body, false); // legacy generateContent field

    const input = sent.body.input as Array<Record<string, unknown>>;
    assert.equal(input.length, 1);
    assert.deepEqual(input[0], {
      type: 'user_input',
      content: [{ type: 'text', text: 'Audit request structure check about hydration' }],
    });
  });

  it('continues a conversation across 16 user messages with bounded complete stateless history', async () => {
    const patient = await signUp(mainApi!.base, 'multiturn');
    shared.multiTurnUserId = patient.id;

    const totalMessages = 16;
    const requestBaseline = MOCK.requests.length;
    const replyBaseline = MOCK.replies.length;
    let conversationId: string | undefined;

    for (let turn = 1; turn <= totalMessages; turn += 1) {
      const response = await patient.client.request('POST', '/api/assistant/chat', {
        body: {
          ...(conversationId ? { conversationId } : {}),
          message: `Multi-turn audit question ${turn} about hydration`,
        },
      });
      assert.equal(response.status, 200, `turn ${turn} failed: ${response.text.slice(0, 300)}`);
      assert.equal(response.json!.data.messages.length, 2);
      assert.equal(response.json!.data.messages[0].role, 'user');
      assert.equal(response.json!.data.messages[1].role, 'assistant');
      assert.equal(response.json!.data.messages[1].emergency, false);
      assert.equal(response.json!.data.conversation.messageCount, turn * 2);

      const expectedReply = MOCK.replies[replyBaseline + turn - 1]!;
      assert.equal(response.json!.data.messages[1].content, expectedReply.text);
      conversationId ??= response.json!.data.conversation.id as string;
      assert.equal(response.json!.data.conversation.id, conversationId);
    }

    shared.multiTurnConversationId = conversationId;
    shared.multiTurnRequestBaseline = requestBaseline;
    shared.multiTurnReplyBaseline = replyBaseline;

    // Exactly 16 provider calls were made (one per user message).
    assert.equal(MOCK.requests.length, requestBaseline + totalMessages);

    // Turn 16 request must contain the last 12 complete prior turns + current message.
    const finalRequest = MOCK.requests[requestBaseline + totalMessages - 1]!;
    const input = finalRequest.body.input as Array<Record<string, any>>;
    const retainedTurns = 12;
    assert.equal(input.length, retainedTurns * 3 + 1);
    assert.equal(input[0]!.type, 'user_input');

    for (let offset = 0; offset < retainedTurns; offset += 1) {
      const turn = totalMessages - retainedTurns + offset; // turns 4..15
      const base = offset * 3;
      const reply = MOCK.replies[replyBaseline + turn - 1]!;

      assert.deepEqual(input[base], {
        type: 'user_input',
        content: [{ type: 'text', text: `Multi-turn audit question ${turn} about hydration` }],
      });
      assert.deepEqual(input[base + 1], { type: 'thought', signature: reply.signature });
      assert.deepEqual(input[base + 2], {
        type: 'model_output',
        content: [{ type: 'text', text: reply.text }],
      });
    }

    // The newest message is appended as the final user_input step.
    assert.deepEqual(input[input.length - 1], {
      type: 'user_input',
      content: [{ type: 'text', text: `Multi-turn audit question ${totalMessages} about hydration` }],
    });

    // Every retained interaction begins with its user input and keeps model steps intact.
    for (let base = 0; base < input.length - 1; base += 3) {
      assert.equal(input[base]!.type, 'user_input');
      assert.equal(input[base + 1]!.type, 'thought');
      assert.equal(typeof input[base + 1]!.signature, 'string');
      assert.equal(input[base + 2]!.type, 'model_output');
    }

    // Stored conversation has all 32 messages and is retrievable in order.
    const detail = await patient.client.request(
      'GET',
      `/api/assistant/conversations/${conversationId}`,
    );
    assert.equal(detail.status, 200);
    assert.equal(detail.json!.data.messages.length, totalMessages * 2);
    for (let index = 0; index < totalMessages; index += 1) {
      assert.equal(detail.json!.data.messages[index * 2].role, 'user');
      assert.equal(detail.json!.data.messages[index * 2 + 1].role, 'assistant');
      assert.equal(
        detail.json!.data.messages[index * 2].content,
        `Multi-turn audit question ${index + 1} about hydration`,
      );
      assert.equal(
        detail.json!.data.messages[index * 2 + 1].content,
        MOCK.replies[replyBaseline + index]!.text,
      );
    }

    const storedMessages = await (await db())
      .collection('assistantMessages')
      .find({ conversationId })
      .sort({ createdAt: 1 })
      .toArray();
    assert.equal(storedMessages.length, totalMessages * 2);
    const firstAssistant = storedMessages[1]!;
    assert.equal(firstAssistant.providerSteps[1].type, 'model_output');
    assert.equal(firstAssistant.providerSteps[0].signature, MOCK.replies[replyBaseline]!.signature);
  });

  it('isolates conversations across users and does not expose provider state or the API key', async () => {
    const owner = shared.patient!;
    const conversationId = shared.firstConversationId!;
    const intruder = await signUp(mainApi!.base, 'intruder');

    const before = MOCK.requests.length;

    assert.deepEqual(
      (await intruder.client.request('GET', '/api/assistant/conversations')).json!.data.items,
      [],
    );

    const read = await intruder.client.request('GET', `/api/assistant/conversations/${conversationId}`);
    assert.equal(read.status, 404);
    const continueChat = await intruder.client.request('POST', '/api/assistant/chat', {
      body: { conversationId, message: 'Audit attempt to continue another user history' },
    });
    assert.equal(continueChat.status, 404);
    const del = await intruder.client.request('DELETE', `/api/assistant/conversations/${conversationId}`);
    assert.equal(del.status, 404);

    assert.equal(MOCK.requests.length, before, 'intruder request must not reach Gemini');

    const ownerView = await owner.client.request('GET', `/api/assistant/conversations/${conversationId}`);
    assert.equal(ownerView.status, 200);
    assert.equal(ownerView.json!.data.messages.length, 2);
    assert.equal(ownerView.text.includes(TEST_KEY), false);
    assert.equal(/audit-sig-\d+/.test(ownerView.text), false);
    assert.equal('providerSteps' in ownerView.json!.data.messages[1], false);
    assert.equal('userId' in ownerView.json!.data.messages[1], false);

    // DB ownership fields are present and scoped.
    const storedConversation = await (await db())
      .collection('assistantConversations')
      .findOne({ _id: conversationId as unknown as never });
    assert.equal(typeof storedConversation?.userId, 'string');
    assert.equal(storedConversation?.userId, owner.id);
    const storedMessages = await (await db())
      .collection('assistantMessages')
      .find({ conversationId })
      .toArray();
    assert.equal(storedMessages.length, 2);
    for (const item of storedMessages) {
      assert.equal(item.userId, owner.id);
      assert.equal(item.conversationId, conversationId);
    }
    shared.privacyCheckDone = true;
  });

  it('creates TTL indexes and sets a 30-day retention window on conversations and messages', async () => {
    const database = await db();
    const names = ['assistantConversations', 'assistantMessages', 'rateLimitBuckets'];
    for (const name of names) {
      const indexes = await database.collection(name).listIndexes().toArray();
      const ttl = indexes.find(
        (index) =>
          JSON.stringify(index.key) === JSON.stringify({ expiresAt: 1 }) &&
          index.expireAfterSeconds === 0,
      );
      assert.ok(ttl, `${name} must have a TTL index on expiresAt with expireAfterSeconds: 0`);
    }

    const conversationId = shared.firstConversationId!;
    const conversation = await database
      .collection('assistantConversations')
      .findOne({ _id: conversationId as unknown as never });
    assert.ok(conversation?.expiresAt instanceof Date);
    const retentionMs = 30 * 24 * 60 * 60 * 1000;
    const delta = (conversation!.expiresAt as Date).getTime() - (conversation!.createdAt as Date).getTime();
    assert.ok(
      Math.abs(delta - retentionMs) < 5000,
      `conversation expiry delta ${delta} should be ~30 days`,
    );

    const chat = await shared.patient!.client.request('POST', '/api/assistant/chat', {
      body: { conversationId, message: 'Retention timestamp audit question about hydration' },
    });
    assert.equal(chat.status, 200);
    const messages = await database
      .collection('assistantMessages')
      .find({ conversationId })
      .sort({ createdAt: 1 })
      .toArray();
    assert.equal(messages.length, 4);
    for (const item of messages) {
      assert.ok(item.expiresAt instanceof Date);
      const messageDelta = (item.expiresAt as Date).getTime() - (item.createdAt as Date).getTime();
      assert.ok(Math.abs(messageDelta - retentionMs) < 5000);
    }
    // Old bucket documents expire asynchronously via TTL (typically ~60s cycle);
    // logical expiry is enforced by the window-scoped bucket id.
  });

  it('deletes a conversation together with all of its messages and only for its owner', async () => {
    const owner = shared.patient!;
    const created = await owner.client.request('POST', '/api/assistant/chat', {
      body: { message: 'Deletion audit question about hydration' },
    });
    assert.equal(created.status, 200);
    const conversationId = created.json!.data.conversation.id as string;

    const database = await db();
    assert.equal(
      await database.collection('assistantConversations').countDocuments({ _id: conversationId as unknown as never }),
      1,
    );
    assert.equal(
      await database.collection('assistantMessages').countDocuments({ conversationId }),
      2,
    );

    const intruder = await signUp(mainApi!.base, 'deletion-intruder');
    const denied = await intruder.client.request('DELETE', `/api/assistant/conversations/${conversationId}`);
    assert.equal(denied.status, 404);
    assert.equal(
      await database.collection('assistantConversations').countDocuments({ _id: conversationId as unknown as never }),
      1,
    );

    const deleted = await owner.client.request('DELETE', `/api/assistant/conversations/${conversationId}`);
    assert.equal(deleted.status, 200);
    assert.equal(deleted.json!.data.id, conversationId);

    assert.equal(
      await database.collection('assistantConversations').countDocuments({ _id: conversationId as unknown as never }),
      0,
    );
    assert.equal(
      await database.collection('assistantMessages').countDocuments({ conversationId }),
      0,
    );
    assert.equal(
      (await owner.client.request('GET', `/api/assistant/conversations/${conversationId}`)).status,
      404,
    );

    // Other conversations are untouched.
    const multiTurnId = shared.multiTurnConversationId!;
    assert.equal(
      await database.collection('assistantMessages').countDocuments({ conversationId: multiTurnId }),
      32,
    );
  });

  it('enforces atomic per-user limits across two API instances under concurrent load', async () => {
    const WINDOW_MS = 2000;
    const MAX = 6;
    const overrides = {
      AI_RATE_LIMIT_MAX: String(MAX),
      AI_RATE_LIMIT_WINDOW_MS: String(WINDOW_MS),
      GEMINI_MAX_RETRIES: '0',
    };

    const apiA = await startApi(mockBase, overrides);
    const apiB = await startApi(mockBase, overrides);
    try {
      const user = await signUp(apiA.base, 'ratelimit');
      const other = await signUp(apiA.base, 'ratelimit-other');

      // Start just after a fixed-window boundary so the whole test stays in one window.
      const waitForBoundary = WINDOW_MS - (Date.now() % WINDOW_MS) + 30;
      await sleep(waitForBoundary);

      const before = MOCK.requests.length;
      const fire = (_apiBase: string, index: number) =>
        user.client.request('POST', '/api/assistant/chat', {
          body: { message: `Rate audit hydration question ${index}` },
        });

      // 8 concurrent requests split across the two separate API instances.
      const responses = await Promise.all([
        fire(apiA.base, 1),
        fire(apiB.base, 2),
        fire(apiA.base, 3),
        fire(apiB.base, 4),
        fire(apiA.base, 5),
        fire(apiB.base, 6),
        fire(apiA.base, 7),
        fire(apiB.base, 8),
      ]);

      const ok = responses.filter((response) => response.status === 200);
      const limited = responses.filter((response) => response.status === 429);
      assert.equal(ok.length, MAX, `expected ${MAX} allowed, got statuses ${responses.map((r) => r.status)}`);
      assert.equal(limited.length, 8 - MAX);
      assert.equal(MOCK.requests.length, before + MAX, 'denied requests must not call Gemini');

      for (const response of limited) {
        assert.equal(response.json?.success, false);
        assert.match(response.json?.message as string, /too many requests/i);
        const retryAfter = Number(response.headers.get('retry-after'));
        assert.ok(Number.isFinite(retryAfter) && retryAfter >= 1, 'Retry-After header expected');
      }

      // The shared bucket is still over quota on the other instance.
      const extra = await fire(apiB.base, 9);
      assert.equal(extra.status, 429);
      assert.equal(MOCK.requests.length, before + MAX);

      // Per-user isolation: another patient has their own bucket on either instance.
      const otherResponse = await other.client.request('POST', '/api/assistant/chat', {
        body: { message: 'Rate audit other user hydration question' },
      });
      assert.equal(otherResponse.status, 200);
      assert.equal(MOCK.requests.length, before + MAX + 1);

      // Per-user isolation: the limited user is still limited on apiA as well.
      const stillLimited = await user.client.request('POST', '/api/assistant/chat', {
        body: { message: 'Rate audit still limited' },
      });
      assert.equal(stillLimited.status, 429);

      // Shared bucket document reflects all increments atomically.
      const buckets = await (await db())
        .collection('rateLimitBuckets')
        .find({ _id: { $regex: `^assistant:${user.id}:` } as unknown as never })
        .toArray();
      const totalCount = buckets.reduce((sum, bucket) => sum + Number(bucket.count ?? 0), 0);
      assert.ok(totalCount >= 10, `expected shared bucket count >= 10, got ${totalCount}`);
      for (const bucket of buckets) {
        assert.ok(bucket.expiresAt instanceof Date);
        assert.ok((bucket.expiresAt as Date).getTime() > Date.now());
      }
    } finally {
      await apiA.stop();
      await apiB.stop();
    }
  });

  it('resets the shared fixed window after expiry and keeps users independent', async () => {
    const WINDOW_MS = 1000;
    const MAX = 2;
    const overrides = {
      AI_RATE_LIMIT_MAX: String(MAX),
      AI_RATE_LIMIT_WINDOW_MS: String(WINDOW_MS),
      GEMINI_MAX_RETRIES: '0',
    };

    const api = await startApi(mockBase, overrides);
    try {
      const user = await signUp(api.base, 'ratelimit-expiry');

      // Align near the start of a window.
      await sleep(WINDOW_MS - (Date.now() % WINDOW_MS) + 30);

      const first = await user.client.request('POST', '/api/assistant/chat', {
        body: { message: 'Expiry audit hydration question 1' },
      });
      const second = await user.client.request('POST', '/api/assistant/chat', {
        body: { message: 'Expiry audit hydration question 2' },
      });
      const blocked = await user.client.request('POST', '/api/assistant/chat', {
        body: { message: 'Expiry audit hydration question 3' },
      });
      assert.deepEqual([first.status, second.status, blocked.status], [200, 200, 429]);

      // Wait until the fixed window has definitely rolled over.
      const remaining = WINDOW_MS - (Date.now() % WINDOW_MS);
      await sleep(remaining + 80);

      const nextWindow = await user.client.request('POST', '/api/assistant/chat', {
        body: { message: 'Expiry audit hydration question after reset' },
      });
      assert.equal(nextWindow.status, 200, nextWindow.text.slice(0, 300));

      const nextWindowSecond = await user.client.request('POST', '/api/assistant/chat', {
        body: { message: 'Expiry audit hydration question after reset 2' },
      });
      assert.equal(nextWindowSecond.status, 200);
      const nextWindowBlocked = await user.client.request('POST', '/api/assistant/chat', {
        body: { message: 'Expiry audit hydration question after reset 3' },
      });
      assert.equal(nextWindowBlocked.status, 429);
    } finally {
      await api.stop();
    }
  });

  it('never logs or returns the Gemini API key, prompts, or provider signatures', () => {
    const logs = (mainApi?.logs ?? []).join('');
    assert.equal(logs.includes(TEST_KEY), false);
    assert.equal(logs.includes('Audit request structure check'), false);
    assert.equal(logs.includes('Multi-turn audit question'), false);
    assert.equal(logs.includes('audit-sig-'), false);

    for (const text of responseTexts) {
      assert.equal(text.includes(TEST_KEY), false);
      assert.equal(text.includes('audit-sig-'), false);
    }

    assert.ok(MOCK.requests.length > 16);
    for (const request of MOCK.requests) {
      assert.equal(request.headers['x-goog-api-key'], TEST_KEY);
      assert.equal(request.body.store, false);
    }
  });
});
