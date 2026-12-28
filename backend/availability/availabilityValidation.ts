import { z } from "zod";

// A slot is a half-open [startAt, endAt) interval in which the provider accepts sessions.
// Both ends carry an offset; the database stores UTC and the API returns UTC.
export const createSlotSchema = z
  .strictObject({
    startAt: z.iso.datetime({ offset: true }).transform((value) => new Date(value)),
    endAt: z.iso.datetime({ offset: true }).transform((value) => new Date(value)),
  })
  .refine((slot) => slot.endAt > slot.startAt, { message: "endAt must be after startAt", path: ["endAt"] });

export const slotParamsSchema = z.strictObject({ id: z.uuid() });
export const providerParamsSchema = z.strictObject({ id: z.uuid() });

export type CreateSlotInput = z.output<typeof createSlotSchema>;
