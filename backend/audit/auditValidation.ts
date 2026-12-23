import { z } from 'zod';

const uuid = z.uuid();
const inputId = uuid.toLowerCase();
const resultId = uuid.lowercase();
const timestamp = z.iso.datetime({ precision: 6 }).refine(value => !value.startsWith('0000-'),
  'Year must be between 0001 and 9999');

export const auditLogParamsSchema = z.strictObject({ auditLogId: inputId });
export const auditReadBodySchema = z.strictObject({}).optional();
export const auditOutcomeSchema = z.enum(['SUCCESS', 'FAILURE']);

// Normalize UTC bounds without losing PostgreSQL microseconds through Date.
const dateBound = z.iso.datetime().regex(/T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/)
  .transform(value => {
    const [seconds, fraction = ''] = value.slice(0, -1).split('.');
    return seconds + '.' + fraction.padEnd(6, '0') + 'Z';
  }).pipe(timestamp);

const cursor = z.string().length(64).refine(value => {
  const [time, id] = value.split('~');
  return timestamp.safeParse(time).success && uuid.safeParse(id).success;
}, 'Invalid audit cursor');

export const auditCursorSchema = cursor.transform(value => {
  const [time, id] = value.split('~');
  return time + '~' + id.toLowerCase();
});

// Check controls before trimming so leading and trailing format characters fail too.
const filter = z.string().regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]*$/u).trim().max(100);
const label = z.string().min(1).max(100).regex(/^[A-Za-z][A-Za-z0-9_.-]*$/);
const exactLabel = filter.pipe(label);

export const auditQuerySchema = z.strictObject({
  // This is the subject of the investigation. The admin comes from authentication.
  actorUserId: inputId.optional(),
  action: exactLabel.optional(),
  entityType: exactLabel.optional(),
  entityId: inputId.optional(),
  requestId: inputId.optional(),
  outcome: auditOutcomeSchema.optional(),
  search: filter.min(2).optional(),
  from: dateBound.optional(),
  to: dateBound.optional(),
  limit: z.union([z.number(), z.string().regex(/^\d+$/).transform(Number)])
    .pipe(z.number().int().min(1).max(50))
    .default(20),
  cursor: auditCursorSchema.optional(),
}).refine(({ from, to }) => !from || !to || from < to, {
  path: ['to'], message: 'End time must be after start time',
});

// Audit labels are identifiers. Never pass arbitrary descriptive text through here.
export const auditLogSchema = z.strictObject({
  id: resultId,
  actorUserId: resultId.nullable(),
  action: label,
  entityType: label,
  entityId: resultId.nullable(),
  requestId: resultId.nullable(),
  outcome: auditOutcomeSchema,
  createdAt: timestamp,
});

// Only category_guard's explicitly approved category IDs may leave the database.
const category = z.strictObject({ category: resultId }).nullable();
export const auditLogDetailsSchema = auditLogSchema.extend({
  oldValues: category,
  newValues: category,
}).refine(log => {
  if (log.oldValues === null && log.newValues === null) return true;
  return log.action === 'RECLASSIFY' && log.entityType === 'services' &&
    log.outcome === 'SUCCESS' && log.entityId !== null &&
    log.oldValues !== null && log.newValues !== null &&
    log.oldValues.category !== log.newValues.category;
}, 'Unexpected audit details');

export const auditLogPageSchema = z.strictObject({
  auditLogs: z.array(auditLogSchema).max(50),
  nextCursor: cursor.nullable(),
}).refine(({ auditLogs, nextCursor }) => {
  const seen = new Set<string>();
  let previous: string | undefined;
  for (const log of auditLogs) {
    const key = log.createdAt + '~' + log.id;
    if (seen.has(log.id) || (previous && key >= previous)) return false;
    seen.add(log.id);
    previous = key;
  }
  return nextCursor === null || nextCursor === previous;
}, 'Invalid audit page order or cursor');
