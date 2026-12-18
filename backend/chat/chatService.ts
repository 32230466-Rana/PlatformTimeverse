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

type Pagination = z.infer<typeof chatPaginationSchema>;
type SendInput = z.infer<typeof sendMessageSchema>;
type ReadInput = z.infer<typeof markMessagesReadSchema>;
export type Conversation = z.infer<typeof conversationSchema>;
export type ConversationPage = z.infer<typeof conversationPageSchema>;
export type Message = z.infer<typeof messageSchema>;
export type MessagePage = z.infer<typeof messagePageSchema>;
export type DisputeMessagePage = z.infer<typeof disputeMessagePageSchema>;
export type ReadReceipt = z.infer<typeof readReceiptSchema>;

// Fixed-width UTC timestamps and canonical UUIDs sort like the PostgreSQL tuple.
function validPage(items: (Message | Conversation)[], next: string | null, page: Pagination) {
  if (items.length > page.limit) return false;
  const ids = new Set<string>();
  let boundary = page.cursor?.toLowerCase();
  for (const item of items) {
    const id = item.id.toLowerCase();
    if (ids.has(id)) return false;
    ids.add(id);
    const key = item.createdAt.toLowerCase() + '~' + id;
    if (boundary && key >= boundary) return false;
    boundary = key;
  }
  return next === null || (items.length > 0 && next.toLowerCase() === boundary);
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
  private readonly pool: Pick<Pool, 'query'>;

  constructor(pool: Pick<Pool, 'query'>) {
    this.pool = pool;
  }

  private async queryOne<T>(
    schema: z.ZodType<T>,
    sql: string,
    values: (string | number | null)[],
  ): Promise<T> {
    const { rows } = await this.pool.query<{ result: unknown }>(sql, values);
    if (rows.length !== 1 || rows[0]?.result == null) {
      throw new Error('Expected one non-null result from the chat function');
    }
    return schema.parse(rows[0].result);
  }

  /** Include closed threads. Count unread incoming messages only. */
  getConversations(actorId: string, page: Pagination): Promise<ConversationPage> {
    const params = chatPaginationSchema.parse(page);
    return this.queryOne(
      conversationPageSchema.refine(p => validPage(p.conversations, p.nextCursor, params)),
      'SELECT tv.conversations_for($1::uuid, $2::integer, $3::text) AS result',
      [actorId, params.limit, params.cursor ?? null],
    );
  }

  getConversationDetails(actorId: string, conversationId: string): Promise<Conversation> {
    return this.queryOne(
      conversationSchema.refine(c => c.id === conversationId.toLowerCase()),
      'SELECT tv.conversation_details($1::uuid, $2::uuid) AS result',
      [actorId, conversationId],
    );
  }

  /** Resolve the existing booking thread without creating one. */
  getConversationForBooking(actorId: string, bookingId: string): Promise<Conversation> {
    return this.queryOne(
      conversationSchema.refine(c => c.bookingId === bookingId.toLowerCase()),
      'SELECT tv.conversation_for_booking($1::uuid, $2::uuid) AS result',
      [actorId, bookingId],
    );
  }

  /** Participant history remains readable after closure. */
  getMessages(actorId: string, conversationId: string, page: Pagination): Promise<MessagePage> {
    const params = chatPaginationSchema.parse(page);
    return this.queryOne(
      messagePageSchema.refine(p => validPage(p.messages, p.nextCursor, params)
        && p.messages.every(m => m.conversationId === conversationId.toLowerCase())),
      'SELECT tv.messages_for($1::uuid, $2::uuid, $3::integer, $4::text) AS result',
      [actorId, conversationId, params.limit, params.cursor ?? null],
    );
  }

  /** Reuse tv.chat's send rules and return the exact inserted row, never a history page. */
  sendMessage(actorId: string, conversationId: string, input: SendInput): Promise<Message> {
    const { content } = sendMessageSchema.parse(input);
    return this.queryOne(
      messageSchema.refine(m => m.conversationId === conversationId.toLowerCase()
        && m.senderId === actorId.toLowerCase() && m.content === content),
      'SELECT tv.send_message($1::uuid, $2::uuid, $3::text) AS result',
      [actorId, conversationId, content],
    );
  }

  /** Verify the boundary belongs to this thread. Stamp only unread incoming
   * rows through that tuple inclusive, using server time. Replays may update zero. */
  markMessagesRead(actorId: string, conversationId: string, input: ReadInput): Promise<ReadReceipt> {
    return this.queryOne(
      readReceiptSchema.refine(r => r.conversationId === conversationId.toLowerCase()
        && r.throughMessageId === input.throughMessageId.toLowerCase()),
      'SELECT tv.mark_messages_read($1::uuid, $2::uuid, $3::uuid) AS result',
      [actorId, conversationId, input.throughMessageId],
    );
  }

  /** SQL resolves the booking thread and audits each nonparticipant ADMIN
   * investigation. Require an active administrator and DISPUTED booking. */
  getDisputeMessages(actorId: string, bookingId: string, page: Pagination): Promise<DisputeMessagePage> {
    const params = chatPaginationSchema.parse(page);
    return this.queryOne(
      disputeMessagePageSchema.refine(p => p.bookingId === bookingId.toLowerCase()
        && validPage(p.messages, p.nextCursor, params)),
      'SELECT tv.dispute_messages($1::uuid, $2::uuid, $3::integer, $4::text) AS result',
      [actorId, bookingId, params.limit, params.cursor ?? null],
    );
  }
}
