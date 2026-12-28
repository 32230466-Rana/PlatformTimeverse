import { HttpError } from "../errors/HttpError.ts";
import { getBusinessMessage } from "../errors/pgError.ts";
import {
  findBalanceMinutes,
  findTransactions,
  type TransactionRow,
  type TransactionType,
} from "./walletRepository.ts";
import type { TransactionsQuery } from "./walletValidation.ts";

// Minutes are bigint in PostgreSQL. They are returned as decimal strings so that
// no value can ever lose precision in JSON.
export interface WalletTransaction {
  id: string;
  type: TransactionType;
  amountMinutes: string;
  balanceAfterMinutes: string;
  createdAt: string;
  bookingId: string | null;
  contributionId: string | null;
}

export interface TransactionPage {
  transactions: WalletTransaction[];
  pagination: { limit: number; offset: number; hasMore: boolean };
}

/** Turns the database's short business messages into HTTP errors; anything else is rethrown. */
function toWalletError(error: unknown): unknown {
  switch (getBusinessMessage(error)) {
    case "disabled":
      return new HttpError(403, "ACCOUNT_DISABLED", "This account is disabled");
    case "wallet":
      return new HttpError(404, "WALLET_NOT_FOUND", "Wallet not found");
    default:
      return error;
  }
}

function toTransaction(row: TransactionRow): WalletTransaction {
  return {
    id: row.id,
    type: row.type,
    amountMinutes: row.amount_minutes,
    balanceAfterMinutes: row.balance_after,
    createdAt: row.created_at.toISOString(),
    bookingId: row.booking_id,
    contributionId: row.contribution_id,
  };
}

export async function getBalance(userId: string): Promise<{ balanceMinutes: string }> {
  try {
    return { balanceMinutes: await findBalanceMinutes(userId) };
  } catch (error) {
    throw toWalletError(error);
  }
}

export async function getTransactions(
  userId: string,
  { limit, offset }: TransactionsQuery,
): Promise<TransactionPage> {
  try {
    // One extra row tells us whether another page exists.
    const rows = await findTransactions(userId, limit + 1, offset);
    return {
      transactions: rows.slice(0, limit).map(toTransaction),
      pagination: { limit, offset, hasMore: rows.length > limit },
    };
  } catch (error) {
    throw toWalletError(error);
  }
}
