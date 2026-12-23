import type { Pool } from 'pg';
import { z } from 'zod';
import {
  auditLogDetailsSchema,
  auditLogPageSchema,
  auditLogParamsSchema,
  auditQuerySchema,
} from './auditValidation.ts';

const adminIdSchema = z.uuid().toLowerCase();
type Query = z.input<typeof auditQuerySchema>;
export type AuditLogPage = z.infer<typeof auditLogPageSchema>;
export type AuditLogDetails = z.infer<typeof auditLogDetailsSchema>;

export class AuditService {
  private readonly pool: Pick<Pool, 'query'>;

  constructor(pool: Pick<Pool, 'query'>) {
    this.pool = pool;
  }

  private async queryOne<T>(schema: z.ZodType<T>, sql: string, values: (string | number | null)[]) {
    const { rows } = await this.pool.query<{ result: unknown }>(sql, values);
    const parsed = schema.safeParse(rows.length === 1 ? rows[0].result : undefined);
    if (!parsed.success) throw new Error('Invalid audit database response');
    return parsed.data;
  }

  async getAuditLogs(adminId: string, query: Query = {}): Promise<AuditLogPage> {
    const admin = adminIdSchema.parse(adminId);
    const { limit, cursor, ...filters } = auditQuerySchema.parse(query);
    const search = filters.search?.toLowerCase();

    // The page schema already checks unique IDs, descending order and the last cursor.
    const page = auditLogPageSchema.refine(({ auditLogs, nextCursor }) => {
      if (auditLogs.length > limit || (nextCursor && auditLogs.length !== limit)) return false;
      return auditLogs.every(log => {
        if (cursor && log.createdAt + '~' + log.id >= cursor) return false;
        if (filters.from && log.createdAt < filters.from) return false;
        if (filters.to && log.createdAt >= filters.to) return false;
        if (search && !log.action.toLowerCase().includes(search) &&
            !log.entityType.toLowerCase().includes(search)) return false;
        for (const key of ['actorUserId', 'action', 'entityType', 'entityId', 'requestId', 'outcome'] as const) {
          if (filters[key] !== undefined && filters[key] !== log[key]) return false;
        }
        return true;
      });
    });

    return this.queryOne(
      page,
      'SELECT tv.audit_logs_for($1::uuid, $2::jsonb, $3::integer, $4::text) AS result',
      [admin, JSON.stringify(filters), limit, cursor ?? null],
    );
  }

  async getAuditLogDetails(adminId: string, auditLogId: string): Promise<AuditLogDetails> {
    const admin = adminIdSchema.parse(adminId);
    const id = auditLogParamsSchema.parse({ auditLogId }).auditLogId;
    return this.queryOne(
      auditLogDetailsSchema.refine(log => log.id === id),
      'SELECT tv.audit_log_details($1::uuid, $2::uuid) AS result',
      [admin, id],
    );
  }
}
