import { Router } from "express";
import { authenticateToken } from "../middleware/authMiddleware.ts";
import { limitByMethod, limitWishCreation } from "../middleware/rateLimit.ts";
import { cancel, contributeToWish, create, list, myContributions, myContributionsToWish, show } from "./wishController.ts";

const router = Router();

router.use(authenticateToken, limitByMethod);
router.post("/", limitWishCreation, create);
router.get("/", list);
// Fixed paths first, so "my-contributions" is never read as a wish id.
router.get("/my-contributions", myContributions);
router.get("/:id", show);
router.post("/:id/contributions", contributeToWish);
router.get("/:id/contributions", myContributionsToWish);
router.post("/:id/cancel", cancel);

export default router;
