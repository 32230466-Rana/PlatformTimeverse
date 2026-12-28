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
type SessionIdentity = ChatIdentity | null;

// The resolver must read verified session state only.
export type ResolveChatIdentity = (req: Request) =>
  SessionIdentity | Promise<SessionIdentity>;

type ChatServiceMethods = Pick<ChatService,
  | 'getConversations'
  | 'getConversationDetails'
  | 'getConversationForBooking'
  | 'getMessages'
  | 'sendMessage'
  | 'markMessagesRead'
  | 'getDisputeMessages'
>;

type HandlerOptions = {
  adminOnly?: boolean;
  status?: number;
};

type ChatAction<Input> = (actorId: string, input: Input) => Promise<unknown>;

/**
 * Pending SQL error contract: wrappers retain tv.chat's P0001 private/closed
 * and gate's disabled errors. Use P0001 "invalid cursor" for bad boundaries,
 * "admin" for failed role checks and P0002 for missing resources. Conceal
 * thread membership and out-of-thread receipt targets behind the same 404.
 * SQL must recheck administrator status, dispute state and audit access.
 */
function handleChatError(res: Response, error: unknown) {
  const failure = { error: 'Chat request failed' };
  const notFound = { error: 'Chat resource not found' };

  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return res.status(500).json(failure);
  }

  if (error.code === 'P0002') {
    return res.status(404).json(notFound);
  }
  if (error.code !== 'P0001' || !('message' in error)) {
    return res.status(500).json(failure);
  }

  const message = error.message;
  if (message === 'private') {
    return res.status(404).json(notFound);
  }
  if (message === 'disabled' || message === 'unauthorized' || message === 'admin') {
    return res.status(403).json({ error: 'Access denied' });
  }
  if (message === 'closed') {
    return res.status(409).json({ error: 'Conversation is closed' });
  }
  if (message === 'invalid cursor') {
    return res.status(400).json({ error: 'Invalid chat cursor' });
  }
  return res.status(500).json(failure);
}

export function createChatController(service: ChatServiceMethods, resolveIdentity: ResolveChatIdentity) {
  function authenticated<Input>(
    schema: z.ZodType<Input>,
    action: ChatAction<Input>,
    options: HandlerOptions = {},
  ) {
    return async (req: Request, res: Response) => {
      let identity;
      try {
        const session = await resolveIdentity(req);
        identity = identitySchema.safeParse(session);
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
        const input = schema.safeParse({
          params: req.params,
          query: req.query,
          body: req.body,
        });
        if (!input.success) {
          return res.status(400).json({ error: 'Invalid chat request' });
        }
        const actorId = identity.data.id;
        const result = await action(actorId, input.data);
        return res.status(options.status ?? 200).json(result);
      } catch (error) {
        return handleChatError(res, error);
      }
    };
  }

  return {
    getConversations: authenticated(
      z.object({ query: chatPaginationSchema }),
      (actorId, { query }) => service.getConversations(actorId, query),
    ),
    getConversationDetails: authenticated(
      z.object({ params: conversationParamsSchema }),
      (actorId, { params }) => service.getConversationDetails(actorId, params.conversationId),
    ),
    getConversationForBooking: authenticated(
      z.object({ params: bookingParamsSchema }),
      (actorId, { params }) => service.getConversationForBooking(actorId, params.bookingId),
    ),
    getMessages: authenticated(
      z.object({ params: conversationParamsSchema, query: chatPaginationSchema }),
      (actorId, { params, query }) => service.getMessages(actorId, params.conversationId, query),
    ),
    sendMessage: authenticated(
      z.object({ params: conversationParamsSchema, body: sendMessageSchema }),
      (actorId, { params, body }) => service.sendMessage(actorId, params.conversationId, body),
      { status: 201 },
    ),
    markMessagesRead: authenticated(
      z.object({ params: conversationParamsSchema, body: markMessagesReadSchema }),
      (actorId, { params, body }) => service.markMessagesRead(actorId, params.conversationId, body),
    ),
    getDisputeMessages: authenticated(
      z.object({ params: bookingParamsSchema, query: chatPaginationSchema }),
      (actorId, { params, query }) => service.getDisputeMessages(actorId, params.bookingId, query),
      { adminOnly: true },
    ),
  };
}
