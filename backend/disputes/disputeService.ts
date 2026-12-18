import type { Pool } from 'pg';
import { z } from 'zod';
import {
  disputeDetailsSchema, disputeQueueQuerySchema, disputeQueueSchema,
  reportPageSchema, reportSchema, reportsQuerySchema, resolutionSchema,
  resolutionSummarySchema, resolveDisputeSchema, submitReportSchema,
} from './disputeValidation.ts';

type ReportInput = z.infer<typeof submitReportSchema>;
type ResolutionInput = z.infer<typeof resolveDisputeSchema>;
type ReportsQuery = z.infer<typeof reportsQuerySchema>;
type QueueQuery = z.infer<typeof disputeQueueQuerySchema>;
export type Report = z.infer<typeof reportSchema>;
export type ReportPage = z.infer<typeof reportPageSchema>;
export type DisputeQueue = z.infer<typeof disputeQueueSchema>;
export type DisputeDetails = z.infer<typeof disputeDetailsSchema>;
export type Resolution = z.infer<typeof resolutionSchema>;
export type ResolutionSummary = z.infer<typeof resolutionSummarySchema>;

const uuid = z.uuid().toLowerCase();

// Compare fixed-width timestamp and UUID pairs without losing microseconds to Date.
function validPage(
  keys: { id: string; createdAt: string; status: string }[],
  nextCursor: string | null,
  query: ReportsQuery | QueueQuery,
) {
  if (keys.length > query.limit) return false;
  const seen = new Set<string>();
  let boundary = query.cursor?.toLowerCase();
  for (const row of keys) {
    if (seen.has(row.id) || (query.status && row.status !== query.status)) return false;
    seen.add(row.id);
    const key = row.createdAt.toLowerCase() + '~' + row.id;
    if (boundary && key >= boundary) return false;
    boundary = key;
  }
  return nextCursor === null || (keys.length === query.limit && nextCursor.toLowerCase() === boundary);
}

/** Pending restricted interfaces are specified in SQL_CONTRACTS.md. */
export class DisputeService {
  private readonly pool: Pick<Pool, 'query'>;

  constructor(pool: Pick<Pool, 'query'>) {
    this.pool = pool;
  }

  private async queryOne<T>(
    schema: z.ZodType<T>,
    sql: string,
    values: (string | number | boolean | null)[],
  ): Promise<T> {
    const { rows } = await this.pool.query<{ result: unknown }>(sql, values);
    if (rows.length !== 1 || rows[0]?.result == null) {
      throw new Error('Expected one non-null result from the dispute function');
    }
    return schema.parse(rows[0].result);
  }

  submitReport(actorId: string, bookingId: string, input: ReportInput): Promise<Report> {
    const actor = uuid.parse(actorId);
    const booking = uuid.parse(bookingId);
    const { reason, description } = submitReportSchema.parse(input);
    return this.queryOne(
      reportSchema.refine(r => r.bookingId === booking && r.reporterId === actor
        && r.reason === reason && r.description === description && r.status === 'OPEN'),
      'SELECT tv.submit_report($1::uuid, $2::uuid, $3::tv.report_reason, $4::text) AS result',
      [actor, booking, reason, description],
    );
  }

  getMyReports(actorId: string, query: ReportsQuery): Promise<ReportPage> {
    const actor = uuid.parse(actorId);
    const page = reportsQuerySchema.parse(query);
    return this.queryOne(
      reportPageSchema.refine(p => p.reports.every(r => r.reporterId === actor)
        && validPage(p.reports, p.nextCursor, page)),
      'SELECT tv.reports_for($1::uuid, $2::tv.report_status, $3::integer, $4::text) AS result',
      [actor, page.status ?? null, page.limit, page.cursor ?? null],
    );
  }

  getReportDetails(actorId: string, reportId: string): Promise<Report> {
    const id = uuid.parse(reportId);
    return this.queryOne(
      reportSchema.refine(r => r.id === id),
      'SELECT tv.report_details($1::uuid, $2::uuid) AS result',
      [uuid.parse(actorId), id],
    );
  }

  getDisputeQueue(actorId: string, query: QueueQuery): Promise<DisputeQueue> {
    const page = disputeQueueQuerySchema.parse(query);
    return this.queryOne(
      disputeQueueSchema.refine(p => validPage(
        p.disputes.map(d => ({ id: d.bookingId, createdAt: d.createdAt, status: d.status })),
        p.nextCursor, page,
      )),
      'SELECT tv.dispute_queue($1::uuid, $2::tv.booking_status, $3::integer, $4::text) AS result',
      [uuid.parse(actorId), page.status ?? null, page.limit, page.cursor ?? null],
    );
  }

  getDisputeDetails(actorId: string, bookingId: string): Promise<DisputeDetails> {
    const booking = uuid.parse(bookingId);
    return this.queryOne(
      disputeDetailsSchema.refine(d => d.bookingId === booking),
      'SELECT tv.dispute_details($1::uuid, $2::uuid) AS result',
      [uuid.parse(actorId), booking],
    );
  }

  resolveDispute(actorId: string, bookingId: string, input: ResolutionInput): Promise<Resolution> {
    const actor = uuid.parse(actorId);
    const booking = uuid.parse(bookingId);
    const decision = resolveDisputeSchema.parse(input);
    return this.queryOne(
      resolutionSchema.refine(r => r.bookingId === booking && r.resolvedBy === actor
        && r.providerCreditMinutes === decision.providerCreditMinutes
        && r.serviceOccurred === decision.serviceOccurred
        && r.resolutionNotes === decision.resolutionNotes),
      'SELECT tv.resolve_dispute($1::uuid, $2::uuid, $3::bigint, $4::boolean, $5::text) AS result',
      [actor, booking, decision.providerCreditMinutes, decision.serviceOccurred, decision.resolutionNotes],
    );
  }

  getResolution(actorId: string, bookingId: string): Promise<ResolutionSummary> {
    const booking = uuid.parse(bookingId);
    return this.queryOne(
      resolutionSummarySchema.refine(r => r.bookingId === booking),
      'SELECT tv.resolution_for($1::uuid, $2::uuid) AS result',
      [uuid.parse(actorId), booking],
    );
  }
}
