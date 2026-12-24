import { Router, type RequestHandler } from 'express';
import type { createNotificationController } from './notificationController.ts';

type NotificationController = ReturnType<typeof createNotificationController>;

export function createNotificationRouter(
  controller: NotificationController,
  requireAuth: RequestHandler,
) {
  const router = Router();

  router.get('/notifications', requireAuth, controller.getNotifications);
  router.get('/notifications/unread-count', requireAuth, controller.getUnreadCount);
  router.patch(
    '/notifications/read-all',
    requireAuth,
    controller.markAllNotificationsRead,
  );
  router.patch(
    '/notifications/:notificationId/read',
    requireAuth,
    controller.markNotificationRead,
  );

  return router;
}
