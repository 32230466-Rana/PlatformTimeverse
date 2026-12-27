import { Router, type RequestHandler } from 'express';
import type { createChatController } from './chatController.ts';

type ChatController = ReturnType<typeof createChatController>;

export function createChatRouter(
  controller: ChatController,
  requireAuth: RequestHandler,
  requireAdmin: RequestHandler,
) {
  const router = Router();

  router.get('/conversations', requireAuth, controller.getConversations);
  router.get('/conversations/:conversationId', requireAuth, controller.getConversationDetails);
  router.get('/bookings/:bookingId/conversation', requireAuth, controller.getConversationForBooking);
  router.get('/conversations/:conversationId/messages', requireAuth, controller.getMessages);
  router.post('/conversations/:conversationId/messages', requireAuth, controller.sendMessage);
  router.patch('/conversations/:conversationId/read', requireAuth, controller.markMessagesRead);
  router.get(
    '/admin/disputes/:bookingId/messages',
    requireAuth,
    requireAdmin,
    controller.getDisputeMessages,
  );

  return router;
}
