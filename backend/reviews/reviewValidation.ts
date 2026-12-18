import { z } from 'zod';

export const bookingParamsSchema = z.object({
  bookingId: z.uuid(),
});

export const userParamsSchema = z.object({
  userId: z.uuid(),
});

const rating = z.number().int().min(1).max(5);
const timestamp = z.iso.datetime({ precision: 6 });

export const reviewSchema = z.object({
  rating,
  comment: z.string().trim().max(2000).transform(value => value || undefined).optional(),
});

// Keep the timestamp as text so PostgreSQL microseconds survive pagination.
export const reviewCursorSchema = z.string().length(64).refine(value => {
  const [time, id] = value.split('~');
  return timestamp.safeParse(time).success && z.uuid().safeParse(id).success;
}, 'Invalid review cursor');

export const reviewPaginationSchema = z.object({
  limit: z.union([z.number(), z.string().regex(/^\d+$/).transform(Number)])
    .pipe(z.number().int().min(1).max(50))
    .default(20),
  cursor: reviewCursorSchema.optional(),
});

export const reviewResultSchema = z.strictObject({
  id: z.uuid(),
  reviewerId: z.uuid(),
  revieweeId: z.uuid(),
  rating,
  comment: z.string().max(2000).nullable(),
  createdAt: timestamp,
});

export const reviewPageSchema = z.strictObject({
  reviews: z.array(reviewResultSchema).max(50),
  nextCursor: reviewCursorSchema.nullable(),
}).refine(({ reviews, nextCursor }) => {
  const last = reviews.at(-1);
  return nextCursor === null || (last !== undefined && nextCursor === last.createdAt + '~' + last.id);
});

export const reviewSummarySchema = z.strictObject({
  averageRating: z.number().min(1).max(5).nullable(),
  reviewCount: z.number().int().nonnegative(),
}).refine(({ averageRating, reviewCount }) => (reviewCount === 0) === (averageRating === null));
