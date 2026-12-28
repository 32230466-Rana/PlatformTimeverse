import type { Pool } from 'pg';
import type { z } from 'zod';
import {
  chatPaginationSchema,
  conversationPageSchema,
  conversationSchema,
  disputeMessagePageSchema,
  messagePageSchema,
  messageSchema,
  readReceiptSchema,
  type markMessagesReadSchema,
  sendMessageSchema,
} from './chatValidation.ts';

type Database = Pick<Pool, 'query'>;
type QueryValue = string | number | null;
type DatabaseRow = { result: unknown };

type Pagination = z.infer<typeof chatPaginationSchema>;
type SendMessageInput = z.infer<typeof sendMessageSchema>;
type MarkMessagesReadInput = z.infer<typeof markMessagesReadSchema>;

export type Conversation = z.infer<typeof conversationSchema>;
export type ConversationPage = z.infer<typeof conversationPageSchema>;
export type Message = z.infer<typeof messageSchema>;
export type MessagePage = z.infer<typeof messagePageSchema>;
export type DisputeMessagePage = z.infer<typeof disputeMessagePageSchema>;
export type ReadReceipt = z.infer<typeof readReceiptSchema>;

// Fixed-width UTC timestamps and canonical UUIDs sort like the PostgreSQL tuple.
function isValidPage(
  items: (Message | Conversation)[],
  nextCursor: string | null,
  pagination: Pagination,
): boolean {
  if (items.length > pagination.limit) return false;

  const seenIds = new Set<string>();
  let previousCursor = pagination.cursor?.toLowerCase();

  for (const item of items) {
    const itemId = item.id.toLowerCase();
    if (seenIds.has(itemId)) return false;
    seenIds.add(itemId);

    // The first item must also follow the requested cursor in descending order.
    const currentCursor = item.createdAt.toLowerCase() + '~' + itemId;
    if (previousCursor && currentCursor >= previousCursor) return false;
    previousCursor = currentCursor;
  }

  if (nextCursor === null) return true;
  if (items.length === 0) return false;
  return nextCursor.toLowerCase() === previousCursor;
}

/**
 * Pending tv contracts: one non-null JSONB result per call, with exactly the
 * camelCase fields in chatValidation.ts. SQL checks active actor and booking
 * membership on every participant call. actorId comes from the verified session.
 *
 * Order both resources by (created_at, id) DESC. NULL starts the first page.
 * Use a strict tuple < boundary, limit 1-50, and fetch an extra row to detect
 * more results. Only then return the last emitted row's createdAt~id cursor.
 * Serialize all timestamps as YYYY-MM-DDTHH:mm:ss.ffffffZ, UUIDs as canonical
 * text. Return [] and nextCursor: null at exhaustion. Reject bad cursors with
 * P0001 "invalid cursor". Neither history nor investigation sets read_at.
 */
export class ChatService {
  private readonly pool: Database;

  constructor(pool: Database) {
    this.pool = pool;
  }

  private async queryOne<Result>(
    schema: z.ZodType<Result>,
    sql: string,
    values: QueryValue[],
  ): Promise<Result> {
    const { rows } = await this.pool.query<DatabaseRow>(sql, values);
    const result = rows[0]?.result;
    if (rows.length !== 1 || result == null) {
      throw new Error('Expected one non-null result from the chat function');
    }
    return schema.parse(result);
  }

  /** Include closed threads. Count unread incoming messages only. */
  getConversations(actorId: string, page: Pagination): Promise<ConversationPage> {
    const pagination = chatPaginationSchema.parse(page);
    return this.queryOne(
      conversationPageSchema.refine(result =>
        isValidPage(result.conversations, result.nextCursor, pagination)
      ),
      'SELECT tv.conversations_for($1::uuid, $2::integer, $3::text) AS result',
      [actorId, pagination.limit, pagination.cursor ?? null],
    );
  }

  getConversationDetails(actorId: string, conversationId: string): Promise<Conversation> {
    return this.queryOne(
      conversationSchema.refine(conversation => conversation.id === conversationId.toLowerCase()),
      'SELECT tv.conversation_details($1::uuid, $2::uuid) AS result',
      [actorId, conversationId],
    );
  }

  /** Resolve the existing booking thread without creating one. */
  getConversationForBooking(actorId: string, bookingId: string): Promise<Conversation> {
    return this.queryOne(
      conversationSchema.refine(conversation => conversation.bookingId === bookingId.toLowerCase()),
      'SELECT tv.conversation_for_booking($1::uuid, $2::uuid) AS result',
      [actorId, bookingId],
    );
  }

  /** Participant history remains readable after closure. */
  getMessages(actorId: string, conversationId: string, page: Pagination): Promise<MessagePage> {
    const pagination = chatPaginationSchema.parse(page);
    return this.queryOne(
      messagePageSchema.refine(result => {
        if (!isValidPage(result.messages, result.nextCursor, pagination)) return false;

        const expectedConversationId = conversationId.toLowerCase();
        for (const message of result.messages) {
          if (message.conversationId !== expectedConversationId) return false;
        }
        return true;
      }),
      'SELECT tv.messages_for($1::uuid, $2::uuid, $3::integer, $4::text) AS result',
      [actorId, conversationId, pagination.limit, pagination.cursor ?? null],
    );
  }

  /** Reuse tv.chat's send rules and return the exact inserted row, never a history page. */
  sendMessage(actorId: string, conversationId: string, input: SendMessageInput): Promise<Message> {
    const { content } = sendMessageSchema.parse(input);
    return this.queryOne(
      messageSchema.refine(message => {
        if (message.conversationId !== conversationId.toLowerCase()) return false;
        if (message.senderId !== actorId.toLowerCase()) return false;
        return message.content === content;
      }),
      'SELECT tv.send_message($1::uuid, $2::uuid, $3::text) AS result',
      [actorId, conversationId, content],
    );
  }

  /** Verify the boundary belongs to this thread. Stamp only unread incoming
   * rows through that tuple inclusive, using server time. Replays may update zero. */
  markMessagesRead(actorId: string, conversationId: string, input: MarkMessagesReadInput): Promise<ReadReceipt> {
    return this.queryOne(
      readReceiptSchema.refine(receipt => {
        if (receipt.conversationId !== conversationId.toLowerCase()) return false;
        return receipt.throughMessageId === input.throughMessageId.toLowerCase();
      }),
      'SELECT tv.mark_messages_read($1::uuid, $2::uuid, $3::uuid) AS result',
      [actorId, conversationId, input.throughMessageId],
    );
  }

  /** SQL resolves the booking thread and audits each nonparticipant ADMIN
   * investigation. Require an active administrator and DISPUTED booking. */
  getDisputeMessages(actorId: string, bookingId: string, page: Pagination): Promise<DisputeMessagePage> {
    const pagination = chatPaginationSchema.parse(page);
    return this.queryOne(
      disputeMessagePageSchema.refine(result => {
        if (result.bookingId !== bookingId.toLowerCase()) return false;
        return isValidPage(result.messages, result.nextCursor, pagination);
      }),
      'SELECT tv.dispute_messages($1::uuid, $2::uuid, $3::integer, $4::text) AS result',
      [actorId, bookingId, pagination.limit, pagination.cursor ?? null],
    );
  }
}
