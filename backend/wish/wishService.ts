import { HttpError } from "../errors/HttpError.ts";
import { getBusinessMessage, getPgCode } from "../errors/pgError.ts";
import {
  cancelWishById,
  contributeToWish,
  createWishRow,
  findContributions,
  findWish,
  findWishes,
  type ContributionRow,
  type WishRow,
} from "./wishRepository.ts";
import type { CreateWishInput, ListWishesQuery, WishStatus } from "./wishValidation.ts";

export interface Wish {
  id: string;
  categoryId: string;
  title: string;
  description: string;
  targetMinutes: string; // bigint minutes are always strings
  status: WishStatus;
  contributedMinutes: string;
  remainingMinutes: string; // what is still needed while fundraising
  contributorCount: number;
  fundraisingDeadline: string;
  extensionCount: number; // 0 or 1: the one automatic 30-day extension
  fundedAt: string | null;
  bookingDeadline: string | null;
  completedAt: string | null;
  closedAt: string | null;
  createdAt: string;
  yours: boolean;
  // Owner only: held or used by the wish's bookings now, and how contributions ended up when it closed.
  spentMinutes?: string;
  consumedMinutes?: string;
  refundedMinutes?: string;
}

export interface Contribution {
  id: string;
  wishId: string;
  wishTitle: string;
  wishStatus: WishStatus;
  amountMinutes: string;
  consumedMinutes: string;
  refundedMinutes: string;
  stillInWishMinutes: string; // neither used nor given back (yet)
  createdAt: string;
  refundedAt: string | null;
}

export interface Page {
  limit: number;
  offset: number;
  hasMore: boolean;
}

// The database reports business rules as short messages (SQLSTATE P0001).
const BUSINESS_ERRORS: Record<string, HttpError> = {
  disabled: new HttpError(403, "ACCOUNT_DISABLED", "This account is disabled"),
  title: new HttpError(422, "INVALID_TITLE", "The title must be 1 to 150 characters"),
  description: new HttpError(422, "INVALID_DESCRIPTION", "The description must not be empty"),
  target: new HttpError(422, "INVALID_TARGET", "The target must be a positive number of minutes"),
  amount: new HttpError(422, "INVALID_AMOUNT", "The amount must be a positive number of minutes"),
  category: new HttpError(422, "CATEGORY_NOT_FOUND", "That category does not exist"),
  "active wish": new HttpError(409, "ACTIVE_WISH_EXISTS", "You already have an active wish"),
  cooldown: new HttpError(409, "WISH_COOLDOWN", "You cannot make a new wish yet after your last one closed"),
  "invalid gift": new HttpError(409, "WISH_NOT_OPEN", "Only another person's wish that is still fundraising can receive time"),
  overfund: new HttpError(409, "WISH_OVERFUNDED", "That would go over the wish's target"),
  insufficient: new HttpError(409, "INSUFFICIENT_CREDIT", "Not enough time credit"),
  "request id": new HttpError(409, "REQUEST_ID_REUSED", "This Idempotency-Key was already used for a different request"),
  "cannot cancel": new HttpError(409, "WISH_CANNOT_BE_CANCELLED", "A wish cannot be cancelled once any of its time has been used"),
  "open escrow": new HttpError(409, "WISH_HAS_OPEN_BOOKING", "A booking paid by this wish is still open"),
  // A stranger must not learn more than the public view shows.
  wish: new HttpError(404, "WISH_NOT_FOUND", "Wish not found"),
  unauthorized: new HttpError(404, "WISH_NOT_FOUND", "Wish not found"),
};

function toWishError(error: unknown): unknown {
  const message = getBusinessMessage(error);
  if (message && Object.hasOwn(BUSINESS_ERRORS, message)) return BUSINESS_ERRORS[message];
  // donate() uses SELECT ... STRICT, which reports an unknown wish as P0002.
  if (getPgCode(error) === "P0002") return BUSINESS_ERRORS.wish;
  return error; // anything else reaches the shared error middleware
}

function toWish(row: WishRow): Wish {
  const iso = (value: Date | null) => value?.toISOString() ?? null;
  const remaining = BigInt(row.target_minutes) - BigInt(row.contributed_minutes);
  return {
    id: row.id,
    categoryId: row.category_id,
    title: row.title,
    description: row.description,
    targetMinutes: row.target_minutes,
    status: row.status,
    contributedMinutes: row.contributed_minutes,
    remainingMinutes: remaining.toString(),
    contributorCount: row.contributor_count,
    fundraisingDeadline: row.fundraising_deadline.toISOString(),
    extensionCount: row.extension_count,
    fundedAt: iso(row.funded_at),
    bookingDeadline: iso(row.booking_deadline),
    completedAt: iso(row.completed_at),
    closedAt: iso(row.closed_at),
    createdAt: row.created_at.toISOString(),
    yours: row.is_mine,
    ...(row.is_mine && row.spent_minutes !== null ? { spentMinutes: row.spent_minutes } : {}),
    ...(row.is_mine && row.consumed_minutes !== null ? { consumedMinutes: row.consumed_minutes } : {}),
    ...(row.is_mine && row.refunded_minutes !== null ? { refundedMinutes: row.refunded_minutes } : {}),
  };
}

function toContribution(row: ContributionRow): Contribution {
  const rest = BigInt(row.amount_minutes) - BigInt(row.consumed_minutes) - BigInt(row.refunded_minutes);
  return {
    id: row.id,
    wishId: row.wish_id,
    wishTitle: row.wish_title,
    wishStatus: row.wish_status,
    amountMinutes: row.amount_minutes,
    consumedMinutes: row.consumed_minutes,
    refundedMinutes: row.refunded_minutes,
    stillInWishMinutes: rest.toString(),
    createdAt: row.created_at.toISOString(),
    refundedAt: row.refunded_at?.toISOString() ?? null,
  };
}

/** With a requestKey, a resend returns the wish that key already created instead of a conflict. */
export async function createWish(userId: string, input: CreateWishInput, requestKey: string | null): Promise<Wish> {
  try {
    const id = await createWishRow(userId, input.categoryId, input.title, input.description, input.targetMinutes, requestKey);
    return toWish(await findWish(userId, id));
  } catch (error) {
    throw toWishError(error);
  }
}

export async function getWish(userId: string, wishId: string): Promise<Wish> {
  try {
    return toWish(await findWish(userId, wishId));
  } catch (error) {
    throw toWishError(error);
  }
}

export async function listWishes(
  userId: string,
  { mine, status, categoryId, limit, offset }: ListWishesQuery,
): Promise<{ wishes: Wish[]; pagination: Page }> {
  try {
    // One extra row tells us whether another page exists.
    const rows = await findWishes(userId, mine, status ?? null, categoryId ?? null, limit + 1, offset);
    return { wishes: rows.slice(0, limit).map(toWish), pagination: { limit, offset, hasMore: rows.length > limit } };
  } catch (error) {
    throw toWishError(error);
  }
}

/** A resent request (same Idempotency-Key, same wish, same amount) returns the same result without charging again. */
export async function contribute(
  userId: string,
  wishId: string,
  requestId: string,
  amountMinutes: string,
): Promise<{ wish: Wish; contribution: Contribution }> {
  try {
    await contributeToWish(userId, wishId, amountMinutes, requestId);
    const [wish, mine] = await Promise.all([findWish(userId, wishId), findContributions(userId, wishId, requestId, 1, 0)]);
    const [row] = mine;
    if (!row) throw new Error("contribution was not saved");
    return { wish: toWish(wish), contribution: toContribution(row) };
  } catch (error) {
    throw toWishError(error);
  }
}

export async function cancelWish(userId: string, wishId: string): Promise<Wish> {
  try {
    await cancelWishById(userId, wishId);
    return toWish(await findWish(userId, wishId));
  } catch (error) {
    throw toWishError(error);
  }
}

export async function listContributions(
  userId: string,
  wishId: string | null,
  limit: number,
  offset: number,
): Promise<{ contributions: Contribution[]; pagination: Page }> {
  try {
    if (wishId) await findWish(userId, wishId); // an unknown wish is a 404, not an empty list
    const rows = await findContributions(userId, wishId, null, limit + 1, offset);
    return {
      contributions: rows.slice(0, limit).map(toContribution),
      pagination: { limit, offset, hasMore: rows.length > limit },
    };
  } catch (error) {
    throw toWishError(error);
  }
}
