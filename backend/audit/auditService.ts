import type { Pool } from 'pg';
import { z } from 'zod';
import {
  auditLogDetailsSchema,
  auditLogPageSchema,
  auditLogParamsSchema,
  auditQuerySchema,
} from './auditValidation.ts';

const adminIdSchema = z.uuid().toLowerCase();
const exactFilterFields = [
  'actorUserId',
  'action',
  'entityType',
  'entityId',
  'requestId',
  'outcome',
] as const;

type Database = Pick<Pool, 'query'>;
type QueryValue = string | number | null;
type DatabaseRow = { result: unknown };
type AuditQuery = z.input<typeof auditQuerySchema>;
export type AuditLogPage = z.infer<typeof auditLogPageSchema>;
export type AuditLogDetails = z.infer<typeof auditLogDetailsSchema>;

export class AuditService {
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
    if (rows.length !== 1) {
      throw new Error('Invalid audit database response');
    }

    const parsed = schema.safeParse(rows[0].result);
    if (!parsed.success) throw new Error('Invalid audit database response');
    return parsed.data;
  }

  async getAuditLogs(adminId: string, query: AuditQuery = {}): Promise<AuditLogPage> {
    const normalizedAdminId = adminIdSchema.parse(adminId);
    const { limit, cursor, ...filters } = auditQuerySchema.parse(query);
    const search = filters.search?.toLowerCase();

    // The page schema already checks unique IDs, descending order and the last cursor.
    const pageSchema = auditLogPageSchema.refine(({ auditLogs, nextCursor }) => {
      if (auditLogs.length > limit) return false;
      if (nextCursor !== null && auditLogs.length !== limit) return false;

      for (const log of auditLogs) {
        const currentCursor = log.createdAt + '~' + log.id;
        if (cursor && currentCursor >= cursor) return false;

        // Inclusive start, exclusive end.
        if (filters.from && log.createdAt < filters.from) return false;
        if (filters.to && log.createdAt >= filters.to) return false;

        if (search) {
          const matchesAction = log.action.toLowerCase().includes(search);
          const matchesEntityType = log.entityType.toLowerCase().includes(search);
          if (!matchesAction && !matchesEntityType) return false;
        }

        for (const field of exactFilterFields) {
          const expectedValue = filters[field];
          if (expectedValue === undefined) continue;
          if (log[field] !== expectedValue) return false;
        }
      }

      return true;
    });

    return this.queryOne(
      pageSchema,
      'SELECT tv.audit_logs_for($1::uuid, $2::jsonb, $3::integer, $4::text) AS result',
      [normalizedAdminId, JSON.stringify(filters), limit, cursor ?? null],
    );
  }

  async getAuditLogDetails(adminId: string, auditLogId: string): Promise<AuditLogDetails> {
    const normalizedAdminId = adminIdSchema.parse(adminId);
    const requestedLogId = auditLogParamsSchema.parse({ auditLogId }).auditLogId;
    return this.queryOne(
      auditLogDetailsSchema.refine(log => log.id === requestedLogId),
      'SELECT tv.audit_log_details($1::uuid, $2::uuid) AS result',
      [normalizedAdminId, requestedLogId],
    );
  }
}
