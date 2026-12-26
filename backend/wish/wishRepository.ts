import { pool } from "../db.ts";
import type { WishStatus } from "./wishValidation.ts";

/** One row of tv.wish_list. bigint columns arrive as strings. */
export interface WishRow {
  id: string;
  category_id: string;
  title: string;
  description: string;
  target_minutes: string;
  status: WishStatus;
  fundraising_deadline: Date;
  extension_count: number;
  funded_at: Date | null;
  booking_deadline: Date | null;
  completed_at: Date | null;
  closed_at: Date | null;
  created_at: Date;
  contributed_minutes: string;
  contributor_count: number;
  spent_minutes: string | null; // owner only
  consumed_minutes: string | null; // owner only
  refunded_minutes: string | null; // owner only
  is_mine: boolean;
}

/** One row of tv.wish_my_contributions. */
export interface ContributionRow {
  id: string;
  wish_id: string;
  wish_title: string;
  wish_status: WishStatus;
  amount_minutes: string;
  consumed_minutes: string;
  refunded_minutes: string;
  created_at: Date;
  refunded_at: Date | null;
}

// Writes go through the wrappers in migration 025; the database does all locking and money movement.
// With a request key a resend returns the wish the key already created (migration 026); without
// one the original function runs unchanged, so existing clients see no difference.
export async function createWishRow(
  userId: string, categoryId: string, title: string, description: string, targetMinutes: string, requestKey: string | null,
): Promise<string> {
  const args = [userId, categoryId, title, description, targetMinutes];
  const { rows } = requestKey
    ? await pool.query<{ id: string }>("SELECT tv.create_wish_once($1, $2, $3, $4, $5, $6) AS id", [...args, requestKey])
    : await pool.query<{ id: string }>("SELECT tv.create_wish($1, $2, $3, $4, $5) AS id", args);
  const [row] = rows;
  if (!row) throw new Error("create_wish returned no row");
  return row.id;
}

export async function contributeToWish(userId: string, wishId: string, amount: string, requestId: string): Promise<void> {
  await pool.query("SELECT tv.donate_to_wish($1, $2, $3, $4)", [userId, wishId, amount, requestId]);
}

export async function cancelWishById(userId: string, wishId: string): Promise<void> {
  await pool.query("SELECT tv.cancel_wish($1, $2)", [userId, wishId]);
}

const WISH_COLUMNS = `id, category_id, title, description, target_minutes, status, fundraising_deadline,
  extension_count, funded_at, booking_deadline, completed_at, closed_at, created_at, contributed_minutes,
  contributor_count, spent_minutes, consumed_minutes, refunded_minutes, is_mine`;

export async function findWish(userId: string, wishId: string): Promise<WishRow> {
  const { rows } = await pool.query<WishRow>(
    `SELECT ${WISH_COLUMNS} FROM tv.wish_list($1, $2, NULL, NULL, NULL, 1, 0)`,
    [userId, wishId],
  );
  const [row] = rows;
  if (!row) throw new Error("wish_list returned no row");
  return row;
}

export async function findWishes(
  userId: string, mine: boolean, status: string | null, categoryId: string | null, limit: number, offset: number,
): Promise<WishRow[]> {
  const { rows } = await pool.query<WishRow>(
    `SELECT ${WISH_COLUMNS} FROM tv.wish_list($1, NULL, $2, $3, $4, $5, $6)`,
    [userId, mine ? "mine" : null, status, categoryId, limit, offset],
  );
  return rows;
}

export async function findContributions(
  userId: string, wishId: string | null, contributionId: string | null, limit: number, offset: number,
): Promise<ContributionRow[]> {
  const { rows } = await pool.query<ContributionRow>(
    `SELECT id, wish_id, wish_title, wish_status, amount_minutes, consumed_minutes, refunded_minutes, created_at, refunded_at
     FROM tv.wish_my_contributions($1, $2, $3, $4, $5)`,
    [userId, wishId, contributionId, limit, offset],
  );
  return rows;
}
