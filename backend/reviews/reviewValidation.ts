import { z } from 'zod';

export const bookingParamsSchema = z.object({
  bookingId: z.uuid(),
});

export const userIdSchema = z.uuid();

export const userParamsSchema = z.object({
  userId: userIdSchema,
});

const rating = z.number().int().min(1).max(5);
const timestamp = z.iso.datetime({ precision: 6 });

export const reviewSchema = z.object({
  rating,
  comment: z.string()
    .trim()
    .max(2000)
    .transform(value => {
      if (value === '') return undefined;
      return value;
    })
    .optional(),
});

// Keep the timestamp as text so PostgreSQL microseconds survive pagination.
export const reviewCursorSchema = z.string().length(64).refine(value => {
  const [createdAt, reviewId] = value.split('~');
  if (!timestamp.safeParse(createdAt).success) return false;
  return z.uuid().safeParse(reviewId).success;
}, 'Invalid review cursor');

const numericString = z.string().regex(/^\d+$/).transform(Number);
const limitSchema = z.union([z.number(), numericString])
  .pipe(z.number().int().min(1).max(50))
  .default(20);

export const reviewPaginationSchema = z.object({
  limit: limitSchema,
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
  if (nextCursor === null) return true;

  const lastReview = reviews.at(-1);
  if (lastReview === undefined) return false;

  const expectedCursor = lastReview.createdAt + '~' + lastReview.id;
  return nextCursor === expectedCursor;
});

export const reviewSummarySchema = z.strictObject({
  averageRating: z.number().min(1).max(5).nullable(),
  reviewCount: z.number().int().nonnegative(),
}).refine(({ averageRating, reviewCount }) => {
  if (reviewCount === 0) return averageRating === null;
  return averageRating !== null;
});
