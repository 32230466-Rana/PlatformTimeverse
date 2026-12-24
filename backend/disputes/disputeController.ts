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
type SessionIdentity = DisputeIdentity | null;

// Only the verified session may supply the actor and role.
export type ResolveDisputeIdentity = (req: Request) =>
  SessionIdentity | Promise<SessionIdentity>;

type DisputeServiceMethods = Pick<DisputeService,
  | 'submitReport'
  | 'getMyReports'
  | 'getReportDetails'
  | 'getDisputeQueue'
  | 'getDisputeDetails'
  | 'resolveDispute'
  | 'getResolution'
>;

type HandlerOptions = {
  adminOnly?: boolean;
  status?: number;
};

type DisputeAction<Input> = (actor: DisputeIdentity, input: Input) => Promise<unknown>;

const emptyObjectSchema = z.strictObject({});
const requestSchema = z.object({
  params: emptyObjectSchema,
  query: emptyObjectSchema,
  body: emptyObjectSchema.optional(),
});
const bookingRequest = requestSchema.extend({ params: bookingParamsSchema });

function notFound(res: Response) {
  return res.status(404).json({ error: 'Dispute resource not found' });
}

// Match only the known constraints and signals from act() and its pending wrappers.
function handleDisputeError(res: Response, error: unknown) {
  const failure = { error: 'Dispute request failed' };
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return res.status(500).json(failure);
  }

  if (error.code === 'P0002') return notFound(res);

  if (error.code === '23505' && 'constraint' in error) {
    if (error.constraint === 'reports_booking_id_reporter_id_key') {
      return res.status(409).json({ error: 'Report already submitted' });
    }
    if (error.constraint === 'dispute_resolutions_booking_id_key') {
      return res.status(409).json({ error: 'Dispute already resolved' });
    }
  }

  if (error.code !== 'P0001' || !('message' in error)) {
    return res.status(500).json(failure);
  }

  const message = error.message;
  if (message === 'private') return notFound(res);
  if (message === 'disabled' || message === 'unauthorized' || message === 'admin') {
    return res.status(403).json({ error: 'Access denied' });
  }
  if (message === 'invalid cursor') {
    return res.status(400).json({ error: 'Invalid dispute cursor' });
  }
  if (message === 'window') {
    return res.status(409).json({ error: 'Reporting is unavailable for this booking' });
  }
  if (message === 'resolution' || message === 'settled' || message === 'no hold') {
    return res.status(409).json({
      error: 'Dispute conflicts with the current booking or allocation',
    });
  }
  return res.status(500).json(failure);
}

export function createDisputeController(
  service: DisputeServiceMethods,
  resolveIdentity: ResolveDisputeIdentity,
) {
  function authenticated<Input>(
    schema: z.ZodType<Input>,
    action: DisputeAction<Input>,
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
          return res.status(400).json({ error: 'Invalid dispute request' });
        }
        const actor = identity.data;
        const result = await action(actor, input.data);
        if (result === null) return notFound(res);
        const status = options.status ?? 200;
        return res.status(status).json(result);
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
        if (actor.role === 'ADMIN') return report;
        if (report.reporterId === actor.id) return report;
        return null;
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
