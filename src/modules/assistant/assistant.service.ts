/**
 * AI Health Assistant service.
 *
 * Orchestrates: ownership checks → deterministic emergency screen → bounded
 * Gemini call → validation → persistence. The service contains no booking,
 * payment or account business logic.
 */

import { env } from '../../config/index.js';
import { logger, newId } from '../../utils/index.js';
import { ApiError } from '../../utils/api-error.js';
import { listDepartments } from '../departments/departments.service.js';
import { buildSystemInstruction } from './assistant.prompt.js';
import { findRecommendedSpecialists, matchDepartments } from './assistant.recommendations.js';
import { buildHistorySteps } from './assistant.history.js';
import { mongoAssistantRepository, type AssistantRepository } from './assistant.repository.js';
import type { SendMessageInput } from './assistant.schema.js';
import {
  ASSISTANT_LIMITS,
  type AssistantChatResult,
  type AssistantConversationDetail,
  type AssistantConversationDocument,
  type AssistantConversationDto,
  type AssistantMessageDocument,
  type AssistantMessageDto,
  type DepartmentReference,
  type RecommendedSpecialist,
} from './assistant.types.js';
import { screenForEmergency } from './emergency.js';
import {
  GeminiProviderError,
  getGeminiProvider,
  type GeminiProvider,
} from './gemini.client.js';

export interface AssistantServiceDependencies {
  provider?: GeminiProvider;
  repository?: AssistantRepository;
  departmentLoader?: () => Promise<DepartmentReference[]>;
  /** Finds verified, bookable specialists for the matched departments. */
  specialistFinder?: (departments: DepartmentReference[]) => Promise<RecommendedSpecialist[]>;
  now?: () => Date;
  retentionDays?: number;
}

export interface AssistantService {
  chat(userId: string, input: SendMessageInput): Promise<AssistantChatResult>;
  listConversations(userId: string): Promise<AssistantConversationDto[]>;
  getConversation(userId: string, conversationId: string): Promise<AssistantConversationDetail>;
  deleteConversation(userId: string, conversationId: string): Promise<void>;
}

const DAY_MS = 24 * 60 * 60 * 1000;

function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * DAY_MS);
}

function makeTitle(message: string): string {
  const normalized = message.replace(/\s+/g, ' ').trim();
  const limit = ASSISTANT_LIMITS.maxTitleLength;
  if (normalized.length <= limit) return normalized;
  return `${normalized.slice(0, limit - 1).trimEnd()}…`;
}

function toConversationDto(document: AssistantConversationDocument): AssistantConversationDto {
  return {
    id: document._id,
    title: document.title,
    createdAt: document.createdAt.toISOString(),
    updatedAt: document.updatedAt.toISOString(),
    messageCount: document.messageCount,
  };
}

function toMessageDto(document: AssistantMessageDocument): AssistantMessageDto {
  return {
    id: document._id,
    role: document.role,
    content: document.content,
    kind: document.kind,
    emergency: document.emergency,
    ...(document.recommendations && document.recommendations.length > 0
      ? { recommendations: document.recommendations }
      : {}),
    createdAt: document.createdAt.toISOString(),
  };
}

/** Maps provider failures to safe public errors — never exposes provider internals. */
export function providerErrorToApiError(error: GeminiProviderError): ApiError {
  switch (error.code) {
    case 'not_configured':
      return new ApiError('The AI Health Assistant is not configured on this server yet.', {
        statusCode: 503,
        details: { code: 'AI_NOT_CONFIGURED' },
      });
    case 'safety_blocked':
      return new ApiError(
        'This message could not be answered because it was blocked by safety filters. Try rephrasing your question. If your situation feels urgent, contact a healthcare professional or local emergency services.',
        { statusCode: 422, details: { code: 'SAFETY_BLOCKED' } },
      );
    case 'rate_limited':
      return new ApiError('The AI Health Assistant is busy right now. Please wait a moment and try again.', {
        statusCode: 429,
        details: { code: 'AI_RATE_LIMITED' },
      });
    case 'timeout':
      return new ApiError('The AI Health Assistant took too long to respond. Please try again.', {
        statusCode: 504,
        details: { code: 'AI_TIMEOUT' },
      });
    case 'invalid_response':
      return new ApiError('The AI Health Assistant returned an incomplete response. Please try again.', {
        statusCode: 502,
        details: { code: 'AI_INVALID_RESPONSE' },
      });
    case 'auth':
    case 'unavailable':
    case 'invalid_request':
    case 'aborted':
    default:
      return new ApiError('The AI Health Assistant is temporarily unavailable. Please try again shortly.', {
        statusCode: 503,
        details: { code: 'AI_UNAVAILABLE' },
      });
  }
}

async function loadDepartmentReferences(): Promise<DepartmentReference[]> {
  try {
    const departments = await listDepartments();
    return departments.map((department) => ({ name: department.name, slug: department.slug }));
  } catch {
    // Department grounding is optional; never fail a health reply because of it.
    return [];
  }
}

export function createAssistantService(
  dependencies: AssistantServiceDependencies = {},
): AssistantService {
  const repository = dependencies.repository ?? mongoAssistantRepository;
  const departmentLoader = dependencies.departmentLoader ?? loadDepartmentReferences;
  // Unit tests inject a fake provider/repository without a database: only use
  // the MongoDB-backed catalogue lookup in the real runtime (or when injected).
  const usesRuntimeDependencies = !dependencies.provider && !dependencies.repository;
  const specialistFinder =
    dependencies.specialistFinder ??
    (usesRuntimeDependencies
      ? findRecommendedSpecialists
      : async (): Promise<RecommendedSpecialist[]> => []);
  const now = dependencies.now ?? (() => new Date());
  const retentionDays = dependencies.retentionDays ?? env.aiConversationRetentionDays;

  function resolveProvider(): GeminiProvider {
    return dependencies.provider ?? getGeminiProvider();
  }

  async function requireOwnedConversation(
    userId: string,
    conversationId: string,
  ): Promise<AssistantConversationDocument> {
    const conversation = await repository.findConversationOwned(conversationId, userId);
    // Not owned and not found are deliberately indistinguishable (no enumeration).
    if (!conversation) throw ApiError.notFound('Conversation not found.');
    return conversation;
  }

  async function chat(userId: string, input: SendMessageInput): Promise<AssistantChatResult> {
    const timestamp = now();

    let conversation = input.conversationId
      ? await requireOwnedConversation(userId, input.conversationId)
      : null;

    const emergency = screenForEmergency(input.message);

    let assistantContent: string;
    let kind: AssistantMessageDocument['kind'] = 'standard';
    let providerSteps: AssistantMessageDocument['providerSteps'];
    let recommendations: RecommendedSpecialist[] | undefined;

    if (emergency.emergency) {
      // Deterministic safety net: no provider call, no delay.
      assistantContent = emergency.message ?? '';
      kind = 'emergency';
    } else {
      let historySteps: ReturnType<typeof buildHistorySteps> = [];
      if (conversation) {
        const recent = await repository.listRecentMessages(
          conversation._id,
          userId,
          ASSISTANT_LIMITS.maxHistoryTurns * 2 + 2,
        );
        historySteps = buildHistorySteps(recent);
      }

      const departments = await departmentLoader();
      const systemInstruction = buildSystemInstruction(departments);

      try {
        const reply = await resolveProvider().generate({
          systemInstruction,
          history: historySteps,
          message: input.message,
          maxOutputTokens: ASSISTANT_LIMITS.maxOutputTokens,
        });
        assistantContent = reply.text;
        providerSteps = reply.steps.length > 0 ? reply.steps : undefined;

        // Ground specialist suggestions in the real catalogue for standard
        // (never emergency) replies. A department mentioned in the reply is
        // preferred; otherwise a department named in the patient's message is
        // used. Failures never affect the health guidance itself.
        try {
          const mentionedInReply = matchDepartments(assistantContent, departments);
          const matchedDepartments =
            mentionedInReply.length > 0
              ? mentionedInReply
              : matchDepartments(input.message, departments);
          if (matchedDepartments.length > 0) {
            const specialists = await specialistFinder(matchedDepartments);
            if (specialists.length > 0) recommendations = specialists;
          }
        } catch {
          recommendations = undefined;
        }
      } catch (error) {
        if (error instanceof GeminiProviderError) {
          // Log classification only — never the key, prompt or medical content.
          logger.warn(
            `AI assistant provider error: code=${error.code}${
              error.providerStatus ? ` status=${error.providerStatus}` : ''
            }`,
          );
          throw providerErrorToApiError(error);
        }
        throw error;
      }
    }

    const conversationExpiry = addDays(timestamp, retentionDays);
    const userExpiry = addDays(timestamp, retentionDays);

    if (!conversation) {
      conversation = {
        _id: newId(),
        userId,
        title: makeTitle(input.message),
        createdAt: timestamp,
        updatedAt: timestamp,
        expiresAt: conversationExpiry,
        messageCount: 2,
      };
      await repository.insertConversation(conversation);
    } else {
      const updated = await repository.updateConversation(conversation._id, userId, {
        updatedAt: timestamp,
        expiresAt: conversationExpiry,
        addMessages: 2,
      });
      if (!updated) throw ApiError.notFound('Conversation not found.');
      conversation = updated;
    }

    const assistantTimestamp = new Date(timestamp.getTime() + 1);

    const userMessage: AssistantMessageDocument = {
      _id: newId(),
      conversationId: conversation._id,
      userId,
      role: 'user',
      content: input.message,
      kind: 'standard',
      emergency: false,
      createdAt: timestamp,
      expiresAt: userExpiry,
    };

    const assistantMessage: AssistantMessageDocument = {
      _id: newId(),
      conversationId: conversation._id,
      userId,
      role: 'assistant',
      content: assistantContent,
      kind,
      emergency: kind === 'emergency',
      ...(providerSteps ? { providerSteps } : {}),
      ...(recommendations && recommendations.length > 0 ? { recommendations } : {}),
      createdAt: assistantTimestamp,
      expiresAt: addDays(assistantTimestamp, retentionDays),
    };

    await repository.insertMessages([userMessage, assistantMessage]);

    return {
      conversation: toConversationDto(conversation),
      messages: [toMessageDto(userMessage), toMessageDto(assistantMessage)],
      emergency: kind === 'emergency',
    };
  }

  async function listConversations(userId: string): Promise<AssistantConversationDto[]> {
    const items = await repository.listConversations(userId, ASSISTANT_LIMITS.maxConversationList);
    return items.map(toConversationDto);
  }

  async function getConversation(
    userId: string,
    conversationId: string,
  ): Promise<AssistantConversationDetail> {
    const conversation = await requireOwnedConversation(userId, conversationId);
    const messages = await repository.listMessages(conversation._id, userId);

    return {
      conversation: toConversationDto(conversation),
      messages: messages.map(toMessageDto),
    };
  }

  async function deleteConversation(userId: string, conversationId: string): Promise<void> {
    await requireOwnedConversation(userId, conversationId);
    const deleted = await repository.deleteConversationOwned(conversationId, userId);
    if (!deleted) throw ApiError.notFound('Conversation not found.');
  }

  return { chat, listConversations, getConversation, deleteConversation };
}

/** Default service wired to the process-wide provider and MongoDB. */
export const assistantService = createAssistantService();
