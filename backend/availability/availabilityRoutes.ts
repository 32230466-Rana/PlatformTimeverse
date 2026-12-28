import { Router } from "express";
import { authenticateToken } from "../middleware/authMiddleware.ts";
import { limitByMethod } from "../middleware/rateLimit.ts";
import { create, listForProvider, listMine, remove } from "./availabilityController.ts";

const router = Router();

// Anyone may read a provider's future slots; only the signed-in provider changes their own.
router.get("/users/:id/availability", listForProvider);
router.get("/me/availability", authenticateToken, limitByMethod, listMine);
router.post("/me/availability", authenticateToken, limitByMethod, create);
router.delete("/me/availability/:id", authenticateToken, limitByMethod, remove);

export default router;
