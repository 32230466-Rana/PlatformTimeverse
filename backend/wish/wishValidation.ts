import { z } from "zod";
import { paginationShape } from "../validation/pagination.ts";

/** The wish_status enum, in the database's own order. A test compares this list with enum_range. */
export const wishStatuses = ["FUNDRAISING", "FUNDED", "IN_USE", "COMPLETED", "CANCELLED", "EXPIRED"] as const;
export type WishStatus = (typeof wishStatuses)[number];

// A whole number of minutes. Digits only (no sign, no leading zero) and at most 15 of them, so the
// value is always exact in JSON and well inside PostgreSQL's bigint. It is passed on as a string.
const minutes = z
  .union([z.string(), z.number()])
  .transform((value) => String(value))
  .pipe(z.string().regex(/^[1-9][0-9]{0,14}$/, "must be a positive whole number of minutes"));

const noNul = (value: string) => !value.includes("\u0000");

// The server sets the fundraising deadline; the client never sends one, nor a status.
export const createWishSchema = z.strictObject({
  categoryId: z.uuid(),
  title: z.string().trim().min(1).max(150).refine(noNul, "must not contain null characters"),
  description: z.string().trim().min(1).max(2000).refine(noNul, "must not contain null characters"),
  targetMinutes: minutes,
});

export const contributeSchema = z.strictObject({ amountMinutes: minutes });

// The Idempotency-Key header becomes the contribution id, so a resend names the same contribution.
export const idempotencyHeaderSchema = z.object({ "idempotency-key": z.uuid() });
// Creating a wish accepts the same header but does not require it, so existing clients keep working.
export const optionalIdempotencyHeaderSchema = z.object({ "idempotency-key": z.uuid().optional() });

export const wishParamsSchema = z.strictObject({ id: z.uuid() });
export const emptyBodySchema = z.strictObject({}).optional();

export const listWishesQuerySchema = z.strictObject({
  ...paginationShape,
  mine: z.enum(["true", "false"]).default("false").transform((value) => value === "true"),
  status: z.enum(wishStatuses).optional(),
  categoryId: z.uuid().optional(),
});

export const listContributionsQuerySchema = z.strictObject({ ...paginationShape });

export type CreateWishInput = z.output<typeof createWishSchema>;
export type ListWishesQuery = z.output<typeof listWishesQuerySchema>;
