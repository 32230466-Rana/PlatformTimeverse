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

type Audit = Pick<AuditService, 'getAuditLogs' | 'getAuditLogDetails'>;
type Identity = { id: string; role: string } | null | undefined;
export type ResolveAuditIdentity = (req: Request) => Identity | Promise<Identity>;
type SharedHttp = {
  HttpError: new (status: number, code: string, message: string) => Error;
  parseInput<T extends z.ZodType>(schema: T, input: unknown): z.output<T>;
  mapPgError(error: unknown): Error | undefined;
};

const identity = z.object({ id: z.uuid().toLowerCase(), role: z.enum(['USER', 'ADMIN']) });
const empty = z.strictObject({});
const listRequest = z.object({ params: empty, query: auditQuerySchema, body: auditReadBodySchema });
const detailRequest = z.object({ params: auditLogParamsSchema, query: empty, body: auditReadBodySchema });

export function createAuditController(service: Audit, resolveIdentity: ResolveAuditIdentity, http?: SharedHttp) {
  function fail(res: Response, status: number, code: string, error: string) {
    if (http) throw new http.HttpError(status, code, error);
    return res.status(status).json({ error, code });
  }

  function internal(res: Response) {
    return fail(res, 500, 'INTERNAL_SERVER_ERROR', 'An unexpected error occurred');
  }

  function serviceError(res: Response, error: unknown) {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
    if (code === 'P0001' && error && typeof error === 'object' && 'message' in error) {
      switch (error.message) {
        case 'disabled': return fail(res, 403, 'ACCOUNT_DISABLED', 'Access denied');
        case 'admin': return fail(res, 403, 'FORBIDDEN', 'Access denied');
        case 'invalid cursor': return fail(res, 400, 'INVALID_CURSOR', 'Invalid cursor');
        case 'invalid filters': return fail(res, 400, 'INVALID_FILTERS', 'Invalid filters');
        default: return internal(res);
      }
    }
    if (http) {
      const mapped = http.mapPgError(error);
      if (mapped) throw mapped;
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
    const connectionError = typeof code === 'string' && (
      /^08[0-9A-Z]{3}$/.test(code) || ['53300', '57P01', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT'].includes(code)
    );
    if (disconnected || connectionError) {
      return fail(res, 503, 'DATABASE_UNAVAILABLE', unavailable);
    }
    return internal(res);
  }

  function adminOnly<T>(schema: z.ZodType<T>, run: (adminId: string, input: T) => Promise<unknown>) {
    return async (req: Request, res: Response) => {
      res.set('Cache-Control', 'private, no-store');
      let actor;
      try {
        actor = identity.safeParse(await resolveIdentity(req));
      } catch {
        return internal(res);
      }
      if (!actor.success) return fail(res, 401, 'UNAUTHORIZED', 'Authentication required');
      if (actor.data.role !== 'ADMIN') return fail(res, 403, 'FORBIDDEN', 'Access denied');

      const hasBody = Number(req.headers?.['content-length']) > 0 || req.headers?.['transfer-encoding'] !== undefined;
      if (hasBody && (!req.is('application/json') || req.body === undefined)) {
        return fail(res, 415, 'UNSUPPORTED_MEDIA_TYPE', 'Expected an empty request or JSON');
      }
      const raw = { params: req.params, query: req.query, body: req.body };
      let input: T;
      if (http) {
        input = http.parseInput(schema, raw);
      } else {
        const parsed = schema.safeParse(raw);
        if (!parsed.success) return fail(res, 400, 'VALIDATION_ERROR', 'Invalid request data');
        input = parsed.data;
      }

      try {
        const result = await run(actor.data.id, input);
        return res.status(200).json(result);
      } catch (error) {
        return serviceError(res, error);
      }
    };
  }

  return {
    getAuditLogs: adminOnly(listRequest, async (adminId, { query }) => {
      const page = await service.getAuditLogs(adminId, query);
      return auditLogPageSchema.parse(page);
    }),
    getAuditLogDetails: adminOnly(detailRequest, async (adminId, { params }) => {
      const log = await service.getAuditLogDetails(adminId, params.auditLogId);
      const details = auditLogDetailsSchema.parse(log);
      if (details.id !== params.auditLogId) throw new Error('Unexpected audit log');
      return details;
    }),
  };
}
