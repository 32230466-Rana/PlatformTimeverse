import { z } from "zod";
import { paginationShape } from "../validation/pagination.ts";

/** The booking_status enum, in the database's own order. A test compares this list with enum_range. */
export const bookingStatuses = [
  "REQUESTED", "CONFIRMED", "REJECTED", "EXPIRED", "CANCELLED",
  "AWAITING_COMPLETION", "UNDER_REVIEW", "DISPUTED", "COMPLETED",
] as const;
export type BookingStatus = (typeof bookingStatuses)[number];

// Price, end time and deadline are never accepted from the client: the database derives them.
export const createBookingSchema = z.strictObject({
  serviceId: z.uuid(),
  providerId: z.uuid(),
  startAt: z.iso.datetime({ offset: true }).transform((value) => new Date(value)),
  wishId: z.uuid().optional(),
});

// The Idempotency-Key header becomes the booking id, so a resend names the same booking.
export const idempotencyHeaderSchema = z.object({ "idempotency-key": z.uuid() });

// Cancelling may carry a reason (saved in the status history). A NUL character cannot be stored
// by PostgreSQL, so it is refused here instead of surfacing as a server error.
export const cancelBodySchema = z
  .strictObject({
    reason: z.string().trim().max(500).regex(/^[^\u0000]*$/, "must not contain null characters").optional(),
  })
  .optional();

// Confirming completion and declaring "no report" take no body.
export const emptyBodySchema = z.strictObject({}).optional();

export const bookingParamsSchema = z.strictObject({ id: z.uuid() });

export const listBookingsQuerySchema = z.strictObject({
  ...paginationShape,
  role: z.enum(["consumer", "provider"]).optional(),
  status: z.enum(bookingStatuses).optional(),
});

export type CancelBody = z.output<typeof cancelBodySchema>;
export type CreateBookingInput = z.output<typeof createBookingSchema>;
export type ListBookingsQuery = z.output<typeof listBookingsQuerySchema>;
