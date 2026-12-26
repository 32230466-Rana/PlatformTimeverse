import { pool } from "../db.ts";

/** Must match the PostgreSQL enum tv.transaction_type; wallet.test.ts compares the two. */
export const TRANSACTION_TYPES = [
  "INITIAL_CREDIT",
  "RESERVATION",
  "RELEASE",
  "REFUND",
  "CANCELLATION_COMPENSATION",
  "DONATION_SENT",
  "DONATION_REFUND",
] as const;

export type TransactionType = (typeof TRANSACTION_TYPES)[number];

/** One ledger row as returned by tv.wallet_history. bigint columns arrive as strings. */
export interface TransactionRow {
  id: string;
  type: TransactionType;
  amount_minutes: string;
  balance_after: string;
  created_at: Date;
  booking_id: string | null;
  contribution_id: string | null;
}

export async function findBalanceMinutes(userId: string): Promise<string> {
  const { rows } = await pool.query<{ balance_minutes: string }>(
    "SELECT tv.wallet_balance($1) AS balance_minutes",
    [userId],
  );
  const [row] = rows;
  if (!row) throw new Error("wallet_balance returned no row");
  return row.balance_minutes;
}

export async function findTransactions(
  userId: string,
  limit: number,
  offset: number,
): Promise<TransactionRow[]> {
  const { rows } = await pool.query<TransactionRow>(
    `SELECT id, type, amount_minutes, balance_after, created_at, booking_id, contribution_id
     FROM tv.wallet_history($1, $2, $3)`,
    [userId, limit, offset],
  );
  return rows;
}
