import type { Pool } from 'pg';
import { z } from 'zod';
import {
  disputeDetailsSchema, disputeQueueQuerySchema, disputeQueueSchema,
  reportPageSchema, reportSchema, reportsQuerySchema, resolutionSchema,
  resolutionSummarySchema, resolveDisputeSchema, submitReportSchema,
} from './disputeValidation.ts';

type Database = Pick<Pool, 'query'>;
type QueryValue = string | number | boolean | null;
type DatabaseRow = { result: unknown };

type SubmitReportInput = z.infer<typeof submitReportSchema>;
type ResolveDisputeInput = z.infer<typeof resolveDisputeSchema>;
type ReportsQuery = z.infer<typeof reportsQuerySchema>;
type DisputeQueueQuery = z.infer<typeof disputeQueueQuerySchema>;

export type Report = z.infer<typeof reportSchema>;
export type ReportPage = z.infer<typeof reportPageSchema>;
export type DisputeQueue = z.infer<typeof disputeQueueSchema>;
export type DisputeDetails = z.infer<typeof disputeDetailsSchema>;
export type Resolution = z.infer<typeof resolutionSchema>;
export type ResolutionSummary = z.infer<typeof resolutionSummarySchema>;

const uuid = z.uuid().toLowerCase();

type PageItem = {
  id: string;
  createdAt: string;
  status: string;
};

// Compare fixed-width timestamps and UUIDs without losing microseconds to Date.
function isValidPage(
  items: PageItem[],
  nextCursor: string | null,
  query: ReportsQuery | DisputeQueueQuery,
): boolean {
  if (items.length > query.limit) return false;

  const seenIds = new Set<string>();
  let previousCursor = query.cursor?.toLowerCase();

  for (const item of items) {
    if (seenIds.has(item.id)) return false;
    if (query.status && item.status !== query.status) return false;
    seenIds.add(item.id);

    const currentCursor = item.createdAt.toLowerCase() + '~' + item.id;
    if (previousCursor && currentCursor >= previousCursor) return false;
    previousCursor = currentCursor;
  }

  if (nextCursor === null) return true;
  if (items.length !== query.limit) return false;
  return nextCursor.toLowerCase() === previousCursor;
}

/** Pending restricted interfaces are specified in SQL_CONTRACTS.md. */
export class DisputeService {
  private readonly pool: Database;

  constructor(pool: Database) {
    this.pool = pool;
  }

  private async queryOne<Result>(
    schema: z.ZodType<Result>,
    sql: string,
    values: QueryValue[],
  ): Promise<Result> {
    const { rows } = await this.pool.query<DatabaseRow>(sql, values);
    const result = rows[0]?.result;
    if (rows.length !== 1 || result == null) {
      throw new Error('Expected one non-null result from the dispute function');
    }
    return schema.parse(result);
  }

  submitReport(actorId: string, bookingId: string, input: SubmitReportInput): Promise<Report> {
    const normalizedActorId = uuid.parse(actorId);
    const requestedBookingId = uuid.parse(bookingId);
    const { reason, description } = submitReportSchema.parse(input);
    return this.queryOne(
      reportSchema.refine(report => {
        if (report.bookingId !== requestedBookingId) return false;
        if (report.reporterId !== normalizedActorId) return false;
        if (report.reason !== reason) return false;
        if (report.description !== description) return false;
        return report.status === 'OPEN';
      }),
      'SELECT tv.submit_report($1::uuid, $2::uuid, $3::tv.report_reason, $4::text) AS result',
      [normalizedActorId, requestedBookingId, reason, description],
    );
  }

  getMyReports(actorId: string, query: ReportsQuery): Promise<ReportPage> {
    const normalizedActorId = uuid.parse(actorId);
    const page = reportsQuerySchema.parse(query);
    return this.queryOne(
      reportPageSchema.refine(result => {
        for (const report of result.reports) {
          if (report.reporterId !== normalizedActorId) return false;
        }
        return isValidPage(result.reports, result.nextCursor, page);
      }),
      'SELECT tv.reports_for($1::uuid, $2::tv.report_status, $3::integer, $4::text) AS result',
      [normalizedActorId, page.status ?? null, page.limit, page.cursor ?? null],
    );
  }

  getReportDetails(actorId: string, reportId: string): Promise<Report> {
    const requestedReportId = uuid.parse(reportId);
    return this.queryOne(
      reportSchema.refine(report => report.id === requestedReportId),
      'SELECT tv.report_details($1::uuid, $2::uuid) AS result',
      [uuid.parse(actorId), requestedReportId],
    );
  }

  getDisputeQueue(actorId: string, query: DisputeQueueQuery): Promise<DisputeQueue> {
    const page = disputeQueueQuerySchema.parse(query);
    return this.queryOne(
      disputeQueueSchema.refine(result => {
        const bookings = result.disputes.map(dispute => ({
          id: dispute.bookingId,
          createdAt: dispute.createdAt,
          status: dispute.status,
        }));
        return isValidPage(bookings, result.nextCursor, page);
      }),
      'SELECT tv.dispute_queue($1::uuid, $2::tv.booking_status, $3::integer, $4::text) AS result',
      [uuid.parse(actorId), page.status ?? null, page.limit, page.cursor ?? null],
    );
  }

  getDisputeDetails(actorId: string, bookingId: string): Promise<DisputeDetails> {
    const requestedBookingId = uuid.parse(bookingId);
    return this.queryOne(
      disputeDetailsSchema.refine(dispute => dispute.bookingId === requestedBookingId),
      'SELECT tv.dispute_details($1::uuid, $2::uuid) AS result',
      [uuid.parse(actorId), requestedBookingId],
    );
  }

  resolveDispute(actorId: string, bookingId: string, input: ResolveDisputeInput): Promise<Resolution> {
    const normalizedActorId = uuid.parse(actorId);
    const requestedBookingId = uuid.parse(bookingId);
    const decision = resolveDisputeSchema.parse(input);
    return this.queryOne(
      resolutionSchema.refine(resolution => {
        if (resolution.bookingId !== requestedBookingId) return false;
        if (resolution.resolvedBy !== normalizedActorId) return false;
        if (resolution.providerCreditMinutes !== decision.providerCreditMinutes) return false;
        if (resolution.serviceOccurred !== decision.serviceOccurred) return false;
        return resolution.resolutionNotes === decision.resolutionNotes;
      }),
      'SELECT tv.resolve_dispute($1::uuid, $2::uuid, $3::bigint, $4::boolean, $5::text) AS result',
      [
        normalizedActorId,
        requestedBookingId,
        decision.providerCreditMinutes,
        decision.serviceOccurred,
        decision.resolutionNotes,
      ],
    );
  }

  getResolution(actorId: string, bookingId: string): Promise<ResolutionSummary> {
    const requestedBookingId = uuid.parse(bookingId);
    return this.queryOne(
      resolutionSummarySchema.refine(summary => summary.bookingId === requestedBookingId),
      'SELECT tv.resolution_for($1::uuid, $2::uuid) AS result',
      [uuid.parse(actorId), requestedBookingId],
    );
  }
}
