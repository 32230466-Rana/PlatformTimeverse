import { Router, type RequestHandler } from 'express';
import type { createNotificationController } from './notificationController.ts';

export function createNotificationRouter(
  controller: ReturnType<typeof createNotificationController>,
  requireAuth: RequestHandler,
) {
  const router = Router();

  router.get('/notifications', requireAuth, controller.getNotifications);
  router.get('/notifications/unread-count', requireAuth, controller.getUnreadCount);
  router.patch('/notifications/read-all', requireAuth, controller.markAllNotificationsRead);
  router.patch('/notifications/:notificationId/read', requireAuth, controller.markNotificationRead);

  return router;
}
