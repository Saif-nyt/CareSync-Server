/**
 * MongoDB persistence for AI Health Assistant conversations.
 *
 * Every query scopes by `userId`, so conversation isolation is enforced at
 * the data-access layer as well as in the service.
 */

import { COLLECTIONS, db } from '../../db/collections.js';
import type {
  AssistantConversationDocument,
  AssistantMessageDocument,
} from './assistant.types.js';

export interface AssistantRepository {
  insertConversation(conversation: AssistantConversationDocument): Promise<void>;
  findConversationOwned(
    conversationId: string,
    userId: string,
  ): Promise<AssistantConversationDocument | null>;
  updateConversation(
    conversationId: string,
    userId: string,
    patch: { updatedAt: Date; expiresAt: Date; addMessages: number },
  ): Promise<AssistantConversationDocument | null>;
  listConversations(userId: string, limit: number): Promise<AssistantConversationDocument[]>;
  deleteConversationOwned(conversationId: string, userId: string): Promise<boolean>;
  insertMessages(messages: AssistantMessageDocument[]): Promise<void>;
  listMessages(conversationId: string, userId: string): Promise<AssistantMessageDocument[]>;
  listRecentMessages(
    conversationId: string,
    userId: string,
    limit: number,
  ): Promise<AssistantMessageDocument[]>;
}

const conversations = () =>
  db().collection<AssistantConversationDocument>(COLLECTIONS.assistantConversations);
const messages = () => db().collection<AssistantMessageDocument>(COLLECTIONS.assistantMessages);

export const mongoAssistantRepository: AssistantRepository = {
  async insertConversation(conversation) {
    await conversations().insertOne(conversation);
  },

  async findConversationOwned(conversationId, userId) {
    return conversations().findOne({ _id: conversationId, userId });
  },

  async updateConversation(conversationId, userId, patch) {
    return conversations().findOneAndUpdate(
      { _id: conversationId, userId },
      {
        $set: { updatedAt: patch.updatedAt, expiresAt: patch.expiresAt },
        $inc: { messageCount: patch.addMessages },
      },
      { returnDocument: 'after' },
    );
  },

  async listConversations(userId, limit) {
    return conversations()
      .find({ userId })
      .sort({ updatedAt: -1 })
      .limit(limit)
      .toArray();
  },

  async deleteConversationOwned(conversationId, userId) {
    const conversation = await conversations().findOne(
      { _id: conversationId, userId },
      { projection: { _id: 1 } },
    );
    if (!conversation) return false;

    // Delete child messages first so a failure between the two writes never
    // leaves behind message content that is unreachable from a conversation
    // (retrying the delete still removes both documents).
    await messages().deleteMany({ conversationId, userId });

    const deleted = await conversations().deleteOne({ _id: conversationId, userId });
    return deleted.deletedCount > 0;
  },

  async insertMessages(documents) {
    if (documents.length === 0) return;
    await messages().insertMany(documents);
  },

  async listMessages(conversationId, userId) {
    return messages()
      .find({ conversationId, userId })
      .sort({ createdAt: 1, _id: 1 })
      .toArray();
  },

  async listRecentMessages(conversationId, userId, limit) {
    const recent = await messages()
      .find({ conversationId, userId })
      .sort({ createdAt: -1, _id: -1 })
      .limit(limit)
      .toArray();

    return recent.reverse();
  },
};
