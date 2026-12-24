import type { Pool } from 'pg';
import { z } from 'zod';
import {
  markAllReadResultSchema,
  markReadResultSchema,
  notificationPageSchema,
  notificationQuerySchema,
  unreadCountSchema,
} from './notificationValidation.ts';

const uuid = z.uuid().toLowerCase();
type Database = Pick<Pool, 'query'>;
type QueryValue = string | number | boolean | null;
type DatabaseRow = { result: unknown };
type NotificationQuery = z.input<typeof notificationQuerySchema>;
export type NotificationPage = z.infer<typeof notificationPageSchema>;
export type UnreadCount = z.infer<typeof unreadCountSchema>;
export type MarkReadResult = z.infer<typeof markReadResultSchema>;
export type MarkAllReadResult = z.infer<typeof markAllReadResultSchema>;

export class NotificationService {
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
      throw new Error('Invalid notification database response');
    }

    const parsed = schema.safeParse(rows[0].result);
    if (!parsed.success) throw new Error('Invalid notification database response');
    return parsed.data;
  }

  async getNotifications(actorId: string, query: NotificationQuery = {}): Promise<NotificationPage> {
    const normalizedActorId = uuid.parse(actorId);
    const { limit, cursor, unreadOnly, type } = notificationQuerySchema.parse(query);

    // The shared schema checks ordering, unique IDs and the outgoing cursor.
    const pageSchema = notificationPageSchema.refine(({ notifications, nextCursor }) => {
      if (notifications.length > limit) return false;
      if (nextCursor !== null && notifications.length !== limit) return false;

      for (const notification of notifications) {
        const currentCursor = notification.createdAt + '~' + notification.id;
        if (cursor && currentCursor >= cursor) return false;
        if (unreadOnly && notification.readAt !== null) return false;
        if (type && notification.type !== type) return false;
      }

      return true;
    });

    return this.queryOne(
      pageSchema,
      'SELECT tv.notifications_for($1::uuid, $2::integer, $3::text, $4::boolean, $5::tv.notification_type) AS result',
      [normalizedActorId, limit, cursor ?? null, unreadOnly, type ?? null],
    );
  }

  async getUnreadCount(actorId: string): Promise<UnreadCount> {
    return this.queryOne(
      unreadCountSchema,
      'SELECT tv.notification_unread_count($1::uuid) AS result',
      [uuid.parse(actorId)],
    );
  }

  async markNotificationRead(actorId: string, notificationId: string): Promise<MarkReadResult> {
    const requestedNotificationId = uuid.parse(notificationId);
    return this.queryOne(
      markReadResultSchema.refine(result => result.id === requestedNotificationId),
      'SELECT tv.mark_notification_read($1::uuid, $2::uuid) AS result',
      [uuid.parse(actorId), requestedNotificationId],
    );
  }

  async markAllNotificationsRead(actorId: string): Promise<MarkAllReadResult> {
    return this.queryOne(
      markAllReadResultSchema,
      'SELECT tv.mark_all_notifications_read($1::uuid) AS result',
      [uuid.parse(actorId)],
    );
  }
}
