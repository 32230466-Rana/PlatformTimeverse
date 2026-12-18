import type { Request, Response } from 'express';
import { z } from 'zod';
import type { DisputeService } from './disputeService.ts';
import {
  bookingParamsSchema,
  disputeQueueQuerySchema,
  reportParamsSchema,
  reportsQuerySchema,
  resolveDisputeSchema,
  submitReportSchema,
} from './disputeValidation.ts';

const identitySchema = z.object({ id: z.uuid().toLowerCase(), role: z.enum(['USER', 'ADMIN']) });
export type DisputeIdentity = z.infer<typeof identitySchema>;
// Only the verified session may supply the actor and role.
export type ResolveDisputeIdentity = (req: Request) =>
  DisputeIdentity | null | Promise<DisputeIdentity | null>;

type Disputes = Pick<DisputeService, keyof DisputeService>;
const empty = z.strictObject({});
const requestSchema = z.object({ params: empty, query: empty, body: empty.optional() });
const bookingRequest = requestSchema.extend({ params: bookingParamsSchema });

function notFound(res: Response) {
  return res.status(404).json({ error: 'Dispute resource not found' });
}

// Match only the known constraints and signals from act() and its pending wrappers.
function handleDisputeError(res: Response, error: unknown) {
  if (error && typeof error === 'object' && 'code' in error) {
    if (error.code === 'P0002') return notFound(res);
    if (error.code === '23505' && 'constraint' in error) {
      if (error.constraint === 'reports_booking_id_reporter_id_key') {
        return res.status(409).json({ error: 'Report already submitted' });
      }
      if (error.constraint === 'dispute_resolutions_booking_id_key') {
        return res.status(409).json({ error: 'Dispute already resolved' });
      }
    }
    if (error.code === 'P0001' && 'message' in error) {
      switch (error.message) {
        case 'private':
          return notFound(res);
        case 'disabled':
        case 'unauthorized':
        case 'admin':
          return res.status(403).json({ error: 'Access denied' });
        case 'invalid cursor':
          return res.status(400).json({ error: 'Invalid dispute cursor' });
        case 'window':
          return res.status(409).json({ error: 'Reporting is unavailable for this booking' });
        case 'resolution':
        case 'settled':
        case 'no hold':
          return res.status(409).json({ error: 'Dispute conflicts with the current booking or allocation' });
      }
    }
  }
  return res.status(500).json({ error: 'Dispute request failed' });
}

export function createDisputeController(service: Disputes, resolveIdentity: ResolveDisputeIdentity) {
  function authenticated<T>(
    schema: z.ZodType<T>,
    run: (actor: DisputeIdentity, input: T) => Promise<unknown>,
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
          return res.status(400).json({ error: 'Invalid dispute request' });
        }
        const result = await run(identity.data, input.data);
        if (result === null) return notFound(res);
        return res.status(options.status ?? 200).json(result);
      } catch (error) {
        return handleDisputeError(res, error);
      }
    };
  }

  return {
    submitReport: authenticated(
      bookingRequest.extend({ body: submitReportSchema }),
      (actor, { params, body }) => service.submitReport(actor.id, params.bookingId, body),
      { status: 201 },
    ),
    getMyReports: authenticated(
      requestSchema.extend({ query: reportsQuerySchema }),
      (actor, { query }) => service.getMyReports(actor.id, query),
    ),
    getReportDetails: authenticated(
      requestSchema.extend({ params: reportParamsSchema }),
      async (actor, { params }) => {
        const report = await service.getReportDetails(actor.id, params.reportId);
        return actor.role === 'ADMIN' || report.reporterId === actor.id ? report : null;
      },
    ),
    getDisputeQueue: authenticated(
      requestSchema.extend({ query: disputeQueueQuerySchema }),
      (actor, { query }) => service.getDisputeQueue(actor.id, query),
      { adminOnly: true },
    ),
    getDisputeDetails: authenticated(
      bookingRequest,
      (actor, { params }) => service.getDisputeDetails(actor.id, params.bookingId),
      { adminOnly: true },
    ),
    resolveDispute: authenticated(
      bookingRequest.extend({ body: resolveDisputeSchema }),
      (actor, { params, body }) => service.resolveDispute(actor.id, params.bookingId, body),
      { adminOnly: true, status: 201 },
    ),
    getResolution: authenticated(
      bookingRequest,
      (actor, { params }) => service.getResolution(actor.id, params.bookingId),
    ),
  };
}
