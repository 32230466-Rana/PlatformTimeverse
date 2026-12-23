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
type Query = z.input<typeof notificationQuerySchema>;
export type NotificationPage = z.infer<typeof notificationPageSchema>;
export type UnreadCount = z.infer<typeof unreadCountSchema>;
export type MarkReadResult = z.infer<typeof markReadResultSchema>;
export type MarkAllReadResult = z.infer<typeof markAllReadResultSchema>;

export class NotificationService {
  private readonly pool: Pick<Pool, 'query'>;

  constructor(pool: Pick<Pool, 'query'>) {
    this.pool = pool;
  }

  private async queryOne<T>(schema: z.ZodType<T>, sql: string, values: (string | number | boolean | null)[]) {
    const { rows } = await this.pool.query<{ result: unknown }>(sql, values);
    const parsed = schema.safeParse(rows.length === 1 ? rows[0].result : undefined);
    if (!parsed.success) throw new Error('Invalid notification database response');
    return parsed.data;
  }

  async getNotifications(actorId: string, query: Query = {}): Promise<NotificationPage> {
    const actor = uuid.parse(actorId);
    const { limit, cursor, unreadOnly, type } = notificationQuerySchema.parse(query);

    // The shared schema checks ordering, unique IDs and the outgoing cursor.
    const page = notificationPageSchema.refine(({ notifications, nextCursor }) => {
      if (notifications.length > limit || (nextCursor && notifications.length !== limit)) return false;
      return notifications.every(item =>
        (!cursor || item.createdAt + '~' + item.id < cursor) &&
        (!unreadOnly || item.readAt === null) &&
        (!type || item.type === type)
      );
    });
    return this.queryOne(
      page,
      'SELECT tv.notifications_for($1::uuid, $2::integer, $3::text, $4::boolean, $5::tv.notification_type) AS result',
      [actor, limit, cursor ?? null, unreadOnly, type ?? null],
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
    const id = uuid.parse(notificationId);
    return this.queryOne(
      markReadResultSchema.refine(result => result.id === id),
      'SELECT tv.mark_notification_read($1::uuid, $2::uuid) AS result',
      [uuid.parse(actorId), id],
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
