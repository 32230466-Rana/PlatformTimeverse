import { z } from 'zod';

const uuid = z.uuid();
const timestamp = z.iso.datetime({ precision: 6 });

export const conversationParamsSchema = z.strictObject({ conversationId: uuid });
export const bookingParamsSchema = z.strictObject({ bookingId: uuid });

const messageContent = z.string().min(1).max(4000).regex(/\S/)
  .refine(value => !value.includes('\0'), 'Message cannot contain a null character');

export const sendMessageSchema = z.strictObject({
  content: z.string().trim().pipe(messageContent),
});

export const markMessagesReadSchema = z.strictObject({
  throughMessageId: uuid,
});

// Preserve PostgreSQL microseconds in the same UTC timestamp~UUID format as Reviews.
export const chatCursorSchema = z.string().length(64).refine(value => {
  const [time, id] = value.split('~');
  return timestamp.safeParse(time).success && uuid.safeParse(id).success;
}, 'Invalid chat cursor');

export const chatPaginationSchema = z.strictObject({
  limit: z.union([z.number(), z.string().regex(/^\d+$/).transform(Number)])
    .pipe(z.number().int().min(1).max(50))
    .default(20),
  cursor: chatCursorSchema.optional(),
});

export const conversationSchema = z.strictObject({
  id: uuid,
  bookingId: uuid,
  createdAt: timestamp,
  closedAt: timestamp.nullable(),
  unreadCount: z.number().int().nonnegative(),
});

export const messageSchema = z.strictObject({
  id: uuid,
  conversationId: uuid,
  senderId: uuid,
  content: messageContent,
  createdAt: timestamp,
  readAt: timestamp.nullable(),
});

export const readReceiptSchema = z.strictObject({
  conversationId: uuid,
  throughMessageId: uuid,
  updatedCount: z.number().int().nonnegative(),
});

const nextCursor = chatCursorSchema.nullable();
export const conversationPageSchema = z.strictObject({
  conversations: z.array(conversationSchema).max(50),
  nextCursor,
});

export const messagePageSchema = z.strictObject({
  messages: z.array(messageSchema).max(50),
  nextCursor,
});

export const disputeMessagePageSchema = messagePageSchema.extend({
  bookingId: uuid,
  conversationId: uuid,
}).refine(page => page.messages.every(m => m.conversationId === page.conversationId));
