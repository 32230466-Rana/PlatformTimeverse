import type { Pool } from 'pg';
import type { z } from 'zod';
import {
  reviewPageSchema,
  reviewResultSchema,
  reviewSummarySchema,
  type reviewPaginationSchema,
  type reviewSchema,
} from './reviewValidation.ts';

type Database = Pick<Pool, 'query'>;
type QueryValue = string | number | null;
type DatabaseRow = { result: unknown };

type ReviewInput = z.infer<typeof reviewSchema>;
type Pagination = z.infer<typeof reviewPaginationSchema>;

export type Review = z.infer<typeof reviewResultSchema>;
export type ReviewPage = z.infer<typeof reviewPageSchema>;
export type ReviewSummary = z.infer<typeof reviewSummarySchema>;

/**
 * Pending tv interfaces. Each returns one non-null JSONB object matching
 * the method's result type, with camelCase keys and UTC ISO timestamps.
 * actorId comes from the authenticated session. SQL must verify account
 * activity and visibility, and omit booking IDs from profile results.
 *
 * Both list functions return { reviews, nextCursor } even for an empty page.
 * Use (created_at, id) DESC and a strict tuple < boundary. Limit to 1-50 rows.
 * Cursor = last returned createdAt + "~" + id, only when more rows exist.
 * Format all timestamps as YYYY-MM-DDTHH:mm:ss.ffffffZ (UTC, six digits).
 * Example: 2026-12-18T12:00:00.123456Z~44444444-4444-4444-8444-444444444444
 * Reapply access checks on every page, independently of the cursor.
 * NULL requests the first page. nextCursor is null on the last page.
 * If SQL rejects a cursor, raise P0001 with the exact message "invalid cursor".
 */
export class ReviewService {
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
      throw new Error('Expected one non-null result from the review function');
    }
    return schema.parse(result);
  }

  /** SQL derives the other participant, calls tv.review and returns the created review. */
  submitReview(actorId: string, bookingId: string, input: ReviewInput): Promise<Review> {
    return this.queryOne(
      reviewResultSchema,
      'SELECT tv.submit_review($1::uuid, $2::uuid, $3::integer, $4::text) AS result',
      [actorId, bookingId, input.rating, input.comment ?? null],
    );
  }

  /** SQL checks the actor's access to the target user's received reviews. */
  getReceivedReviews(actorId: string, userId: string, page: Pagination): Promise<ReviewPage> {
    return this.queryOne(
      reviewPageSchema,
      'SELECT tv.reviews_for_user($1::uuid, $2::uuid, $3::integer, $4::text) AS result',
      [actorId, userId, page.limit, page.cursor ?? null],
    );
  }

  /** SQL restricts the reviewer to the authenticated actor. */
  getSubmittedReviews(actorId: string, page: Pagination): Promise<ReviewPage> {
    return this.queryOne(
      reviewPageSchema,
      'SELECT tv.reviews_by_user($1::uuid, $2::integer, $3::text) AS result',
      [actorId, page.limit, page.cursor ?? null],
    );
  }

  /** Same visibility as received reviews. No reviews means count 0 and average null. */
  getReviewSummary(actorId: string, userId: string): Promise<ReviewSummary> {
    return this.queryOne(
      reviewSummarySchema,
      'SELECT tv.review_summary($1::uuid, $2::uuid) AS result',
      [actorId, userId],
    );
  }
}
