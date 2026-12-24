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
  const [createdAt, notificationId] = value.split('~');
  if (!timestamp.safeParse(createdAt).success) return false;
  return uuid.safeParse(notificationId).success;
}, 'Invalid notification cursor');

export const notificationCursorSchema = cursor.transform(value => {
  const [createdAt, notificationId] = value.split('~');
  return createdAt + '~' + notificationId.toLowerCase();
});

const numericString = z.string().regex(/^\d+$/).transform(Number);
const limitSchema = z.union([z.number(), numericString])
  .pipe(z.number().int().min(1).max(50))
  .default(20);

const booleanString = z.enum(['true', 'false']).transform(value => value === 'true');
const unreadOnlySchema = z.union([z.boolean(), booleanString]).default(false);

export const notificationQuerySchema = z.strictObject({
  limit: limitSchema,
  cursor: notificationCursorSchema.optional(),
  unreadOnly: unreadOnlySchema,
  type: notificationTypeSchema.optional(),
});

const notificationText = z.string().regex(/\S/).refine(value => !value.includes('\0'));

export const notificationSchema = z.strictObject({
  id: resultId,
  type: notificationTypeSchema,
  title: notificationText.max(150),
  message: notificationText,
  bookingId: resultId.nullable(),
  wishId: resultId.nullable(),
  readAt: timestamp.nullable(),
  createdAt: timestamp,
}).refine(notification => {
  if (notification.readAt === null) return true;
  return notification.readAt >= notification.createdAt;
}, 'Read timestamp precedes creation');

export const notificationPageSchema = z.strictObject({
  notifications: z.array(notificationSchema).max(50),
  nextCursor: cursor.nullable(),
}).refine(({ notifications, nextCursor }) => {
  const seenIds = new Set<string>();
  let previousCursor: string | undefined;

  for (const notification of notifications) {
    if (seenIds.has(notification.id)) return false;
    seenIds.add(notification.id);

    const currentCursor = notification.createdAt + '~' + notification.id;
    if (previousCursor && currentCursor >= previousCursor) return false;
    previousCursor = currentCursor;
  }

  if (nextCursor === null) return true;
  return nextCursor === previousCursor;
}, 'Invalid notification page order or cursor');

// PostgreSQL COUNT returns BIGINT. Keep canonical decimal strings end to end.
const maxBigint = '9223372036854775807';
const countSchema = z.string().regex(/^(0|[1-9]\d{0,18})$/)
  .refine(value => {
    if (value.length < maxBigint.length) return true;
    return value <= maxBigint;
  });

export const unreadCountSchema = z.strictObject({ unreadCount: countSchema });
export const markReadResultSchema = z.strictObject({ id: resultId, readAt: timestamp });
export const markAllReadResultSchema = z.strictObject({ updatedCount: countSchema });
