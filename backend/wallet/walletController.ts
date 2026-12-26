import type { Request, Response } from "express";
import { HttpError } from "../errors/HttpError.ts";
import { parseInput } from "../validation/validate.ts";
import type { AuthRequest } from "../middleware/authMiddleware.ts";
import { getBalance, getTransactions } from "./walletService.ts";
import { transactionsQuerySchema } from "./walletValidation.ts";

// The user id comes only from the verified token. authenticateToken sets it, but if the
// route were ever mounted without that middleware this fails closed instead of crashing.
function authenticatedUserId(req: Request): string {
  const userId = (req as AuthRequest).user?.id;
  if (!userId) throw new HttpError(401, "UNAUTHORIZED", "Authentication required");
  return userId;
}

// Express 5 passes rejected promises to the error middleware, so no try/catch is needed.
export async function showBalance(req: Request, res: Response) {
  res.json(await getBalance(authenticatedUserId(req)));
}

export async function listTransactions(req: Request, res: Response) {
  const query = parseInput(transactionsQuerySchema, req.query);
  res.json(await getTransactions(authenticatedUserId(req), query));
}
