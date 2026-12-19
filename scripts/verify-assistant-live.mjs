#!/usr/bin/env node
/**
 * Live Gemini verification for the AI Health Assistant.
 *
 * Local mode (default):
 *   Uses the backend `.env` GEMINI_API_KEY (or GOOGLE_API_KEY) to start a
 *   throwaway local API instance and run a real two-turn Gemini conversation.
 *   Prints SKIPPED (exit 0) when no key is configured.
 *
 * Remote mode (`--base-url <url>` or CARESYNC_LIVE_BASE_URL):
 *   Runs the same two-turn verification against a deployed CareSync API using
 *   CARESYNC_TEST_EMAIL and CARESYNC_TEST_PASSWORD (a patient account), then
 *   deletes the test conversation it created. Never prints credentials or keys.
 *
 * Turn 2 depends on Turn 1's reply: Turn 1 asks for the exact phrase
 * "heart specialist"; Turn 2 asks what conditions "that specialist" treats
 * without naming the specialty. A heart-related second-turn reply demonstrates
 * conversation context reached Gemini (and Turn 1 must include the phrase).
 */

import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import dotenv from 'dotenv';
import { MongoClient } from 'mongodb';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const parsedEnv = dotenv.config({ path: path.join(root, '.env'), quiet: true }).parsed ?? {};

function argValue(name) {
  const index = process.argv.indexOf(name);
  if (index >= 0 && process.argv[index + 1]) return process.argv[index + 1];
  const prefixed = process.argv.find((arg) => arg.startsWith(`${name}=`));
  return prefixed ? prefixed.slice(name.length + 1) : undefined;
}

const remoteBaseUrl = (argValue('--base-url') || process.env.CARESYNC_LIVE_BASE_URL || '')
  .trim()
  .replace(/\/+$/, '');
const isRemote = Boolean(remoteBaseUrl);

const localApiKey =
  process.env.GEMINI_API_KEY ||
  process.env.GOOGLE_API_KEY ||
  parsedEnv.GEMINI_API_KEY ||
  parsedEnv.GOOGLE_API_KEY;

if (!isRemote && !localApiKey) {
  console.log(
    'SKIPPED: no GEMINI_API_KEY or GOOGLE_API_KEY is configured in the backend environment; real Gemini request was not performed.',
  );
  process.exit(0);
}

if (!isRemote && !parsedEnv.MONGODB_URI) {
  console.error('MONGODB_URI is required in backend .env for local live verification.');
  process.exit(1);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const DB_NAME = `caresync_ai_live_${process.pid}`;
const TSX_BIN = path.join(root, 'node_modules', '.bin', 'tsx');
const RUN_ID = `${Date.now()}.${Math.floor(Math.random() * 1e6)}`;

const TURN1_MESSAGE =
  'In one or two short sentences, explain what a cardiologist does. Include the exact phrase "heart specialist" in your reply.';
// Natural follow-up: "that specialist" only resolves using Turn 1's answer.
const TURN2_MESSAGE =
  'What kinds of conditions does that specialist usually treat? Reply in one short sentence.';
const EXPECTED_CONTEXT_PHRASE = 'heart specialist';
const TURN2_CONTEXT_PATTERN = /heart|cadiovascular|cardiac|blood vessel/i;

const responseTexts = [];

function makeClient(base, origin) {
  const cookies = new Map();
  return {
    async request(method, pathname, body, options = {}) {
      const headers = { Accept: 'application/json', Origin: origin };
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      if (options.useCookies !== false && cookies.size > 0) {
        headers.Cookie = [...cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
      }
      const res = await fetch(`${base}${pathname}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(60000),
      });
      for (const sc of res.headers.getSetCookie?.() ?? []) {
        const pair = sc.split(';')[0] ?? '';
        const idx = pair.indexOf('=');
        if (idx > 0) {
          const name = pair.slice(0, idx);
          const value = pair.slice(idx + 1);
          if (!value || /max-age=0/i.test(sc)) cookies.delete(name);
          else cookies.set(name, value);
        }
      }
      const text = await res.text();
      responseTexts.push(text);
      let json = null;
      try {
        json = text ? JSON.parse(text) : null;
      } catch {
        json = null;
      }
      return { status: res.status, json, text };
    },
  };
}

function testMongoUri() {
  const url = new URL(parsedEnv.MONGODB_URI);
  url.pathname = `/${DB_NAME}`;
  return url.toString();
}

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

let child;
let mongo;
let failed = false;
let cleanup;

try {
  let base;
  let origin;
  let owner;
  let localOtherClient;
  let mode;

  if (isRemote) {
    mode = 'remote';
    base = remoteBaseUrl;
    origin = process.env.CARESYNC_FRONTEND_ORIGIN || 'https://care-sync-theta.vercel.app';
    const email = process.env.CARESYNC_TEST_EMAIL;
    const password = process.env.CARESYNC_TEST_PASSWORD;
    if (!email || !password) {
      throw new Error(
        'remote mode requires CARESYNC_TEST_EMAIL and CARESYNC_TEST_PASSWORD (patient account credentials).',
      );
    }

    owner = makeClient(base, origin);
    const login = await owner.request('POST', '/api/auth/sign-in/email', {
      email,
      password,
      rememberMe: false,
    });
    if (login.status !== 200) {
      throw new Error(`remote sign-in failed: status=${login.status}`);
    }
    const me = await owner.request('GET', '/api/account/me');
    if (me.status !== 200 || me.json?.data?.user?.role !== 'USER') {
      throw new Error(`remote account is not an authenticated patient (status=${me.status})`);
    }
  } else {
    mode = 'local';
    origin = 'http://localhost:3000';
    const port = await freePort();
    base = `http://127.0.0.1:${port}`;
    const logs = [];
    child = spawn(TSX_BIN, ['index.ts'], {
      cwd: root,
      env: {
        ...process.env,
        ...parsedEnv,
        NODE_ENV: 'test',
        PORT: String(port),
        BETTER_AUTH_URL: base,
        MONGODB_URI: testMongoUri(),
        ADMIN_EMAIL: '',
        ADMIN_PASSWORD: '',
        VERCEL: '',
        VERCEL_ENV: '',
        GEMINI_API_KEY: localApiKey,
        GOOGLE_API_KEY: '',
        GEMINI_MODEL:
          process.env.GEMINI_MODEL || parsedEnv.GEMINI_MODEL || 'gemini-helium',
        GEMINI_THINKING_LEVEL:
          process.env.GEMINI_THINKING_LEVEL || parsedEnv.GEMINI_THINKING_LEVEL || 'low',
        GEMINI_TIMEOUT_MS: process.env.GEMINI_TIMEOUT_MS || '25000',
        GEMINI_MAX_RETRIES: process.env.GEMINI_MAX_RETRIES || '1',
        GEMINI_API_BASE_URL: '',
        RATE_LIMIT_MAX: '100000',
        AUTH_RATE_LIMIT_MAX: '1000',
        INCLUDE_TEST_FIXTURES: 'false',
        ENABLE_DEMO_DOCTORS: 'false',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout.on('data', (chunk) => logs.push(chunk.toString()));
    child.stderr.on('data', (chunk) => logs.push(chunk.toString()));
    cleanup = () => logs.join('');

    let healthy = false;
    for (let attempt = 0; attempt < 200; attempt += 1) {
      if (child.exitCode !== null) break;
      try {
        const res = await fetch(`${base}/api/health`);
        if (res.ok) {
          healthy = true;
          break;
        }
      } catch {
        // waiting
      }
      await sleep(150);
    }
    if (!healthy) throw new Error(`local API did not start.\n${logs.join('').slice(-3000)}`);

    mongo = new MongoClient(parsedEnv.MONGODB_URI, { serverSelectionTimeoutMS: 5000 });
    await mongo.connect();
    await mongo.db(DB_NAME).dropDatabase();

    owner = makeClient(base, origin);
    const signup = await owner.request('POST', '/api/auth/sign-up/email', {
      name: 'Live Audit Patient',
      email: `live.audit.${RUN_ID}@example.com`,
      password: 'TestPass123',
      providerType: 'PATIENT',
    });
    if (signup.status !== 200) throw new Error(`local sign-up failed: status=${signup.status}`);

    // A second local patient for ownership-isolation verification.
    localOtherClient = makeClient(base, origin);
    const otherSignup = await localOtherClient.request('POST', '/api/auth/sign-up/email', {
      name: 'Live Audit Other',
      email: `live.audit.other.${RUN_ID}@example.com`,
      password: 'TestPass123',
      providerType: 'PATIENT',
    });
    if (otherSignup.status !== 200) {
      throw new Error(`local second sign-up failed: status=${otherSignup.status}`);
    }
  }

  // Unauthenticated access must stay rejected in both environments.
  const guest = makeClient(base, origin);
  const guestChat = await guest.request('POST', '/api/assistant/chat', {
    message: 'This request must not reach the assistant.',
  });
  const guestList = await guest.request('GET', '/api/assistant/conversations');

  // Turn 1 — normal health-education question.
  const turn1Started = Date.now();
  const turn1 = await owner.request('POST', '/api/assistant/chat', { message: TURN1_MESSAGE });
  const turn1Latency = Date.now() - turn1Started;
  if (turn1.status !== 200) {
    throw new Error(
      `turn 1 failed: status=${turn1.status} code=${turn1.json?.errors?.code ?? 'n/a'} message=${turn1.json?.message ?? ''}`,
    );
  }
  const turn1Data = turn1.json.data;
  const conversationId = turn1Data.conversation.id;
  const turn1Reply = turn1Data.messages?.[1]?.content ?? '';
  if (!turn1Reply.trim()) throw new Error('turn 1 returned an empty assistant reply.');
  if (turn1Data.emergency) throw new Error('turn 1 unexpectedly produced emergency guidance.');

  // Turn 2 — depends on the previous reply by asking for the exact phrase used.
  const turn2Started = Date.now();
  const turn2 = await owner.request('POST', '/api/assistant/chat', {
    conversationId,
    message: TURN2_MESSAGE,
  });
  const turn2Latency = Date.now() - turn2Started;
  if (turn2.status !== 200) {
    throw new Error(
      `turn 2 failed: status=${turn2.status} code=${turn2.json?.errors?.code ?? 'n/a'} message=${turn2.json?.message ?? ''}`,
    );
  }
  const turn2Data = turn2.json.data;
  const turn2Reply = turn2Data.messages?.[1]?.content ?? '';
  if (!turn2Reply.trim()) throw new Error('turn 2 returned an empty assistant reply.');
  if (turn2Data.emergency) throw new Error('turn 2 unexpectedly produced emergency guidance.');
  if (turn2Data.conversation.id !== conversationId) {
    throw new Error('turn 2 did not continue the same conversation.');
  }

  const turn1UsedPhrase = new RegExp(EXPECTED_CONTEXT_PHRASE, 'i').test(turn1Reply);
  const turn2UsedTurn1Context = TURN2_CONTEXT_PATTERN.test(turn2Reply);

  // Persistence via the authenticated history endpoints.
  const detail = await owner.request(
    'GET',
    `/api/assistant/conversations/${encodeURIComponent(conversationId)}`,
  );
  const messages = detail.json?.data?.messages ?? [];
  const persisted =
    detail.status === 200 &&
    messages.length === 4 &&
    messages[0]?.role === 'user' &&
    messages[0]?.content === TURN1_MESSAGE &&
    messages[1]?.role === 'assistant' &&
    messages[1]?.content === turn1Reply &&
    messages[2]?.role === 'user' &&
    messages[2]?.content === TURN2_MESSAGE &&
    messages[3]?.role === 'assistant' &&
    messages[3]?.content === turn2Reply;

  const list = await owner.request('GET', '/api/assistant/conversations');
  const listed =
    list.status === 200 &&
    (list.json?.data?.items ?? []).some((item) => item.id === conversationId);

  // Unauthenticated access to the created conversation must fail.
  const guestRead = await guest.request(
    'GET',
    `/api/assistant/conversations/${encodeURIComponent(conversationId)}`,
  );
  const guestDelete = await guest.request(
    'DELETE',
    `/api/assistant/conversations/${encodeURIComponent(conversationId)}`,
  );

  // Local-only: a second authenticated patient must not access the conversation.
  let crossUserReadStatus = null;
  let crossUserContinueStatus = null;
  if (localOtherClient) {
    crossUserReadStatus = (
      await localOtherClient.request(
        'GET',
        `/api/assistant/conversations/${encodeURIComponent(conversationId)}`,
      )
    ).status;
    crossUserContinueStatus = (
      await localOtherClient.request('POST', '/api/assistant/chat', {
        conversationId,
        message: 'Attempt to continue another patient conversation.',
      })
    ).status;
  }

  // Clean up the test conversation (also verifies owner deletion on production).
  const deleted = await owner.request(
    'DELETE',
    `/api/assistant/conversations/${encodeURIComponent(conversationId)}`,
  );
  const afterDelete = await owner.request(
    'GET',
    `/api/assistant/conversations/${encodeURIComponent(conversationId)}`,
  );

  let localDbState = null;
  if (mongo) {
    const db = mongo.db(DB_NAME);
    localDbState = {
      conversationsRemaining: await db
        .collection('assistantConversations')
        .countDocuments({ _id: conversationId }),
      messagesRemaining: await db
        .collection('assistantMessages')
        .countDocuments({ conversationId }),
    };
  }

  const logsText = cleanup ? cleanup() : '';
  const secretsToCheck = [localApiKey, process.env.CARESYNC_TEST_PASSWORD].filter(Boolean);
  const leakedSecrets = secretsToCheck.some(
    (secret) =>
      logsText.includes(secret) || responseTexts.some((text) => text.includes(secret)),
  );

  const summary = {
    mode,
    baseUrl: isRemote ? base : 'local throwaway API',
    model:
      process.env.GEMINI_MODEL || parsedEnv.GEMINI_MODEL || 'gemini-helium',
    store: false,
    turn1: {
      status: turn1.status,
      message: TURN1_MESSAGE,
      latencyMs: turn1Latency,
      replyLength: turn1Reply.length,
      replyPreview: turn1Reply.slice(0, 220),
      usedExpectedPhrase: turn1UsedPhrase,
      emergency: turn1Data.emergency,
    },
    turn2: {
      status: turn2.status,
      message: TURN2_MESSAGE,
      latencyMs: turn2Latency,
      replyLength: turn2Reply.length,
      replyPreview: turn2Reply.slice(0, 220),
      referencesTurn1Context: turn2UsedTurn1Context,
      emergency: turn2Data.emergency,
    },
    conversation: {
      id: conversationId,
      messageCount: turn2Data.conversation.messageCount,
      persistedMessagesReadable: persisted,
      listedInHistory: listed,
      deletedByOwner: deleted.status === 200 && afterDelete.status === 404,
    },
    authAndOwnership: {
      guestChatStatus: guestChat.status,
      guestListStatus: guestList.status,
      guestReadStatus: guestRead.status,
      guestDeleteStatus: guestDelete.status,
      crossUserReadStatus,
      crossUserContinueStatus,
      localDbState,
    },
    keyOrPasswordLeakedInOutputs: leakedSecrets,
  };

  console.log(JSON.stringify(summary, null, 2));

  if (guestChat.status !== 401 || guestList.status !== 401) {
    throw new Error('unauthenticated assistant requests were not rejected with 401.');
  }
  if (guestRead.status !== 401 || guestDelete.status !== 401) {
    throw new Error('unauthenticated conversation access was not rejected with 401.');
  }
  if (!turn1UsedPhrase) {
    throw new Error(`turn 1 reply did not include the expected context phrase "${EXPECTED_CONTEXT_PHRASE}".`);
  }
  if (!turn2UsedTurn1Context) {
    throw new Error('turn 2 reply did not demonstrate turn-1 context (expected heart-related conditions).');
  }
  if (!persisted || !listed) throw new Error('conversation persistence check failed.');
  if (deleted.status !== 200 || afterDelete.status !== 404) {
    throw new Error('test conversation cleanup/delete check failed.');
  }
  if (localOtherClient && (crossUserReadStatus !== 404 || crossUserContinueStatus !== 404)) {
    throw new Error('cross-user isolation check failed (expected 404/404).');
  }
  if (localDbState && (localDbState.conversationsRemaining !== 0 || localDbState.messagesRemaining !== 0)) {
    throw new Error('local database still contains deleted conversation data.');
  }
  if (leakedSecrets) throw new Error('A secret leaked into responses or logs.');
} catch (error) {
  failed = true;
  console.error(`LIVE VERIFICATION FAILED: ${error instanceof Error ? error.message : String(error)}`);
} finally {
  if (child && child.exitCode === null) {
    child.kill('SIGTERM');
    await sleep(800);
    if (child.exitCode === null) child.kill('SIGKILL');
  }
  if (mongo) {
    await mongo.db(DB_NAME).dropDatabase().catch(() => undefined);
    await mongo.close().catch(() => undefined);
  }
}

process.exit(failed ? 1 : 0);
