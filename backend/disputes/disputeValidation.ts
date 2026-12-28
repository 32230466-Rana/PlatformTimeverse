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

const detailText = z.string()
  .trim()
  .min(1)
  .max(5000)
  .refine(value => !value.includes('\0'), 'Null characters are not allowed');

export const submitReportSchema = z.strictObject({
  reason: reportReasonSchema,
  description: detailText,
});

// Compare normalized decimal strings without rounding through JavaScript Number.
const maxBigint = '9223372036854775807';
export const providerCreditMinutesSchema = z.string()
  .regex(/^\d+$/)
  // Keep one zero when the entire amount is zero.
  .transform(value => value.replace(/^0+(?=\d)/, ''))
  .refine(value => {
    if (value.length < maxBigint.length) return true;
    if (value.length > maxBigint.length) return false;
    return value <= maxBigint;
  }, 'Amount exceeds BIGINT range');

export const resolveDisputeSchema = z.strictObject({
  providerCreditMinutes: providerCreditMinutesSchema,
  serviceOccurred: z.boolean(),
  resolutionNotes: detailText,
});

const timestamp = z.iso.datetime({ precision: 6 });
export const disputeCursorSchema = z.string().length(64).refine(value => {
  const [createdAt, resourceId] = value.split('~');
  if (!timestamp.safeParse(createdAt).success) return false;
  return uuid.safeParse(resourceId).success;
}, 'Invalid dispute cursor');

const numericString = z.string().regex(/^\d+$/).transform(Number);
const limitSchema = z.union([z.number(), numericString])
  .pipe(z.number().int().min(1).max(50))
  .default(20);

const pagination = {
  limit: limitSchema,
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
  .refine(value => {
    if (value !== value.trim()) return false;
    return !value.includes('\0');
  });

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
}).refine(report => {
  // Fixed-width UTC strings preserve microsecond ordering.
  if (report.updatedAt < report.createdAt) return false;
  if (report.status !== 'RESOLVED') return report.resolvedAt === null;

  if (report.resolvedAt === null) return false;
  if (report.resolvedAt < report.createdAt) return false;
  return report.resolvedAt <= report.updatedAt;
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
}).refine(dispute => {
  if (dispute.providerId === dispute.consumerId) return false;

  // Automatic UNDER_REVIEW cases may have no reports.
  if (dispute.status !== 'UNDER_REVIEW' && dispute.reports.length === 0) {
    return false;
  }

  const reportIds = new Set<string>();
  const reporterIds = new Set<string>();

  for (const report of dispute.reports) {
    if (reportIds.has(report.id)) return false;
    if (reporterIds.has(report.reporterId)) return false;
    reportIds.add(report.id);
    reporterIds.add(report.reporterId);

    if (report.bookingId !== dispute.bookingId) return false;
    if (report.createdAt < dispute.createdAt) return false;
    if (report.status !== 'OPEN' && report.status !== 'UNDER_REVIEW') return false;

    const isProvider = report.reporterId === dispute.providerId;
    const isConsumer = report.reporterId === dispute.consumerId;
    if (!isProvider && !isConsumer) return false;
  }

  return true;
});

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
