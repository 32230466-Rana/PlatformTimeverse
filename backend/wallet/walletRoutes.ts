import { Router } from "express";
import { authenticateToken } from "../middleware/authMiddleware.ts";
import { limitByMethod } from "../middleware/rateLimit.ts";
import { listTransactions, showBalance } from "./walletController.ts";

const router = Router();

router.use(authenticateToken, limitByMethod);
router.get("/", showBalance);
router.get("/transactions", listTransactions);

export default router;
