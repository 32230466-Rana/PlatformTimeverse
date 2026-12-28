import type { Request, Response } from 'express';
import { z } from 'zod';
import type { AuditService } from './auditService.ts';
import {
  auditLogDetailsSchema,
  auditLogPageSchema,
  auditLogParamsSchema,
  auditQuerySchema,
  auditReadBodySchema,
} from './auditValidation.ts';

type AuditServiceMethods = Pick<AuditService, 'getAuditLogs' | 'getAuditLogDetails'>;
type SessionIdentity = { id: string; role: string } | null | undefined;
export type ResolveAuditIdentity = (req: Request) => SessionIdentity | Promise<SessionIdentity>;
type AuditAction<Input> = (adminId: string, input: Input) => Promise<unknown>;

type SharedHttp = {
  HttpError: new (status: number, code: string, message: string) => Error;
  parseInput<Schema extends z.ZodType>(schema: Schema, input: unknown): z.output<Schema>;
  mapPgError(error: unknown): Error | undefined;
};

const connectionErrorCodes = ['53300', '57P01', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT'];

const identitySchema = z.object({
  id: z.uuid().toLowerCase(),
  role: z.enum(['USER', 'ADMIN']),
});

const emptyObjectSchema = z.strictObject({});
const listRequestSchema = z.object({
  params: emptyObjectSchema,
  query: auditQuerySchema,
  body: auditReadBodySchema,
});
const detailRequestSchema = z.object({
  params: auditLogParamsSchema,
  query: emptyObjectSchema,
  body: auditReadBodySchema,
});

export function createAuditController(
  service: AuditServiceMethods,
  resolveIdentity: ResolveAuditIdentity,
  http?: SharedHttp,
) {
  function fail(res: Response, status: number, code: string, error: string) {
    if (http) throw new http.HttpError(status, code, error);
    return res.status(status).json({ error, code });
  }

  function internal(res: Response) {
    return fail(res, 500, 'INTERNAL_SERVER_ERROR', 'An unexpected error occurred');
  }

  function serviceError(res: Response, error: unknown) {
    const databaseError = typeof error === 'object' && error !== null ? error : undefined;
    const code = databaseError && 'code' in databaseError ? databaseError.code : undefined;

    if (code === 'P0001' && databaseError && 'message' in databaseError) {
      const message = databaseError.message;
      if (message === 'disabled') {
        return fail(res, 403, 'ACCOUNT_DISABLED', 'Access denied');
      }
      if (message === 'admin') {
        return fail(res, 403, 'FORBIDDEN', 'Access denied');
      }
      if (message === 'invalid cursor') {
        return fail(res, 400, 'INVALID_CURSOR', 'Invalid cursor');
      }
      if (message === 'invalid filters') {
        return fail(res, 400, 'INVALID_FILTERS', 'Invalid filters');
      }
      return internal(res);
    }

    if (http) {
      const mappedError = http.mapPgError(error);
      if (mappedError) throw mappedError;
      return internal(res);
    }

    // Standalone branch only. The shared mapper takes precedence when injected.
    if (code === 'P0002') return fail(res, 404, 'NOT_FOUND', 'Audit log not found');
    const unavailable = 'Service temporarily unavailable';
    if (code === '57014') return fail(res, 503, 'DATABASE_TIMEOUT', unavailable);
    if (code === '40001' || code === '40P01' || code === '55P03') {
      return fail(res, 503, 'DATABASE_BUSY', unavailable);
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
      return fail(res, 503, 'DATABASE_UNAVAILABLE', unavailable);
    }
    return internal(res);
  }

  function adminOnly<Input>(
    schema: z.ZodType<Input>,
    action: AuditAction<Input>,
  ) {
    return async (req: Request, res: Response) => {
      res.set('Cache-Control', 'private, no-store');
      let actor;
      try {
        const session = await resolveIdentity(req);
        actor = identitySchema.safeParse(session);
      } catch {
        return internal(res);
      }
      if (!actor.success) return fail(res, 401, 'UNAUTHORIZED', 'Authentication required');
      if (actor.data.role !== 'ADMIN') return fail(res, 403, 'FORBIDDEN', 'Access denied');

      const adminId = actor.data.id;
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
      if (http) {
        input = http.parseInput(schema, requestData);
      } else {
        const parsed = schema.safeParse(requestData);
        if (!parsed.success) return fail(res, 400, 'VALIDATION_ERROR', 'Invalid request data');
        input = parsed.data;
      }

      try {
        const result = await action(adminId, input);
        return res.status(200).json(result);
      } catch (error) {
        return serviceError(res, error);
      }
    };
  }

  return {
    getAuditLogs: adminOnly(listRequestSchema, async (adminId, { query }) => {
      const page = await service.getAuditLogs(adminId, query);
      return auditLogPageSchema.parse(page);
    }),
    getAuditLogDetails: adminOnly(detailRequestSchema, async (adminId, { params }) => {
      const log = await service.getAuditLogDetails(adminId, params.auditLogId);
      const details = auditLogDetailsSchema.parse(log);
      if (details.id !== params.auditLogId) throw new Error('Unexpected audit log');
      return details;
    }),
  };
}
