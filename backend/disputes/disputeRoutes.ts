import { Router, type RequestHandler } from 'express';
import type { createDisputeController } from './disputeController.ts';

type DisputeController = ReturnType<typeof createDisputeController>;

export function createDisputeRouter(
  controller: DisputeController,
  requireAuth: RequestHandler,
  requireAdmin: RequestHandler,
) {
  const router = Router();

  router.post('/bookings/:bookingId/reports', requireAuth, controller.submitReport);
  router.get('/reports/me', requireAuth, controller.getMyReports);
  router.get('/reports/:reportId', requireAuth, controller.getReportDetails);
  router.get(
    '/admin/disputes',
    requireAuth,
    requireAdmin,
    controller.getDisputeQueue,
  );
  router.get(
    '/admin/disputes/:bookingId',
    requireAuth,
    requireAdmin,
    controller.getDisputeDetails,
  );
  router.post(
    '/admin/disputes/:bookingId/resolution',
    requireAuth,
    requireAdmin,
    controller.resolveDispute,
  );
  router.get('/bookings/:bookingId/resolution', requireAuth, controller.getResolution);

  return router;
}
