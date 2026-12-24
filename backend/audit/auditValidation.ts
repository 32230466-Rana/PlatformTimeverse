import { z } from 'zod';

const uuid = z.uuid();
const inputId = uuid.toLowerCase();
const resultId = uuid.lowercase();
const timestampSchema = z.iso.datetime({ precision: 6 }).refine(value => !value.startsWith('0000-'),
  'Year must be between 0001 and 9999');

export const auditLogParamsSchema = z.strictObject({ auditLogId: inputId });
export const auditReadBodySchema = z.strictObject({}).optional();
export const auditOutcomeSchema = z.enum(['SUCCESS', 'FAILURE']);

// Normalize UTC bounds without losing PostgreSQL microseconds through Date.
const dateBoundSchema = z.iso.datetime().regex(/T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/)
  .transform(value => {
    const withoutSuffix = value.slice(0, -1);
    const [seconds, fraction = ''] = withoutSuffix.split('.');
    const microseconds = fraction.padEnd(6, '0');
    return seconds + '.' + microseconds + 'Z';
  }).pipe(timestampSchema);

const cursor = z.string().length(64).refine(value => {
  const [createdAt, auditLogId] = value.split('~');
  if (!timestampSchema.safeParse(createdAt).success) return false;
  return uuid.safeParse(auditLogId).success;
}, 'Invalid audit cursor');

export const auditCursorSchema = cursor.transform(value => {
  const [createdAt, auditLogId] = value.split('~');
  return createdAt + '~' + auditLogId.toLowerCase();
});

const safeFilterCharacters = /^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]*$/u;
const identifierPattern = /^[A-Za-z][A-Za-z0-9_.-]*$/;

// Reject control and formatting characters before trimming.
const textFilterSchema = z.string().regex(safeFilterCharacters).trim().max(100);
const auditLabelSchema = z.string().min(1).max(100).regex(identifierPattern);
const exactLabelSchema = textFilterSchema.pipe(auditLabelSchema);

const numericString = z.string().regex(/^\d+$/).transform(Number);
const limitSchema = z.union([z.number(), numericString])
  .pipe(z.number().int().min(1).max(50))
  .default(20);

export const auditQuerySchema = z.strictObject({
  // This is the subject of the investigation. The admin comes from authentication.
  actorUserId: inputId.optional(),
  action: exactLabelSchema.optional(),
  entityType: exactLabelSchema.optional(),
  entityId: inputId.optional(),
  requestId: inputId.optional(),
  outcome: auditOutcomeSchema.optional(),
  search: textFilterSchema.min(2).optional(),
  from: dateBoundSchema.optional(),
  to: dateBoundSchema.optional(),
  limit: limitSchema,
  cursor: auditCursorSchema.optional(),
}).refine(({ from, to }) => {
  if (!from || !to) return true;
  return from < to;
}, {
  path: ['to'], message: 'End time must be after start time',
});

// Audit labels are identifiers. Never pass arbitrary descriptive text through here.
export const auditLogSchema = z.strictObject({
  id: resultId,
  actorUserId: resultId.nullable(),
  action: auditLabelSchema,
  entityType: auditLabelSchema,
  entityId: resultId.nullable(),
  requestId: resultId.nullable(),
  outcome: auditOutcomeSchema,
  createdAt: timestampSchema,
});

// Only category_guard's explicitly approved category IDs may leave the database.
const categoryChangeSchema = z.strictObject({ category: resultId }).nullable();
export const auditLogDetailsSchema = auditLogSchema.extend({
  oldValues: categoryChangeSchema,
  newValues: categoryChangeSchema,
}).refine(log => {
  // Fully redacted details are always allowed.
  if (log.oldValues === null && log.newValues === null) return true;

  if (log.action !== 'RECLASSIFY') return false;
  if (log.entityType !== 'services') return false;
  if (log.outcome !== 'SUCCESS') return false;
  if (log.entityId === null) return false;
  if (log.oldValues === null || log.newValues === null) return false;

  return log.oldValues.category !== log.newValues.category;
}, 'Unexpected audit details');

export const auditLogPageSchema = z.strictObject({
  auditLogs: z.array(auditLogSchema).max(50),
  nextCursor: cursor.nullable(),
}).refine(({ auditLogs, nextCursor }) => {
  const seenIds = new Set<string>();
  let previousCursor: string | undefined;

  for (const log of auditLogs) {
    if (seenIds.has(log.id)) return false;
    seenIds.add(log.id);

    const currentCursor = log.createdAt + '~' + log.id;
    if (previousCursor && currentCursor >= previousCursor) return false;
    previousCursor = currentCursor;
  }

  if (nextCursor === null) return true;
  return nextCursor === previousCursor;
}, 'Invalid audit page order or cursor');
