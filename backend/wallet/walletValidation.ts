import { z } from "zod";
import { paginationShape } from "../validation/pagination.ts";

/** Query string for GET /api/wallet/transactions. Unknown parameters (such as userId) are rejected. */
export const transactionsQuerySchema = z.strictObject(paginationShape);

export type TransactionsQuery = z.output<typeof transactionsQuerySchema>;
