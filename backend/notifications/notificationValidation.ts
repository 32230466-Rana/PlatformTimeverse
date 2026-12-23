import { z } from 'zod';

const uuid = z.uuid();
const resultId = uuid.lowercase();
const timestamp = z.iso.datetime({ precision: 6 });

export const notificationParamsSchema = z.strictObject({
  notificationId: uuid.toLowerCase(),
});

// Read operations accept no client-supplied identity or timestamp.
export const notificationReadBodySchema = z.strictObject({}).optional();

export const notificationTypeSchema = z.enum([
  'REMINDER', 'CANCELLATION', 'COMPLETION', 'DISPUTE', 'WISH', 'BOOKING',
]);

// Preserve all six UTC fractional digits without converting through Date.
const cursor = z.string().length(64).refine(value => {
  const [time, id] = value.split('~');
  return timestamp.safeParse(time).success && uuid.safeParse(id).success;
}, 'Invalid notification cursor');

export const notificationCursorSchema = cursor.transform(value => {
  const [time, id] = value.split('~');
  return time + '~' + id.toLowerCase();
});

export const notificationQuerySchema = z.strictObject({
  limit: z.union([z.number(), z.string().regex(/^\d+$/).transform(Number)])
    .pipe(z.number().int().min(1).max(50))
    .default(20),
  cursor: notificationCursorSchema.optional(),
  unreadOnly: z.union([z.boolean(), z.enum(['true', 'false']).transform(value => value === 'true')])
    .default(false),
  type: notificationTypeSchema.optional(),
});

const text = z.string().regex(/\S/).refine(value => !value.includes('\0'));

export const notificationSchema = z.strictObject({
  id: resultId,
  type: notificationTypeSchema,
  title: text.max(150),
  message: text,
  bookingId: resultId.nullable(),
  wishId: resultId.nullable(),
  readAt: timestamp.nullable(),
  createdAt: timestamp,
}).refine(item => item.readAt === null || item.readAt >= item.createdAt,
  'Read timestamp precedes creation');

export const notificationPageSchema = z.strictObject({
  notifications: z.array(notificationSchema).max(50),
  nextCursor: cursor.nullable(),
}).refine(({ notifications, nextCursor }) => {
  const seen = new Set<string>();
  let previous: string | undefined;
  for (const item of notifications) {
    const key = item.createdAt + '~' + item.id;
    if (seen.has(item.id) || (previous && key >= previous)) return false;
    seen.add(item.id);
    previous = key;
  }
  return nextCursor === null || nextCursor === previous;
}, 'Invalid notification page order or cursor');

// PostgreSQL COUNT returns BIGINT. Keep canonical decimal strings end to end.
const count = z.string().regex(/^(0|[1-9]\d{0,18})$/)
  .refine(value => value.length < 19 || value <= '9223372036854775807');

export const unreadCountSchema = z.strictObject({ unreadCount: count });
export const markReadResultSchema = z.strictObject({ id: resultId, readAt: timestamp });
export const markAllReadResultSchema = z.strictObject({ updatedCount: count });
