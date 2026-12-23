import type { Request, Response } from 'express';
import { z } from 'zod';
import type { NotificationService } from './notificationService.ts';
import {
  notificationParamsSchema,
  notificationQuerySchema,
  notificationReadBodySchema,
} from './notificationValidation.ts';

type Notifications = Pick<NotificationService, keyof NotificationService>;
type ActorId = string | null | undefined;
// Supply req.user?.id from verified authentication, including for administrators.
export type ResolveNotificationActor = (req: Request) => ActorId | Promise<ActorId>;
type HttpErrorConstructor = new (status: number, code: string, message: string) => Error;
type SharedHttp = {
  HttpError: HttpErrorConstructor;
  parseInput<T extends z.ZodType>(schema: T, input: unknown): z.output<T>;
  mapPgError(error: unknown): Error | undefined;
};

const actorId = z.uuid().toLowerCase();
const empty = z.strictObject({});
const request = z.object({ params: empty, query: empty, body: notificationReadBodySchema });
const listRequest = request.extend({ query: notificationQuerySchema });
const readRequest = request.extend({ params: notificationParamsSchema });

export function createNotificationController(
  service: Notifications,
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
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
    if (code === 'P0001' && error && typeof error === 'object' && 'message' in error) {
      if (error.message === 'disabled') return fail(res, 403, 'ACCOUNT_DISABLED', 'Access denied');
      if (error.message === 'invalid cursor') return fail(res, 400, 'INVALID_CURSOR', 'Invalid cursor');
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
    if (disconnected || (typeof code === 'string' && (/^08[0-9A-Z]{3}$/.test(code) ||
        ['53300', '57P01', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT'].includes(code)))) {
      return fail(res, 503, 'DATABASE_UNAVAILABLE', 'Service temporarily unavailable');
    }
    return internal(res);
  }

  function authenticated<T>(schema: z.ZodType<T>, run: (actor: string, input: T) => Promise<unknown>) {
    return async (req: Request, res: Response) => {
      res.set('Cache-Control', 'private, no-store');
      let actor;
      try {
        actor = actorId.safeParse(await resolveActor(req));
      } catch {
        return internal(res);
      }
      if (!actor.success) return fail(res, 401, 'UNAUTHORIZED', 'Authentication required');
      // express.json skips unsupported media types, leaving req.body undefined.
      const hasBody = Number(req.headers?.['content-length']) > 0 || req.headers?.['transfer-encoding'] !== undefined;
      if (hasBody && (!req.is('application/json') || req.body === undefined)) {
        return fail(res, 415, 'UNSUPPORTED_MEDIA_TYPE', 'Expected an empty request or JSON');
      }
      const raw = { params: req.params, query: req.query, body: req.body };
      let input: T;
      if (shared) {
        input = shared.parseInput(schema, raw);
      } else {
        const parsed = schema.safeParse(raw);
        if (!parsed.success) return fail(res, 400, 'VALIDATION_ERROR', 'Invalid request data');
        input = parsed.data;
      }
      try {
        const result = await run(actor.data, input);
        return res.status(200).json(result);
      } catch (error) {
        return serviceError(res, error);
      }
    };
  }

  return {
    getNotifications: authenticated(listRequest, (actor, { query }) =>
      service.getNotifications(actor, query)),
    getUnreadCount: authenticated(request, actor => service.getUnreadCount(actor)),
    markNotificationRead: authenticated(readRequest, (actor, { params }) =>
      service.markNotificationRead(actor, params.notificationId)),
    markAllNotificationsRead: authenticated(request, actor => service.markAllNotificationsRead(actor)),
  };
}
