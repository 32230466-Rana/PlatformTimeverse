import { HttpError } from "../errors/HttpError.ts";
import { getBusinessMessage, getPgCode, isPgError } from "../errors/pgError.ts";
import {
  actOnBooking,
  cancelBookingById,
  findBooking,
  findBookings,
  findCancellation,
  findCompletion,
  findEscrow,
  findHistory,
  findReservedCredits,
  requestBooking,
  type BookingAction,
  type BookingRow,
  type CancellationRow,
  type CompletionRow,
  type EscrowRow,
  type HistoryRow,
} from "./bookingRepository.ts";
import type { BookingStatus, CreateBookingInput, ListBookingsQuery } from "./bookingValidation.ts";

export interface Booking {
  id: string;
  serviceId: string;
  providerId: string;
  consumerId: string;
  wishId: string | null;
  startAt: string;
  endAt: string;
  costMinutes: string; // bigint, kept as a string
  status: BookingStatus;
  acceptanceDeadline: string;
  createdAt: string;
  cancelledBy: string | null;
  cancelledAt: string | null;
  completedAt: string | null;
  yourRole: "consumer" | "provider";
}

/** What cancelling costs (preview, is_final false) or what it cost (settled, is_final true). */
export interface Cancellation {
  final: boolean;
  costMinutes: string;
  penaltyPercentage: number;
  penaltyMinutes: string; // the provider's share, rounded down
  refundMinutes: string; // the rest goes back to the consumer's wallet or wish
  refundTo: "WALLET" | "WISH" | null; // shown to the consumer only
  rule: CancellationRow["rule"];
  hoursLeft: number;
  calculatedAt: string;
  note?: string;
}

export interface HistoryEntry {
  from: BookingStatus | null;
  to: BookingStatus;
  by: HistoryRow["changed_by_role"];
  reason: string | null;
  at: string;
}

/** Who has confirmed that the service took place, and whether the report window is still open. */
export interface Completion {
  status: BookingStatus;
  endAt: string;
  reportDeadline: string | null;
  windowOpen: boolean;
  providerConfirmedAt: string | null;
  consumerConfirmedAt: string | null;
  providerNoReportAt: string | null;
  consumerNoReportAt: string | null;
  completedAt: string | null;
  yourRole: "consumer" | "provider";
}

/** The credits held for one booking and what happened to them. */
export interface Escrow {
  amountMinutes: string;
  status: EscrowRow["status"];
  providerCreditMinutes: string;
  refundedMinutes: string;
  fundedBy: EscrowRow["funded_by"]; // shown to the consumer only
  createdAt: string;
  settledAt: string | null;
}

export interface ReservedCredits {
  openHolds: number;
  reservedMinutes: string;
}

export interface BookingPage {
  bookings: Booking[];
  pagination: { limit: number; offset: number; hasMore: boolean };
}

// The database reports business rules as short messages (SQLSTATE P0001).
const BUSINESS_ERRORS: Record<string, HttpError> = {
  disabled: new HttpError(403, "ACCOUNT_DISABLED", "This account is disabled"),
  service: new HttpError(422, "SERVICE_UNAVAILABLE", "The service or provider is unavailable, or the start time is not in the future"),
  availability: new HttpError(409, "PROVIDER_UNAVAILABLE", "The provider is not available for that whole time"),
  overlap: new HttpError(409, "BOOKING_OVERLAP", "This time overlaps another booking"),
  insufficient: new HttpError(409, "INSUFFICIENT_CREDIT", "Not enough time credit"),
  "wish unavailable": new HttpError(409, "WISH_UNAVAILABLE", "The wish cannot pay for this booking"),
  "request id": new HttpError(409, "REQUEST_ID_REUSED", "This Idempotency-Key was already used for a different request"),
  cancellation: new HttpError(409, "CANCELLATION_NOT_ALLOWED", "A booking can be cancelled only before it starts, and a requested booking only before its acceptance deadline"),
  reason: new HttpError(422, "INVALID_REASON", "The reason must be at most 500 characters"),
  window: new HttpError(409, "COMPLETION_WINDOW_CLOSED", "Completion can be confirmed only after the booking ends and before the reporting deadline"),
  confirmed: new HttpError(409, "ALREADY_CONFIRMED", "You have already confirmed this booking"),
  "confirm first": new HttpError(409, "CONFIRMATION_REQUIRED", "Both people must confirm completion before declaring that there is nothing to report"),
  settled: new HttpError(409, "ALREADY_SETTLED", "The credits for this booking were already settled"),
  request: new HttpError(409, "BOOKING_NOT_PENDING", "Only the provider can accept or reject a booking, and only while it is still requested and before its deadline"),
  // A stranger must not learn whether a booking exists.
  booking: new HttpError(404, "BOOKING_NOT_FOUND", "Booking not found"),
  unauthorized: new HttpError(404, "BOOKING_NOT_FOUND", "Booking not found"),
};

function toBookingError(error: unknown): unknown {
  const message = getBusinessMessage(error);
  if (message && Object.hasOwn(BUSINESS_ERRORS, message)) return BUSINESS_ERRORS[message];

  // act() uses SELECT ... STRICT, which reports an unknown booking as P0002.
  if (getPgCode(error) === "P0002") return BUSINESS_ERRORS.booking;

  // bookings_check forbids provider = consumer.
  if (isPgError(error) && error.code === "23514" && error.constraint === "bookings_check") {
    return new HttpError(422, "OWN_SERVICE", "You cannot book your own service");
  }
  return error; // anything else reaches the shared error middleware
}

function toBooking(row: BookingRow): Booking {
  return {
    id: row.id,
    serviceId: row.service_id,
    providerId: row.provider_id,
    consumerId: row.consumer_id,
    wishId: row.wish_id,
    startAt: row.start_at.toISOString(),
    endAt: row.end_at.toISOString(),
    costMinutes: row.cost_minutes,
    status: row.status,
    acceptanceDeadline: row.acceptance_deadline.toISOString(),
    createdAt: row.created_at.toISOString(),
    cancelledBy: row.cancelled_by,
    cancelledAt: row.cancelled_at?.toISOString() ?? null,
    completedAt: row.completed_at?.toISOString() ?? null,
    yourRole: row.my_role,
  };
}

function toCancellation(row: CancellationRow): Cancellation {
  return {
    final: row.is_final,
    costMinutes: row.cost,
    penaltyPercentage: row.penalty_pct,
    penaltyMinutes: row.penalty,
    refundMinutes: row.refund,
    refundTo: row.refund_to,
    rule: row.rule,
    hoursLeft: Number(row.hours_left),
    calculatedAt: row.calculated_at.toISOString(),
    ...(row.is_final ? {} : { note: "This is a preview. The final amount is calculated when the booking is cancelled and may change." }),
  };
}

export async function createBooking(
  userId: string,
  requestId: string,
  input: CreateBookingInput,
): Promise<Booking> {
  try {
    await requestBooking(userId, input.serviceId, input.providerId, input.startAt, requestId, input.wishId ?? null);
    return toBooking(await findBooking(userId, requestId));
  } catch (error) {
    throw toBookingError(error);
  }
}

function toCompletion(row: CompletionRow): Completion {
  const iso = (value: Date | null) => value?.toISOString() ?? null;
  return {
    status: row.status,
    endAt: row.end_at.toISOString(),
    reportDeadline: iso(row.report_deadline),
    windowOpen: row.window_open,
    providerConfirmedAt: iso(row.provider_confirmed_at),
    consumerConfirmedAt: iso(row.consumer_confirmed_at),
    providerNoReportAt: iso(row.provider_no_report_at),
    consumerNoReportAt: iso(row.consumer_no_report_at),
    completedAt: iso(row.completed_at),
    yourRole: row.my_role,
  };
}

export async function respond(
  userId: string,
  bookingId: string,
  action: Extract<BookingAction, "accept" | "reject">,
): Promise<Booking> {
  try {
    await actOnBooking(userId, bookingId, action);
    return toBooking(await findBooking(userId, bookingId));
  } catch (error) {
    throw toBookingError(error);
  }
}

/** "confirm": the service took place. "no_report": nothing to report, so the credits can be released. */
export async function completeStep(
  userId: string,
  bookingId: string,
  action: Extract<BookingAction, "confirm" | "no_report">,
): Promise<{ booking: Booking; completion: Completion }> {
  try {
    await actOnBooking(userId, bookingId, action);
    const [booking, completion] = await Promise.all([findBooking(userId, bookingId), findCompletion(userId, bookingId)]);
    return { booking: toBooking(booking), completion: toCompletion(completion) };
  } catch (error) {
    throw toBookingError(error);
  }
}

export async function getCompletion(userId: string, bookingId: string): Promise<Completion> {
  try {
    return toCompletion(await findCompletion(userId, bookingId));
  } catch (error) {
    throw toBookingError(error);
  }
}

export async function getHistory(userId: string, bookingId: string): Promise<HistoryEntry[]> {
  try {
    const rows = await findHistory(userId, bookingId);
    return rows.map((row) => ({
      from: row.old_status,
      to: row.new_status,
      by: row.changed_by_role,
      reason: row.reason,
      at: row.created_at.toISOString(),
    }));
  } catch (error) {
    throw toBookingError(error);
  }
}

export async function getEscrow(userId: string, bookingId: string): Promise<Escrow> {
  try {
    const row = await findEscrow(userId, bookingId);
    return {
      amountMinutes: row.amount,
      status: row.status,
      providerCreditMinutes: row.provider_credit,
      refundedMinutes: row.refunded,
      fundedBy: row.funded_by,
      createdAt: row.created_at.toISOString(),
      settledAt: row.settled_at?.toISOString() ?? null,
    };
  } catch (error) {
    throw toBookingError(error);
  }
}

export async function getReservedCredits(userId: string): Promise<ReservedCredits> {
  try {
    const row = await findReservedCredits(userId);
    return { openHolds: row.open_holds, reservedMinutes: row.reserved_minutes };
  } catch (error) {
    throw toBookingError(error);
  }
}

export async function previewCancellation(userId: string, bookingId: string): Promise<Cancellation> {
  try {
    return toCancellation(await findCancellation(userId, bookingId));
  } catch (error) {
    throw toBookingError(error);
  }
}

export async function cancelBooking(
  userId: string,
  bookingId: string,
  reason: string | null,
): Promise<{ booking: Booking; cancellation: Cancellation }> {
  try {
    await cancelBookingById(userId, bookingId, reason);
    // The booking is now CANCELLED, so this returns the amounts that were actually settled.
    const [booking, cancellation] = await Promise.all([
      findBooking(userId, bookingId),
      findCancellation(userId, bookingId),
    ]);
    return { booking: toBooking(booking), cancellation: toCancellation(cancellation) };
  } catch (error) {
    throw toBookingError(error);
  }
}

export async function getBooking(userId: string, bookingId: string): Promise<Booking> {
  try {
    return toBooking(await findBooking(userId, bookingId));
  } catch (error) {
    throw toBookingError(error);
  }
}

export async function listBookings(
  userId: string,
  { role, status, limit, offset }: ListBookingsQuery,
): Promise<BookingPage> {
  try {
    // One extra row tells us whether another page exists.
    const rows = await findBookings(userId, role ?? null, status ?? null, limit + 1, offset);
    return {
      bookings: rows.slice(0, limit).map(toBooking),
      pagination: { limit, offset, hasMore: rows.length > limit },
    };
  } catch (error) {
    throw toBookingError(error);
  }
}
