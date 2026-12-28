import type { Request, Response } from 'express';
import { z } from 'zod';
import type { NotificationService } from './notificationService.ts';
import {
  notificationParamsSchema,
  notificationQuerySchema,
  notificationReadBodySchema,
} from './notificationValidation.ts';

type NotificationServiceMethods = Pick<NotificationService,
  | 'getNotifications'
  | 'getUnreadCount'
  | 'markNotificationRead'
  | 'markAllNotificationsRead'
>;
type NotificationAction<Input> = (actorId: string, input: Input) => Promise<unknown>;

type ActorId = string | null | undefined;
// Supply req.user?.id from verified authentication, including for administrators.
export type ResolveNotificationActor = (req: Request) => ActorId | Promise<ActorId>;
type HttpErrorConstructor = new (status: number, code: string, message: string) => Error;
type SharedHttp = {
  HttpError: HttpErrorConstructor;
  parseInput<Schema extends z.ZodType>(schema: Schema, input: unknown): z.output<Schema>;
  mapPgError(error: unknown): Error | undefined;
};

const connectionErrorCodes = ['53300', '57P01', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT'];

const actorIdSchema = z.uuid().toLowerCase();
const emptyObjectSchema = z.strictObject({});
const requestSchema = z.object({
  params: emptyObjectSchema,
  query: emptyObjectSchema,
  body: notificationReadBodySchema,
});
const listRequestSchema = requestSchema.extend({ query: notificationQuerySchema });
const readRequestSchema = requestSchema.extend({ params: notificationParamsSchema });

export function createNotificationController(
  service: NotificationServiceMethods,
  resolveActor: ResolveNotificationActor,
  http?: SharedHttp | HttpErrorConstructor,
) {
  // Keep the existing constructor-only call working until develop is integrated.
  const shared = typeof http === 'object' ? http : undefined;
  const HttpError = typeof http === 'function' ? http : shared?.HttpError;
  function fail(res: Response, status: number, code: string, error: string) {
    if (HttpError) throw new HttpError(status, code, error);
    return res.status(status).json({ error, code });
  }

  function internal(res: Response) {
    return fail(res, 500, 'INTERNAL_SERVER_ERROR', 'An unexpected error occurred');
  }

  function serviceError(res: Response, error: unknown) {
    const databaseError = typeof error === 'object' && error !== null ? error : undefined;
    const code = databaseError && 'code' in databaseError ? databaseError.code : undefined;

    if (code === 'P0001' && databaseError && 'message' in databaseError) {
      if (databaseError.message === 'disabled') {
        return fail(res, 403, 'ACCOUNT_DISABLED', 'Access denied');
      }
      if (databaseError.message === 'invalid cursor') {
        return fail(res, 400, 'INVALID_CURSOR', 'Invalid cursor');
      }
      return internal(res);
    }

    if (shared) {
      const mapped = shared.mapPgError(error);
      if (mapped) throw mapped;
      return internal(res);
    }

    // Standalone fallback for this branch's inbox operations.
    if (code === 'P0002') return fail(res, 404, 'NOT_FOUND', 'Notification not found');
    if (code === '57014') return fail(res, 503, 'DATABASE_TIMEOUT', 'Service temporarily unavailable');
    if (code === '40001' || code === '40P01' || code === '55P03') {
      return fail(res, 503, 'DATABASE_BUSY', 'Service temporarily unavailable');
    }
    const disconnected = error instanceof Error && (
      error.message === 'timeout exceeded when trying to connect' ||
      error.message === 'Connection terminated unexpectedly'
    );
    let connectionFailure = false;
    if (typeof code === 'string') {
      const connectionSqlState = /^08[0-9A-Z]{3}$/.test(code);
      connectionFailure = connectionSqlState || connectionErrorCodes.includes(code);
    }
    if (disconnected || connectionFailure) {
      return fail(res, 503, 'DATABASE_UNAVAILABLE', 'Service temporarily unavailable');
    }
    return internal(res);
  }

  function authenticated<Input>(
    schema: z.ZodType<Input>,
    action: NotificationAction<Input>,
  ) {
    return async (req: Request, res: Response) => {
      res.set('Cache-Control', 'private, no-store');
      let actor;
      try {
        const sessionActorId = await resolveActor(req);
        actor = actorIdSchema.safeParse(sessionActorId);
      } catch {
        return internal(res);
      }
      if (!actor.success) return fail(res, 401, 'UNAUTHORIZED', 'Authentication required');
      // express.json skips unsupported media types, leaving req.body undefined.
      const contentLength = Number(req.headers?.['content-length']);
      const hasTransferEncoding = req.headers?.['transfer-encoding'] !== undefined;
      const hasBody = contentLength > 0 || hasTransferEncoding;
      if (hasBody) {
        const isJson = req.is('application/json');
        if (!isJson || req.body === undefined) {
          return fail(res, 415, 'UNSUPPORTED_MEDIA_TYPE', 'Expected an empty request or JSON');
        }
      }

      const requestData = { params: req.params, query: req.query, body: req.body };
      let input: Input;
      if (shared) {
        input = shared.parseInput(schema, requestData);
      } else {
        const parsed = schema.safeParse(requestData);
        if (!parsed.success) return fail(res, 400, 'VALIDATION_ERROR', 'Invalid request data');
        input = parsed.data;
      }
      try {
        const result = await action(actor.data, input);
        return res.status(200).json(result);
      } catch (error) {
        return serviceError(res, error);
      }
    };
  }

  return {
    getNotifications: authenticated(listRequestSchema, (actorId, { query }) =>
      service.getNotifications(actorId, query)),
    getUnreadCount: authenticated(requestSchema, actorId =>
      service.getUnreadCount(actorId)),
    markNotificationRead: authenticated(readRequestSchema, (actorId, { params }) =>
      service.markNotificationRead(actorId, params.notificationId)),
    markAllNotificationsRead: authenticated(requestSchema, actorId =>
      service.markAllNotificationsRead(actorId)),
  };
}
