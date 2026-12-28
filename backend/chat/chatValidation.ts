import { z } from 'zod';

const uuid = z.uuid();
const timestamp = z.iso.datetime({ precision: 6 });

export const conversationParamsSchema = z.strictObject({ conversationId: uuid });
export const bookingParamsSchema = z.strictObject({ bookingId: uuid });

const messageContent = z.string()
  .min(1)
  .max(4000)
  .regex(/\S/)
  .refine(value => !value.includes('\0'), 'Message cannot contain a null character');

export const sendMessageSchema = z.strictObject({
  content: z.string().trim().pipe(messageContent),
});

export const markMessagesReadSchema = z.strictObject({
  throughMessageId: uuid,
});

// Preserve PostgreSQL microseconds in the same UTC timestamp~UUID format as Reviews.
export const chatCursorSchema = z.string().length(64).refine(value => {
  const [createdAt, resourceId] = value.split('~');
  if (!timestamp.safeParse(createdAt).success) return false;
  return uuid.safeParse(resourceId).success;
}, 'Invalid chat cursor');

const numericString = z.string().regex(/^\d+$/).transform(Number);
const limitSchema = z.union([z.number(), numericString])
  .pipe(z.number().int().min(1).max(50))
  .default(20);

export const chatPaginationSchema = z.strictObject({
  limit: limitSchema,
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
}).refine(page => {
  for (const message of page.messages) {
    if (message.conversationId !== page.conversationId) return false;
  }
  return true;
});
