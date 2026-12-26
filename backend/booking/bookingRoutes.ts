import { Router } from "express";
import { authenticateToken } from "../middleware/authMiddleware.ts";
import { limitByMethod } from "../middleware/rateLimit.ts";
import {
  accept,
  cancel,
  cancellation,
  completion,
  confirm,
  create,
  escrow,
  history,
  list,
  noReport,
  reject,
  reservedCredits,
  show,
} from "./bookingController.ts";

const router = Router();

router.use(authenticateToken, limitByMethod);
router.post("/", create);
router.get("/", list);
// Fixed paths first, so "reserved-credits" is never read as a booking id.
router.get("/reserved-credits", reservedCredits);
router.get("/:id", show);
router.post("/:id/accept", accept);
router.post("/:id/reject", reject);
router.get("/:id/cancellation", cancellation);
router.post("/:id/cancel", cancel);
router.post("/:id/confirm", confirm);
router.post("/:id/no-report", noReport);
router.get("/:id/completion", completion);
router.get("/:id/history", history);
router.get("/:id/escrow", escrow);

export default router;
