import type { Request, Response } from "express";
import { HttpError } from "../errors/HttpError.ts";
import { parseInput } from "../validation/validate.ts";
import type { AuthRequest } from "../middleware/authMiddleware.ts";
import { addSlot, listSlots, removeSlot } from "./availabilityService.ts";
import { createSlotSchema, providerParamsSchema, slotParamsSchema } from "./availabilityValidation.ts";

function authenticatedUserId(req: Request): string {
  const userId = (req as AuthRequest).user?.id;
  if (!userId) throw new HttpError(401, "UNAUTHORIZED", "Authentication required");
  return userId;
}

// GET /api/users/:id/availability (public: what a consumer may book)
export async function listForProvider(req: Request, res: Response) {
  const { id } = parseInput(providerParamsSchema, req.params);
  res.json({ slots: await listSlots(id) });
}

// GET /api/me/availability
export async function listMine(req: Request, res: Response) {
  res.json({ slots: await listSlots(authenticatedUserId(req)) });
}

// POST /api/me/availability
export async function create(req: Request, res: Response) {
  const input = parseInput(createSlotSchema, req.body);
  res.status(201).json({ slot: await addSlot(authenticatedUserId(req), input) });
}

// DELETE /api/me/availability/:id
export async function remove(req: Request, res: Response) {
  const { id } = parseInput(slotParamsSchema, req.params);
  await removeSlot(authenticatedUserId(req), id);
  res.status(204).send();
}
