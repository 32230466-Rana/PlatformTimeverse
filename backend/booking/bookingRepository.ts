import { pool } from "../db.ts";
import type { BookingStatus } from "./bookingValidation.ts";

/** One booking as returned by tv.booking_list / tv.booking_details. bigint columns arrive as strings. */
export interface BookingRow {
  id: string;
  service_id: string;
  provider_id: string;
  consumer_id: string;
  wish_id: string | null;
  start_at: Date;
  end_at: Date;
  cost_minutes: string;
  status: BookingStatus;
  acceptance_deadline: Date;
  created_at: Date;
  cancelled_by: string | null;
  cancelled_at: Date | null;
  completed_at: Date | null;
  my_role: "consumer" | "provider";
}

/** One row of tv.booking_cancellation. bigint columns arrive as strings, numeric as a string. */
export interface CancellationRow {
  is_final: boolean;
  cost: string;
  penalty_pct: number;
  penalty: string;
  refund: string;
  refund_to: "WALLET" | "WISH" | null;
  rule: "PROVIDER_CANCELLED" | "GRACE_PERIOD" | "TIME_LEFT_TIER";
  hours_left: string;
  calculated_at: Date;
}

/** One row of tv.booking_history. */
export interface HistoryRow {
  old_status: BookingStatus | null;
  new_status: BookingStatus;
  changed_by_role: "consumer" | "provider" | "admin" | "system";
  reason: string | null;
  created_at: Date;
}

/** One row of tv.booking_completion. */
export interface CompletionRow {
  status: BookingStatus;
  end_at: Date;
  report_deadline: Date | null;
  window_open: boolean;
  provider_confirmed_at: Date | null;
  consumer_confirmed_at: Date | null;
  provider_no_report_at: Date | null;
  consumer_no_report_at: Date | null;
  completed_at: Date | null;
  my_role: "consumer" | "provider";
}

export type ReservationStatus = "RESERVED" | "FROZEN" | "RELEASED" | "REFUNDED" | "SPLIT";

/** One row of tv.booking_escrow. bigint columns arrive as strings. */
export interface EscrowRow {
  amount: string;
  status: ReservationStatus;
  provider_credit: string;
  refunded: string;
  funded_by: "WALLET" | "WISH" | null;
  created_at: Date;
  settled_at: Date | null;
}

/** The single row of tv.reserved_credits. */
export interface ReservedCreditsRow {
  open_holds: number;
  reserved_minutes: string;
}

// Writes go through the TV-18 wrappers; the database does all pricing, locking and escrow.
export async function requestBooking(
  userId: string,
  serviceId: string,
  providerId: string,
  startAt: Date,
  requestId: string,
  wishId: string | null,
): Promise<void> {
  await pool.query("SELECT tv.request_booking($1, $2, $3, $4, $5, $6)", [
    userId, serviceId, providerId, startAt, requestId, wishId,
  ]);
}

/** The commands the API may send through tv.act_on_booking. act() decides who may run each one. */
export type BookingAction = "accept" | "reject" | "confirm" | "no_report";

export async function actOnBooking(userId: string, bookingId: string, action: BookingAction): Promise<void> {
  await pool.query("SELECT tv.act_on_booking($1, $2, $3)", [userId, bookingId, action]);
}

// Cancelling has its own wrapper so the optional reason reaches the status history (TV-31).
export async function cancelBookingById(userId: string, bookingId: string, reason: string | null): Promise<void> {
  await pool.query("SELECT tv.cancel_booking($1, $2, $3)", [userId, bookingId, reason]);
}

export async function findCancellation(userId: string, bookingId: string): Promise<CancellationRow> {
  const { rows } = await pool.query<CancellationRow>(
    `SELECT is_final, cost, penalty_pct, penalty, refund, refund_to, rule, hours_left, calculated_at
     FROM tv.booking_cancellation($1, $2)`,
    [userId, bookingId],
  );
  const [row] = rows;
  if (!row) throw new Error("booking_cancellation returned no row");
  return row;
}

export async function findBooking(userId: string, bookingId: string): Promise<BookingRow> {
  const { rows } = await pool.query<BookingRow>(
    "SELECT * FROM tv.booking_details($1, $2)",
    [userId, bookingId],
  );
  const [row] = rows;
  if (!row) throw new Error("booking_details returned no row");
  return row;
}

export async function findBookings(
  userId: string,
  role: string | null,
  status: string | null,
  limit: number,
  offset: number,
): Promise<BookingRow[]> {
  const { rows } = await pool.query<BookingRow>(
    "SELECT * FROM tv.booking_list($1, $2, $3, $4, $5)",
    [userId, role, status, limit, offset],
  );
  return rows;
}

async function firstRow<T extends object>(sql: string, params: unknown[], name: string): Promise<T> {
  const { rows } = await pool.query<T>(sql, params);
  const [row] = rows;
  if (!row) throw new Error(name + " returned no row");
  return row;
}

export async function findHistory(userId: string, bookingId: string): Promise<HistoryRow[]> {
  const { rows } = await pool.query<HistoryRow>(
    "SELECT old_status, new_status, changed_by_role, reason, created_at FROM tv.booking_history($1, $2)",
    [userId, bookingId],
  );
  return rows;
}

export function findCompletion(userId: string, bookingId: string): Promise<CompletionRow> {
  return firstRow<CompletionRow>(
    `SELECT status, end_at, report_deadline, window_open, provider_confirmed_at, consumer_confirmed_at,
            provider_no_report_at, consumer_no_report_at, completed_at, my_role
     FROM tv.booking_completion($1, $2)`,
    [userId, bookingId],
    "booking_completion",
  );
}

export function findEscrow(userId: string, bookingId: string): Promise<EscrowRow> {
  return firstRow<EscrowRow>(
    "SELECT amount, status, provider_credit, refunded, funded_by, created_at, settled_at FROM tv.booking_escrow($1, $2)",
    [userId, bookingId],
    "booking_escrow",
  );
}

export function findReservedCredits(userId: string): Promise<ReservedCreditsRow> {
  return firstRow<ReservedCreditsRow>("SELECT open_holds, reserved_minutes FROM tv.reserved_credits($1)", [userId], "reserved_credits");
}
