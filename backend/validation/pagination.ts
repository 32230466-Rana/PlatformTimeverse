import { z } from "zod";

// Query values are strings. Accept only plain decimal digits, so ambiguous forms are rejected
// instead of being silently converted by Number(): "", " 5", "+5", "5.0", "1e1", "0x10", "05".
const wholeNumber = z
  .string()
  .regex(/^(0|[1-9][0-9]{0,6})$/, "must be a whole number written in plain digits")
  .transform(Number);

/** Shared query-string fields for paged lists. Add to a z.strictObject so unknown parameters are rejected. */
export const paginationShape = {
  limit: wholeNumber.pipe(z.number().min(1).max(100)).default(20),
  offset: wholeNumber.pipe(z.number().max(100_000)).default(0),
};
