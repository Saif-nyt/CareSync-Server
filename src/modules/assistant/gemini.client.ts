/**
 * Server-side Google Gemini client for the AI Health Assistant.
 *
 * Official SDK: `@google/genai` (>= 2.3 required for the Interactions API).
 * API: Interactions API (`ai.interactions.create`) — Generally Available and
 * the recommended interface for new Gemini projects.
 *
 * We deliberately use STATELESS interactions (`store: false`) so medical chat
 * content is not retained by the provider for state management. Conversation
 * memory lives only in CareSync's MongoDB with a retention TTL, and only a
 * bounded history window is sent with each request. In stateless mode the
 * provider's model steps (including encrypted thought signatures) are returned
 * to us and preserved so multi-turn reasoning continues correctly.
 */

import { GoogleGenAI } from '@google/genai';

import { env } from '../../config/index.js';
import { logger } from '../../utils/index.js';
import { ASSISTANT_LIMITS, type GeminiStep } from './assistant.types.js';

export type GeminiThinkingLevel = 'minimal' | 'low' | 'medium' | 'high' | 'xhigh';

export interface GeminiUserInputStep {
  type: 'user_input';
  content: Array<{ type: 'text'; text: string }>;
}

export interface GeminiGenerationConfig {
  max_output_tokens: number;
  thinking_level: GeminiThinkingLevel;
}

/**
 * Request body for a model interaction. Field names mirror the official REST /
 * SDK schema (snake_case), matching the installed `@google/genai@3.12.0` types.
 */
export interface GeminiInteractionRequest {
  model: string;
  system_instruction: string;
  input: GeminiStep[];
  store: false;
  generation_config: GeminiGenerationConfig;
}

/** Per-request options passed to the SDK (retries are handled by this module). */
export interface GeminiRequestOptions {
  timeout_ms: number;
  retries: { strategy: 'none' };
  signal?: AbortSignal;
}

/** Narrow structural view of the SDK Interactions resource used here. */
export interface GeminiInteractionsClient {
  create(params: GeminiInteractionRequest, options: GeminiRequestOptions): Promise<unknown>;
}

export type GeminiErrorCode =
  | 'not_configured'
  | 'safety_blocked'
  | 'rate_limited'
  | 'timeout'
  | 'auth'
  | 'unavailable'
  | 'invalid_response'
  | 'invalid_request'
  | 'aborted';

export class GeminiProviderError extends Error {
  readonly code: GeminiErrorCode;
  readonly retryable: boolean;
  readonly providerStatus?: number;

  constructor(
    code: GeminiErrorCode,
    message: string,
    options: { retryable?: boolean; providerStatus?: number; cause?: unknown } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'GeminiProviderError';
    this.code = code;
    this.retryable = options.retryable ?? false;
    if (options.providerStatus !== undefined) this.providerStatus = options.providerStatus;
  }
}

export interface GeminiGenerateInput {
  systemInstruction: string;
  history: GeminiStep[];
  message: string;
  maxOutputTokens?: number;
}

export interface GeminiGenerateResult {
  text: string;
  steps: GeminiStep[];
  interactionId: string;
}

export interface GeminiProvider {
  readonly model: string;
  readonly thinkingLevel: GeminiThinkingLevel;
  generate(input: GeminiGenerateInput): Promise<GeminiGenerateResult>;
}

type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Extracts a numeric HTTP status from SDK/duck-typed provider errors. */
function statusOf(error: unknown): number | undefined {
  if (!isRecord(error)) return undefined;
  const status = error.status ?? error.statusCode;
  return typeof status === 'number' && Number.isFinite(status) ? status : undefined;
}

const SAFETY_CODE_EXACT = new Set([
  'safety',
  'jailbreak',
  'prohibited_content',
  'blocklist',
  'blocked',
  'policy',
  'recitation',
]);

/** Looks for Gemini safety-block markers in an API error payload or interaction. */
function hasSafetyBlockMarker(value: unknown, depth = 0, seen = new Set<unknown>()): boolean {
  if (depth > 5 || value === null || value === undefined) return false;
  if (typeof value === 'string') {
    return /input blocked:|request blocked|blocked due to safety|safety violations?/i.test(value);
  }
  if (typeof value !== 'object') return false;
  if (seen.has(value)) return false;
  seen.add(value);

  if (Array.isArray(value)) {
    return value.some((entry) => hasSafetyBlockMarker(entry, depth + 1, seen));
  }

  const record = value as UnknownRecord;

  if (typeof record.code === 'string') {
    const code = record.code.trim().toLowerCase();
    if (SAFETY_CODE_EXACT.has(code) || /(^|[^a-z])(safety|jailbreak|blocklist)([^a-z]|$)/.test(code)) {
      return true;
    }
  }

  for (const key of ['error', 'errors', 'data', 'body', 'details', 'message']) {
    if (key in record && hasSafetyBlockMarker(record[key], depth + 1, seen)) return true;
  }

  return false;
}

function isSafetyError(error: unknown, status: number | undefined): boolean {
  if (status !== 400) return false;
  if (!isRecord(error)) return false;

  const candidates: unknown[] = [error.error, error.data, error.message, error.cause];

  if (typeof error.body === 'string') {
    try {
      candidates.push(JSON.parse(error.body));
    } catch {
      candidates.push(error.body);
    }
  } else if (error.body !== undefined) {
    candidates.push(error.body);
  }

  return candidates.some((candidate) => hasSafetyBlockMarker(candidate));
}

const INVALID_API_KEY_MARKER =
  /api[_ ]?key\s+(?:not\s+valid|is\s+invalid|invalid|expired)|invalid[_ ]api[_ ]key/i;

function containsInvalidApiKeyMarker(value: unknown, depth = 0, seen = new Set<unknown>()): boolean {
  if (depth > 5 || value === null || value === undefined) return false;
  if (typeof value === 'string') return INVALID_API_KEY_MARKER.test(value);
  if (typeof value !== 'object') return false;
  if (seen.has(value)) return false;
  seen.add(value);

  if (Array.isArray(value)) {
    return value.some((entry) => containsInvalidApiKeyMarker(entry, depth + 1, seen));
  }

  return Object.values(value as UnknownRecord).some((entry) =>
    containsInvalidApiKeyMarker(entry, depth + 1, seen),
  );
}

/**
 * Google may report an invalid/expired API key with HTTP 400 (for example
 * `API_KEY_INVALID`) instead of 401. Those are server configuration failures,
 * not user input errors, so classify them as non-retryable `auth` failures.
 */
function isInvalidApiKeyError(error: unknown): boolean {
  if (!isRecord(error)) return false;

  const candidates: unknown[] = [error.error, error.data, error.message, error.cause];

  if (typeof error.body === 'string') {
    try {
      candidates.push(JSON.parse(error.body));
    } catch {
      candidates.push(error.body);
    }
  } else if (error.body !== undefined) {
    candidates.push(error.body);
  }

  return candidates.some((candidate) => containsInvalidApiKeyMarker(candidate));
}

function errorNameOf(error: unknown): string {
  return isRecord(error) && typeof error.name === 'string' ? error.name : '';
}

function errorMessageOf(error: unknown): string {
  return error instanceof Error ? error.message : isRecord(error) && typeof error.message === 'string' ? error.message : '';
}

function errorCodeOf(error: unknown): string {
  if (!isRecord(error)) return '';
  if (typeof error.code === 'string') return error.code;
  if (isRecord(error.cause) && typeof error.cause.code === 'string') return error.cause.code;
  return '';
}

function isTimeoutError(error: unknown): boolean {
  const name = errorNameOf(error);
  if (/(timeout|timedout)/i.test(name)) return true;

  const code = errorCodeOf(error).toUpperCase();
  if (['ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT'].includes(code)) {
    return true;
  }

  return /\btimed?\s*out\b|\btimeout\b/i.test(errorMessageOf(error));
}

function isAbortError(error: unknown): boolean {
  const name = errorNameOf(error);
  if (name === 'AbortError' || name === 'APIUserAbortError' || name === 'RequestAbortedError') return true;
  const code = errorCodeOf(error).toUpperCase();
  return code === 'ABORT_ERR';
}

function isConnectionError(error: unknown): boolean {
  const name = errorNameOf(error);
  if (name === 'APIConnectionError' || name === 'ConnectionError') return true;

  const code = errorCodeOf(error).toUpperCase();
  if (
    ['ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'EAI_AGAIN', 'EPIPE', 'UND_ERR_SOCKET'].includes(code)
  ) {
    return true;
  }

  const message = errorMessageOf(error);
  if (/fetch failed|connection error|socket hang up|network error/i.test(message)) return true;

  // Node's fetch wraps the underlying network failure in `cause`.
  if (isRecord(error) && error.cause && error.cause !== error) {
    return isConnectionError(error.cause);
  }

  return false;
}

/** Normalises any SDK/provider failure into a safe, retry-aware error. */
export function classifyGeminiError(error: unknown): GeminiProviderError {
  if (error instanceof GeminiProviderError) return error;

  const status = statusOf(error);

  if (status === 400) {
    if (isSafetyError(error, status)) {
      return new GeminiProviderError('safety_blocked', 'Gemini blocked the request for safety reasons.', {
        retryable: false,
        providerStatus: status,
      });
    }
    if (isInvalidApiKeyError(error)) {
      return new GeminiProviderError('auth', 'Gemini authentication failed.', {
        retryable: false,
        providerStatus: status,
      });
    }
    return new GeminiProviderError('invalid_request', 'Gemini rejected the request as invalid.', {
      retryable: false,
      providerStatus: status,
    });
  }

  if (status === 401 || status === 403) {
    return new GeminiProviderError('auth', 'Gemini authentication failed.', {
      retryable: false,
      providerStatus: status,
    });
  }

  if (status === 404) {
    return new GeminiProviderError('invalid_request', 'Gemini model or endpoint was not found.', {
      retryable: false,
      providerStatus: status,
    });
  }

  if (status === 408) {
    return new GeminiProviderError('timeout', 'Gemini timed out.', {
      retryable: true,
      providerStatus: status,
    });
  }

  if (status === 429) {
    return new GeminiProviderError('rate_limited', 'Gemini rate limit reached.', {
      retryable: true,
      providerStatus: status,
    });
  }

  if (status !== undefined && status >= 500) {
    return new GeminiProviderError('unavailable', 'Gemini is temporarily unavailable.', {
      retryable: true,
      providerStatus: status,
    });
  }

  if (status !== undefined) {
    return new GeminiProviderError('invalid_request', 'Gemini rejected the request.', {
      retryable: false,
      providerStatus: status,
    });
  }

  if (isTimeoutError(error)) {
    return new GeminiProviderError('timeout', 'Gemini request timed out.', { retryable: true });
  }

  if (isAbortError(error)) {
    return new GeminiProviderError('aborted', 'Gemini request was aborted.', { retryable: false });
  }

  if (isConnectionError(error)) {
    return new GeminiProviderError('unavailable', 'Could not reach Gemini.', { retryable: true });
  }

  return new GeminiProviderError('unavailable', 'Unexpected Gemini client failure.', {
    retryable: false,
    cause: error,
  });
}

/**
 * Extracts assistant text from an Interactions API response.
 * Prefers the SDK's `output_text` convenience property and falls back to the
 * last `model_output` step's text blocks when the property is absent (e.g. a
 * response from a mock or an older SDK shape).
 */
export function extractOutputText(response: unknown): string {
  if (!isRecord(response)) return '';

  if (typeof response.output_text === 'string') return response.output_text;

  const steps = Array.isArray(response.steps) ? response.steps : [];
  for (let index = steps.length - 1; index >= 0; index -= 1) {
    const step = steps[index];
    if (!isRecord(step) || step.type !== 'model_output') continue;

    const content = Array.isArray(step.content) ? step.content : [];
    const text = content
      .filter(
        (block): block is { type: 'text'; text: string } =>
          isRecord(block) && block.type === 'text' && typeof block.text === 'string',
      )
      .map((block) => block.text)
      .join('');

    if (text.trim().length > 0) return text;
  }

  return '';
}

function parseSteps(response: unknown): GeminiStep[] {
  if (!isRecord(response) || !Array.isArray(response.steps)) return [];

  return response.steps.filter(
    (step): step is GeminiStep => isRecord(step) && typeof step.type === 'string',
  );
}

function parseCompletedInteraction(response: unknown, maxResponseChars: number): GeminiGenerateResult {
  if (!isRecord(response)) {
    throw new GeminiProviderError('invalid_response', 'Gemini returned a malformed response.');
  }

  const status = typeof response.status === 'string' ? response.status : 'unknown';
  const interactionId = typeof response.id === 'string' ? response.id : '';

  if (status !== 'completed') {
    if (status === 'failed' && hasSafetyBlockMarker(response.errors)) {
      throw new GeminiProviderError('safety_blocked', 'Gemini blocked the request for safety reasons.', {
        retryable: false,
      });
    }

    throw new GeminiProviderError(
      'invalid_response',
      `Gemini interaction did not complete (status=${status}).`,
    );
  }

  const text = extractOutputText(response).trim();
  if (text.length === 0) {
    throw new GeminiProviderError('invalid_response', 'Gemini returned an empty response.');
  }

  const boundedText =
    text.length > maxResponseChars ? `${text.slice(0, Math.max(0, maxResponseChars - 1)).trimEnd()}…` : text;

  return {
    text: boundedText,
    steps: parseSteps(response),
    interactionId,
  };
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export interface GeminiProviderOptions {
  /** `null` means no API key is configured; calls then fail with `not_configured`. */
  client: GeminiInteractionsClient | null;
  model?: string;
  thinkingLevel?: GeminiThinkingLevel;
  timeoutMs?: number;
  maxRetries?: number;
  maxOutputTokens?: number;
  maxResponseChars?: number;
  baseRetryDelayMs?: number;
  maxRetryDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  log?: Pick<typeof logger, 'warn' | 'info'>;
}

/** Exponential backoff with jitter: min(cap, base * 2^attempt) scaled by 0.5–1.0. */
export function computeRetryDelayMs(
  attempt: number,
  baseRetryDelayMs: number,
  maxRetryDelayMs: number,
  random: () => number,
): number {
  const exponential = Math.min(maxRetryDelayMs, baseRetryDelayMs * 2 ** attempt);
  const jitterFactor = 0.5 + Math.max(0, Math.min(1, random())) * 0.5;
  return Math.max(0, Math.round(exponential * jitterFactor));
}

export function createGeminiProvider(options: GeminiProviderOptions): GeminiProvider {
  const model = options.model ?? env.geminiModel;
  const thinkingLevel = options.thinkingLevel ?? env.geminiThinkingLevel;
  const timeoutMs = options.timeoutMs ?? env.geminiTimeoutMs;
  const maxRetries = options.maxRetries ?? env.geminiMaxRetries;
  const maxOutputTokens = options.maxOutputTokens ?? ASSISTANT_LIMITS.maxOutputTokens;
  const maxResponseChars = options.maxResponseChars ?? ASSISTANT_LIMITS.maxResponseChars;
  const baseRetryDelayMs = options.baseRetryDelayMs ?? 400;
  const maxRetryDelayMs = options.maxRetryDelayMs ?? 3_000;
  const sleep = options.sleep ?? defaultSleep;
  const random = options.random ?? Math.random;
  const log = options.log ?? logger;
  const client = options.client;

  async function generate(input: GeminiGenerateInput): Promise<GeminiGenerateResult> {
    if (!client) {
      throw new GeminiProviderError(
        'not_configured',
        'GEMINI_API_KEY is not configured on the server.',
      );
    }

    const request: GeminiInteractionRequest = {
      model,
      system_instruction: input.systemInstruction,
      input: [
        ...input.history,
        {
          type: 'user_input',
          content: [{ type: 'text', text: input.message }],
        } satisfies GeminiUserInputStep,
      ],
      store: false,
      generation_config: {
        max_output_tokens: input.maxOutputTokens ?? maxOutputTokens,
        thinking_level: thinkingLevel,
      },
    };

    const totalAttempts = Math.max(1, Math.min(4, maxRetries + 1));

    for (let attempt = 0; attempt < totalAttempts; attempt += 1) {
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;

      const timeoutPromise = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(
            new GeminiProviderError('timeout', `Gemini did not respond within ${timeoutMs} ms.`, {
              retryable: true,
            }),
          );
        }, timeoutMs);
      });

      try {
        const raw = await Promise.race([
          client.create(request, {
            timeout_ms: timeoutMs,
            retries: { strategy: 'none' },
            signal: controller.signal,
          }),
          timeoutPromise,
        ]);

        return parseCompletedInteraction(raw, maxResponseChars);
      } catch (error) {
        const classified = classifyGeminiError(error);

        if (classified.retryable && attempt < totalAttempts - 1) {
          const delay = computeRetryDelayMs(attempt, baseRetryDelayMs, maxRetryDelayMs, random);
          log.warn(
            `Gemini request failed (code=${classified.code}${
              classified.providerStatus ? `, status=${classified.providerStatus}` : ''
            }); retrying in ${delay}ms (attempt ${attempt + 1}/${totalAttempts - 1}).`,
          );
          await sleep(delay);
          continue;
        }

        throw classified;
      } finally {
        if (timer) clearTimeout(timer);
      }
    }

    // Unreachable: the loop either returns or throws.
    throw new GeminiProviderError('unavailable', 'Gemini request failed.');
  }

  return { model, thinkingLevel, generate };
}

/* -------------------------------------------------------------------------- */
/* Singleton (one SDK client per backend process)                             */
/* -------------------------------------------------------------------------- */

let sdkClient: GoogleGenAI | undefined;
let providerSingleton: GeminiProvider | undefined;

function buildSdkAdapter(apiKey: string): GeminiInteractionsClient {
  if (!sdkClient) {
    sdkClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        timeout: env.geminiTimeoutMs,
        ...(env.geminiApiBaseUrl ? { baseUrl: env.geminiApiBaseUrl } : {}),
      },
    });
  }

  const sdk = sdkClient;

  // The SDK's `interactions.create` overloads are not exported by name; this
  // adapter pins the exact request/response shape we use and is exercised by
  // the integration tests against a real SDK + local mock endpoint.
  return {
    create: (params, requestOptions) =>
      (
        sdk.interactions.create as unknown as (
          p: GeminiInteractionRequest,
          o: GeminiRequestOptions,
        ) => Promise<unknown>
      )(params, requestOptions),
  };
}

/** Returns the process-wide Gemini provider, initialising the SDK once. */
export function getGeminiProvider(): GeminiProvider {
  if (!providerSingleton) {
    const apiKey = env.geminiApiKey;
    providerSingleton = createGeminiProvider({
      client: apiKey ? buildSdkAdapter(apiKey) : null,
      model: env.geminiModel,
      thinkingLevel: env.geminiThinkingLevel,
      timeoutMs: env.geminiTimeoutMs,
      maxRetries: env.geminiMaxRetries,
    });
  }

  return providerSingleton;
}
