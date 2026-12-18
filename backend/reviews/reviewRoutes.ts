import { Router, type RequestHandler } from 'express';
import type { createReviewController } from './reviewController.ts';

export function createReviewRouter(
  controller: ReturnType<typeof createReviewController>,
  requireAuth: RequestHandler,
) {
  const router = Router();

  // Keep profile reviews and summaries private until visibility is agreed.
  router.post('/bookings/:bookingId/reviews', requireAuth, controller.submitReview);
  router.get('/users/:userId/reviews', requireAuth, controller.getReceivedReviews);
  router.get('/users/:userId/reviews/summary', requireAuth, controller.getReviewSummary);
  router.get('/reviews/me', requireAuth, controller.getSubmittedReviews);

  return router;
}
