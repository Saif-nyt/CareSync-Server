/**
 * Shared types and limits for the AI Health Assistant.
 */

/** Hard limits applied at the API boundary and before calling Gemini. */
export const ASSISTANT_LIMITS = {
  /** Maximum characters accepted from a patient in one message. */
  maxMessageLength: 2000,
  /** Maximum characters of a stored conversation title. */
  maxTitleLength: 80,
  /** Number of previous user/assistant turns sent to Gemini as context. */
  maxHistoryTurns: 12,
  /** Character budget for the history sent to Gemini (most recent turn always kept). */
  maxHistoryChars: 12_000,
  /** Upper bound for Gemini's output (includes thinking tokens with gemini-helium). */
  maxOutputTokens: 2048,
  /** Defensive cap on stored/returned assistant text. */
  maxResponseChars: 12_000,
  /** Maximum conversations returned in the history list. */
  maxConversationList: 50,
} as const;

/** A provider step from the Interactions API, preserved verbatim for stateless turns. */
export type GeminiStep = Record<string, unknown> & { type: string };

export type AssistantMessageKind = 'standard' | 'emergency';

/** A real, currently bookable slot for a recommended specialist. */
export interface RecommendedSlot {
  id: string;
  startAt: string;
  endAt: string;
  mode: 'ONLINE' | 'IN_PERSON';
  fee: number;
}

/**
 * A genuine active, verified, publicly bookable practitioner in a department
 * the assistant identified. Fee, rating and availability come from MongoDB.
 */
export interface RecommendedSpecialist {
  id: string;
  name: string;
  specialty: string;
  departmentSlug: string;
  consultationFee: number;
  ratingAvg: number;
  ratingCount: number;
  isDemoProfile: boolean;
  verifiedBadgeVisible: boolean;
  nextSlots: RecommendedSlot[];
}

export interface AssistantConversationDocument {
  _id: string;
  userId: string;
  title: string;
  createdAt: Date;
  updatedAt: Date;
  /** MongoDB TTL index removes the document once this timestamp passes. */
  expiresAt: Date;
  messageCount: number;
}

export interface AssistantMessageDocument {
  _id: string;
  conversationId: string;
  userId: string;
  role: 'user' | 'assistant';
  content: string;
  kind: AssistantMessageKind;
  emergency: boolean;
  /**
   * Model-generated steps returned by Gemini (thought signatures + model
   * output) for this assistant turn. Only stored for normal model replies and
   * never returned to clients.
   */
  providerSteps?: GeminiStep[];
  /**
   * Verified CareSync specialists relevant to a standard (never emergency)
   * reply, grounded in the public catalogue and real slot availability.
   */
  recommendations?: RecommendedSpecialist[];
  createdAt: Date;
  expiresAt: Date;
}

/** Public conversation shape returned by the API. */
export interface AssistantConversationDto {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  messageCount: number;
}

/** Public message shape returned by the API (no provider state, no userId). */
export interface AssistantMessageDto {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  kind: AssistantMessageKind;
  emergency: boolean;
  /** Present only on non-emergency assistant replies that map to a department. */
  recommendations?: RecommendedSpecialist[];
  createdAt: string;
}

export interface AssistantChatResult {
  conversation: AssistantConversationDto;
  /** The two messages created by this turn: the user's message and the reply. */
  messages: [AssistantMessageDto, AssistantMessageDto];
  emergency: boolean;
}

export interface AssistantConversationDetail {
  conversation: AssistantConversationDto;
  messages: AssistantMessageDto[];
}

/** Minimal department shape used to ground specialist suggestions. */
export interface DepartmentReference {
  name: string;
  slug: string;
}
