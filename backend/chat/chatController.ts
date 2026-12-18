import type { Request, Response } from 'express';
import { z } from 'zod';
import type { ChatService } from './chatService.ts';
import {
  bookingParamsSchema,
  chatPaginationSchema,
  conversationParamsSchema,
  markMessagesReadSchema,
  sendMessageSchema,
} from './chatValidation.ts';

const identitySchema = z.object({ id: z.uuid(), role: z.enum(['USER', 'ADMIN']) });
export type ChatIdentity = z.infer<typeof identitySchema>;
// The resolver must read verified session state only.
export type ResolveChatIdentity = (req: Request) =>
  ChatIdentity | null | Promise<ChatIdentity | null>;

type Chat = Pick<ChatService, keyof ChatService>;

/**
 * Pending SQL error contract: wrappers retain tv.chat's P0001 private/closed
 * and gate's disabled errors. Use P0001 "invalid cursor" for bad boundaries,
 * "admin" for failed role checks and P0002 for missing resources. Conceal
 * thread membership and out-of-thread receipt targets behind the same 404.
 * SQL must recheck administrator status, dispute state and audit access.
 */
function handleChatError(res: Response, error: unknown) {
  if (error && typeof error === 'object' && 'code' in error) {
    if (error.code === 'P0002') {
      return res.status(404).json({ error: 'Chat resource not found' });
    }
    if (error.code === 'P0001' && 'message' in error) {
      switch (error.message) {
        case 'private':
          return res.status(404).json({ error: 'Chat resource not found' });
        case 'disabled':
        case 'unauthorized':
        case 'admin':
          return res.status(403).json({ error: 'Access denied' });
        case 'closed':
          return res.status(409).json({ error: 'Conversation is closed' });
        case 'invalid cursor':
          return res.status(400).json({ error: 'Invalid chat cursor' });
      }
    }
  }
  return res.status(500).json({ error: 'Chat request failed' });
}

export function createChatController(service: Chat, resolveIdentity: ResolveChatIdentity) {
  function authenticated<T>(
    schema: z.ZodType<T>,
    run: (actorId: string, input: T) => Promise<unknown>,
    options: { adminOnly?: boolean; status?: number } = {},
  ) {
    return async (req: Request, res: Response) => {
      let identity;
      try {
        identity = identitySchema.safeParse(await resolveIdentity(req));
      } catch {
        return res.status(500).json({ error: 'Unable to verify identity' });
      }
      if (!identity.success) {
        return res.status(401).json({ error: 'Authentication required' });
      }
      if (options.adminOnly && identity.data.role !== 'ADMIN') {
        return res.status(403).json({ error: 'Access denied' });
      }
      try {
        const input = schema.safeParse({ params: req.params, query: req.query, body: req.body });
        if (!input.success) {
          return res.status(400).json({ error: 'Invalid chat request' });
        }
        const result = await run(identity.data.id, input.data);
        return res.status(options.status ?? 200).json(result);
      } catch (error) {
        return handleChatError(res, error);
      }
    };
  }

  return {
    getConversations: authenticated(
      z.object({ query: chatPaginationSchema }),
      (actor, { query }) => service.getConversations(actor, query),
    ),
    getConversationDetails: authenticated(
      z.object({ params: conversationParamsSchema }),
      (actor, { params }) => service.getConversationDetails(actor, params.conversationId),
    ),
    getConversationForBooking: authenticated(
      z.object({ params: bookingParamsSchema }),
      (actor, { params }) => service.getConversationForBooking(actor, params.bookingId),
    ),
    getMessages: authenticated(
      z.object({ params: conversationParamsSchema, query: chatPaginationSchema }),
      (actor, { params, query }) => service.getMessages(actor, params.conversationId, query),
    ),
    sendMessage: authenticated(
      z.object({ params: conversationParamsSchema, body: sendMessageSchema }),
      (actor, { params, body }) => service.sendMessage(actor, params.conversationId, body),
      { status: 201 },
    ),
    markMessagesRead: authenticated(
      z.object({ params: conversationParamsSchema, body: markMessagesReadSchema }),
      (actor, { params, body }) => service.markMessagesRead(actor, params.conversationId, body),
    ),
    getDisputeMessages: authenticated(
      z.object({ params: bookingParamsSchema, query: chatPaginationSchema }),
      (actor, { params, query }) => service.getDisputeMessages(actor, params.bookingId, query),
      { adminOnly: true },
    ),
  };
}
