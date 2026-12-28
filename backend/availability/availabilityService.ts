import { pool } from "../db.ts";
import { HttpError } from "../errors/HttpError.ts";
import { getBusinessMessage, getPgCode } from "../errors/pgError.ts";
import type { CreateSlotInput } from "./availabilityValidation.ts";

export interface Slot {
  id: string;
  providerId: string;
  startAt: string;
  endAt: string;
  createdAt: string;
}

interface SlotRow {
  id: string;
  provider_id: string;
  start_at: Date;
  end_at: Date;
  created_at: Date;
}

const BUSINESS_ERRORS: Record<string, HttpError> = {
  disabled: new HttpError(403, "ACCOUNT_DISABLED", "This account is disabled"),
  range: new HttpError(422, "INVALID_RANGE", "The slot must end after it starts and span at most a year"),
  past: new HttpError(422, "SLOT_IN_PAST", "The slot must end in the future"),
  overlap: new HttpError(409, "SLOT_OVERLAP", "This slot overlaps one you already published"),
  booked: new HttpError(409, "SLOT_IN_USE", "A requested or confirmed booking still needs this slot"),
};

function toSlot(row: SlotRow): Slot {
  return {
    id: row.id,
    providerId: row.provider_id,
    startAt: row.start_at.toISOString(),
    endAt: row.end_at.toISOString(),
    createdAt: row.created_at.toISOString(),
  };
}

function toError(error: unknown): unknown {
  const message = getBusinessMessage(error);
  if (message && BUSINESS_ERRORS[message]) return BUSINESS_ERRORS[message];
  if (getPgCode(error) === "P0002") return new HttpError(404, "SLOT_NOT_FOUND", "No such availability slot");
  return error;
}

export async function listSlots(providerId: string): Promise<Slot[]> {
  const { rows } = await pool.query<SlotRow>("SELECT * FROM tv.availability_for($1)", [providerId]);
  return rows.map(toSlot);
}

export async function addSlot(userId: string, input: CreateSlotInput): Promise<Slot> {
  try {
    const { rows } = await pool.query<SlotRow>("SELECT * FROM tv.add_availability($1, $2, $3)", [userId, input.startAt, input.endAt]);
    const [row] = rows;
    if (!row) throw new Error("add_availability returned no row");
    return toSlot(row);
  } catch (error) {
    throw toError(error);
  }
}

export async function removeSlot(userId: string, slotId: string): Promise<void> {
  try {
    await pool.query("SELECT tv.remove_availability($1, $2)", [userId, slotId]);
  } catch (error) {
    throw toError(error);
  }
}
