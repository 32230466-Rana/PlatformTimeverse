import type { Request, Response } from "express";
import { HttpError } from "../errors/HttpError.ts";
import { parseInput } from "../validation/validate.ts";
import type { AuthRequest } from "../middleware/authMiddleware.ts";
import {
  cancelBooking,
  completeStep,
  createBooking,
  getBooking,
  getCompletion,
  getEscrow,
  getHistory,
  getReservedCredits,
  listBookings,
  previewCancellation,
  respond,
} from "./bookingService.ts";
import {
  bookingParamsSchema,
  cancelBodySchema,
  createBookingSchema,
  emptyBodySchema,
  idempotencyHeaderSchema,
  listBookingsQuerySchema,
} from "./bookingValidation.ts";

// The acting user comes only from the verified token. authenticateToken sets it, but if a route
// were ever mounted without that middleware this fails closed instead of crashing.
function authenticatedUserId(req: Request): string {
  const userId = (req as AuthRequest).user?.id;
  if (!userId) throw new HttpError(401, "UNAUTHORIZED", "Authentication required");
  return userId;
}

// Express 5 passes rejected promises to the error middleware, so no try/catch is needed.
export async function create(req: Request, res: Response) {
  const { "idempotency-key": requestId } = parseInput(idempotencyHeaderSchema, {
    "idempotency-key": req.header("idempotency-key"),
  });
  const input = parseInput(createBookingSchema, req.body);
  res.status(201).json({ booking: await createBooking(authenticatedUserId(req), requestId, input) });
}

export async function list(req: Request, res: Response) {
  const query = parseInput(listBookingsQuerySchema, req.query);
  res.json(await listBookings(authenticatedUserId(req), query));
}

export async function show(req: Request, res: Response) {
  const { id } = parseInput(bookingParamsSchema, req.params);
  res.json({ booking: await getBooking(authenticatedUserId(req), id) });
}

export async function accept(req: Request, res: Response) {
  const { id } = parseInput(bookingParamsSchema, req.params);
  res.json({ booking: await respond(authenticatedUserId(req), id, "accept") });
}

export async function reject(req: Request, res: Response) {
  const { id } = parseInput(bookingParamsSchema, req.params);
  res.json({ booking: await respond(authenticatedUserId(req), id, "reject") });
}

export async function cancellation(req: Request, res: Response) {
  const { id } = parseInput(bookingParamsSchema, req.params);
  res.json({ cancellation: await previewCancellation(authenticatedUserId(req), id) });
}

export async function cancel(req: Request, res: Response) {
  const { id } = parseInput(bookingParamsSchema, req.params);
  const body = parseInput(cancelBodySchema, req.body);
  res.json(await cancelBooking(authenticatedUserId(req), id, body?.reason || null));
}

export async function confirm(req: Request, res: Response) {
  const { id } = parseInput(bookingParamsSchema, req.params);
  parseInput(emptyBodySchema, req.body);
  res.json(await completeStep(authenticatedUserId(req), id, "confirm"));
}

export async function noReport(req: Request, res: Response) {
  const { id } = parseInput(bookingParamsSchema, req.params);
  parseInput(emptyBodySchema, req.body);
  res.json(await completeStep(authenticatedUserId(req), id, "no_report"));
}

export async function completion(req: Request, res: Response) {
  const { id } = parseInput(bookingParamsSchema, req.params);
  res.json({ completion: await getCompletion(authenticatedUserId(req), id) });
}

export async function history(req: Request, res: Response) {
  const { id } = parseInput(bookingParamsSchema, req.params);
  res.json({ history: await getHistory(authenticatedUserId(req), id) });
}

export async function escrow(req: Request, res: Response) {
  const { id } = parseInput(bookingParamsSchema, req.params);
  res.json({ escrow: await getEscrow(authenticatedUserId(req), id) });
}

export async function reservedCredits(req: Request, res: Response) {
  res.json({ reserved: await getReservedCredits(authenticatedUserId(req)) });
}
