import { Router, type Request, type RequestHandler } from 'express';
import type { Pool } from 'pg';
import { authorizeRoles, type AuthRequest } from '../middleware/authMiddleware.ts';
import { ReviewService } from '../reviews/reviewService.ts';
import { createReviewController } from '../reviews/reviewController.ts';
import { createReviewRouter } from '../reviews/reviewRoutes.ts';
import { ChatService } from '../chat/chatService.ts';
import { createChatController } from '../chat/chatController.ts';
import { createChatRouter } from '../chat/chatRoutes.ts';
import { DisputeService } from '../disputes/disputeService.ts';
import { createDisputeController } from '../disputes/disputeController.ts';
import { createDisputeRouter } from '../disputes/disputeRoutes.ts';
import { NotificationService } from '../notifications/notificationService.ts';
import { createNotificationController } from '../notifications/notificationController.ts';
import { createNotificationRouter } from '../notifications/notificationRoutes.ts';
import { AuditService } from '../audit/auditService.ts';
import { createAuditController } from '../audit/auditController.ts';
import { createAuditRouter } from '../audit/auditRoutes.ts';

// Wires the trust and communication modules to the shared runtime pool.
// Identity comes only from the verified access token that authenticateToken
// stored on the request. The database re-checks the actor and the ADMIN role.
//
// The evidence module is deliberately not mounted here: it needs a private
// storage adapter, and none exists in the repository yet.
export function createTrustRouter(db: Pool, requireAuth: RequestHandler): Router {
  const requireAdmin = authorizeRoles('ADMIN') as unknown as RequestHandler;

  function session(req: Request) {
    const user = (req as AuthRequest).user;
    if (!user) return null;
    if (user.role !== 'USER' && user.role !== 'ADMIN') return null;
    return { id: user.id, role: user.role } as const;
  }
  const actorId = (req: Request) => (req as AuthRequest).user?.id ?? null;

  const router = Router();
  router.use(createReviewRouter(createReviewController(new ReviewService(db), actorId), requireAuth));
  router.use(createChatRouter(createChatController(new ChatService(db), session), requireAuth, requireAdmin));
  router.use(createDisputeRouter(createDisputeController(new DisputeService(db), session), requireAuth, requireAdmin));
  router.use(createNotificationRouter(createNotificationController(new NotificationService(db), actorId), requireAuth));
  router.use(createAuditRouter(createAuditController(new AuditService(db), session), requireAuth, requireAdmin));
  return router;
}
