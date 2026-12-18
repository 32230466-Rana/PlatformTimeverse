import { z } from 'zod';

const uuid = z.uuid();
export const bookingParamsSchema = z.strictObject({ bookingId: uuid });
export const reportParamsSchema = z.strictObject({ reportId: uuid });

export const reportReasonSchema = z.enum([
  'NO_SHOW',
  'SERVICE_NOT_COMPLETED',
  'INAPPROPRIATE_BEHAVIOR',
  'SERVICE_NOT_AS_DESCRIBED',
  'OTHER',
]);

const detail = z.string().trim().min(1).max(5000)
  .refine(value => !value.includes('\0'), 'Null characters are not allowed');

export const submitReportSchema = z.strictObject({
  reason: reportReasonSchema,
  description: detail,
});

// Compare normalized decimal strings without rounding through JavaScript Number.
const maxBigint = '9223372036854775807';
export const providerCreditMinutesSchema = z.string().regex(/^\d+$/)
  .transform(value => value.replace(/^0+(?=\d)/, ''))
  .refine(value => value.length < maxBigint.length ||
    (value.length === maxBigint.length && value <= maxBigint), 'Amount exceeds BIGINT range');

export const resolveDisputeSchema = z.strictObject({
  providerCreditMinutes: providerCreditMinutesSchema,
  serviceOccurred: z.boolean(),
  resolutionNotes: detail,
});

const timestamp = z.iso.datetime({ precision: 6 });
export const disputeCursorSchema = z.string().length(64).refine(value => {
  const [time, id] = value.split('~');
  return timestamp.safeParse(time).success && uuid.safeParse(id).success;
}, 'Invalid dispute cursor');

const pagination = {
  limit: z.union([z.number(), z.string().regex(/^\d+$/).transform(Number)])
    .pipe(z.number().int().min(1).max(50))
    .default(20),
  cursor: disputeCursorSchema.optional(),
};

// Personal history filters reports. The admin queue filters unresolved bookings.
export const reportStatusSchema = z.enum(['OPEN', 'UNDER_REVIEW', 'RESOLVED', 'REJECTED']);
export const disputeStatusSchema = z.enum(['DISPUTED', 'UNDER_REVIEW']);

export const reportsQuerySchema = z.strictObject({
  ...pagination,
  status: reportStatusSchema.optional(),
});

export const disputeQueueQuerySchema = z.strictObject({
  ...pagination,
  status: disputeStatusSchema.optional(),
});

// SQL emits canonical strings. Reject malformed results instead of normalizing them.
const resultId = uuid.lowercase();
const minutes = z.string().regex(/^(0|[1-9]\d{0,18})$/).pipe(providerCreditMinutesSchema);
const resultText = z.string().min(1).max(5000)
  .refine(value => value === value.trim() && !value.includes('\0'));

export const reportSchema = z.strictObject({
  id: resultId,
  bookingId: resultId,
  reporterId: resultId,
  reason: reportReasonSchema,
  description: resultText,
  status: reportStatusSchema,
  createdAt: timestamp,
  updatedAt: timestamp,
  resolvedAt: timestamp.nullable(),
}).refine(r => {
  // Fixed-width UTC strings preserve ordering down to the microsecond.
  if (r.updatedAt < r.createdAt) return false;
  if (r.status !== 'RESOLVED') return r.resolvedAt === null;
  return r.resolvedAt !== null && r.createdAt <= r.resolvedAt && r.resolvedAt <= r.updatedAt;
});

export const reportPageSchema = z.strictObject({
  reports: z.array(reportSchema).max(50),
  nextCursor: disputeCursorSchema.nullable(),
});

const disputeSchema = z.strictObject({
  bookingId: resultId,
  status: disputeStatusSchema,
  createdAt: timestamp,
  costMinutes: minutes.refine(value => value !== '0'),
});

export const disputeQueueSchema = z.strictObject({
  disputes: z.array(disputeSchema).max(50),
  nextCursor: disputeCursorSchema.nullable(),
});

export const disputeDetailsSchema = disputeSchema.extend({
  providerId: resultId,
  consumerId: resultId,
  reports: z.array(reportSchema).max(2),
}).refine(d => d.providerId !== d.consumerId
  && (d.status === 'UNDER_REVIEW' || d.reports.length > 0)
  && new Set(d.reports.map(r => r.id)).size === d.reports.length
  && new Set(d.reports.map(r => r.reporterId)).size === d.reports.length
  && d.reports.every(r => r.bookingId === d.bookingId
    && r.createdAt >= d.createdAt
    && (r.status === 'OPEN' || r.status === 'UNDER_REVIEW')
    && (r.reporterId === d.providerId || r.reporterId === d.consumerId)));

export const resolutionSummarySchema = z.strictObject({
  id: resultId,
  bookingId: resultId,
  providerCreditMinutes: minutes,
  consumerRefundMinutes: minutes,
  serviceOccurred: z.boolean(),
  createdAt: timestamp,
});

export const resolutionSchema = resolutionSummarySchema.extend({
  resolvedBy: resultId,
  resolutionNotes: resultText,
});
