import type { Request, Response } from "express";
import { HttpError } from "../errors/HttpError.ts";
import { parseInput } from "../validation/validate.ts";
import type { AuthRequest } from "../middleware/authMiddleware.ts";
import { cancelWish, contribute, createWish, getWish, listContributions, listWishes } from "./wishService.ts";
import {
  contributeSchema,
  createWishSchema,
  emptyBodySchema,
  idempotencyHeaderSchema,
  listContributionsQuerySchema,
  listWishesQuerySchema,
  optionalIdempotencyHeaderSchema,
  wishParamsSchema,
} from "./wishValidation.ts";

// The acting user comes only from the verified token. authenticateToken sets it, but if a route
// were ever mounted without that middleware this fails closed instead of crashing.
function authenticatedUserId(req: Request): string {
  const userId = (req as AuthRequest).user?.id;
  if (!userId) throw new HttpError(401, "UNAUTHORIZED", "Authentication required");
  return userId;
}

// Express 5 passes rejected promises to the error middleware, so no try/catch is needed.
export async function create(req: Request, res: Response) {
  const { "idempotency-key": requestKey } = parseInput(optionalIdempotencyHeaderSchema, {
    "idempotency-key": req.header("idempotency-key"),
  });
  const input = parseInput(createWishSchema, req.body);
  res.status(201).json({ wish: await createWish(authenticatedUserId(req), input, requestKey ?? null) });
}

export async function list(req: Request, res: Response) {
  const query = parseInput(listWishesQuerySchema, req.query);
  res.json(await listWishes(authenticatedUserId(req), query));
}

export async function show(req: Request, res: Response) {
  const { id } = parseInput(wishParamsSchema, req.params);
  res.json({ wish: await getWish(authenticatedUserId(req), id) });
}

export async function contributeToWish(req: Request, res: Response) {
  const { id } = parseInput(wishParamsSchema, req.params);
  const { "idempotency-key": requestId } = parseInput(idempotencyHeaderSchema, {
    "idempotency-key": req.header("idempotency-key"),
  });
  const { amountMinutes } = parseInput(contributeSchema, req.body);
  res.status(201).json(await contribute(authenticatedUserId(req), id, requestId, amountMinutes));
}

export async function cancel(req: Request, res: Response) {
  const { id } = parseInput(wishParamsSchema, req.params);
  parseInput(emptyBodySchema, req.body);
  res.json({ wish: await cancelWish(authenticatedUserId(req), id) });
}

export async function myContributions(req: Request, res: Response) {
  const { limit, offset } = parseInput(listContributionsQuerySchema, req.query);
  res.json(await listContributions(authenticatedUserId(req), null, limit, offset));
}

export async function myContributionsToWish(req: Request, res: Response) {
  const { id } = parseInput(wishParamsSchema, req.params);
  const { limit, offset } = parseInput(listContributionsQuerySchema, req.query);
  res.json(await listContributions(authenticatedUserId(req), id, limit, offset));
}
