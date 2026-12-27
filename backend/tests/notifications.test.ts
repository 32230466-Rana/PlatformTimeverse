import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import pg from 'pg';
import { once } from 'node:events';
import express, { type Request, type Response } from 'express';
import { createNotificationRouter } from '../notifications/notificationRoutes.ts';
import { createNotificationController } from '../notifications/notificationController.ts';
import { NotificationService } from '../notifications/notificationService.ts';
import {
  markAllReadResultSchema,
  markReadResultSchema,
  notificationCursorSchema,
  notificationPageSchema,
  notificationParamsSchema,
  notificationQuerySchema,
  notificationReadBodySchema,
  notificationSchema,
  notificationTypeSchema,
  unreadCountSchema,
} from '../notifications/notificationValidation.ts';

const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const other = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const time = '2026-12-22T10:30:00.123456Z';
const later = '2026-12-22T10:30:00.123457Z';
const cursor = time + '~' + id;
const item = {
  id, type: 'BOOKING', title: 'Confirmed', message: 'Your booking is confirmed.',
  bookingId: other, wishId: null, readAt: null, createdAt: time,
};

test('path accepts only notificationId and normalizes valid UUIDs', () => {
  assert.deepEqual(notificationParamsSchema.parse({ notificationId: id.toUpperCase() }), { notificationId: id });
  for (const notificationId of [null, 1, 'bad', id + ' ', id.replace('-8aaa-', '-1aaa-')]) {
    assert.equal(notificationParamsSchema.safeParse({ notificationId }).success, false);
  }
  assert.equal(notificationParamsSchema.safeParse({ notificationId: id, userId: other }).success, false);
});

test('accepts exactly the six database notification types', () => {
  const types = ['REMINDER', 'CANCELLATION', 'COMPLETION', 'DISPUTE', 'WISH', 'BOOKING'];
  assert.deepEqual(notificationTypeSchema.options, types);
  for (const type of types) {
    assert.equal(notificationQuerySchema.parse({ type }).type, type);
    assert.equal(notificationSchema.parse({ ...item, type }).type, type);
  }
  for (const type of ['CHAT', 'wish', '', null, ['WISH']]) {
    assert.equal(notificationQuerySchema.safeParse({ type }).success, false);
  }
});

test('pagination defaults and bounds', () => {
  assert.deepEqual(notificationQuerySchema.parse({}), { limit: 20, unreadOnly: false });
  for (const limit of [1, '1', 50, '50']) {
    assert.equal(notificationQuerySchema.parse({ limit }).limit, Number(limit));
  }
  for (const limit of [0, -1, '51', '1.5', 2.5, '2e1', ' 1', '', null, true, ['1']]) {
    assert.equal(notificationQuerySchema.safeParse({ limit }).success, false);
  }
});

test('unreadOnly parses false explicitly and rejects ambiguous values', () => {
  for (const value of [true, false]) {
    for (const unreadOnly of [value, String(value)]) {
      assert.equal(notificationQuerySchema.parse({ unreadOnly }).unreadOnly, value);
    }
  }
  for (const unreadOnly of [1, 0, '0', '1', 'yes', 'False', '', 'true ', null, ['true']]) {
    assert.equal(notificationQuerySchema.safeParse({ unreadOnly }).success, false);
  }
});

test('cursor retains UTC microseconds and normalizes only the UUID', () => {
  assert.equal(notificationQuerySchema.parse({ cursor: time + '~' + id.toUpperCase() }).cursor, cursor);
  for (const value of [id, null, cursor + ' ', cursor.replace('~', ':'), cursor.replace('456Z', 'Z'),
    cursor.replace('12-22', '02-30'), cursor.replace('Z', '+00:00'), cursor.slice(0, -1) + 'x']) {
    assert.equal(notificationCursorSchema.safeParse(value).success, false);
  }
});

test('forged identities, read overrides and unknown fields fail', () => {
  notificationReadBodySchema.parse(undefined);
  notificationReadBodySchema.parse({});
  for (const key of ['actorId', 'userId', 'recipientId', 'readAt', 'createdAt', 'deduplicationKey', 'isRead', 'extra']) {
    assert.equal(notificationReadBodySchema.safeParse({ [key]: id }).success, false);
    assert.equal(notificationQuerySchema.safeParse({ [key]: id }).success, false);
  }
});

test('public metadata rejects private fields, invalid text and noncanonical IDs', () => {
  notificationSchema.parse({ ...item, title: 'x'.repeat(150), bookingId: null, wishId: other });
  for (const invalid of [{ title: 'x'.repeat(151) }, { title: ' ' }, { title: 'a\0b' },
    { message: '' }, { message: 'a\0b' }, { userId: id }, { deduplication_key: 'private' },
    { deduplicationKey: 'private' }, { bookingId: 'bad' }, { wishId: other.toUpperCase() },
    { id: id.toUpperCase() }, { type: 'UNKNOWN' }]) {
    assert.equal(notificationSchema.safeParse({ ...item, ...invalid }).success, false);
  }
});

test('read timestamps preserve microseconds and cannot precede creation', () => {
  for (const readAt of [null, time, later]) notificationSchema.parse({ ...item, readAt });
  for (const readAt of [time.replace('456Z', '455Z'), 'invalid', time.replace('456Z', 'Z')]) {
    assert.equal(notificationSchema.safeParse({ ...item, readAt }).success, false);
  }
  markReadResultSchema.parse({ id, readAt: later });
  for (const invalid of [{ id, readAt: null }, { id, readAt: time, actorId: other }, { id: 'bad', readAt: time }]) {
    assert.equal(markReadResultSchema.safeParse(invalid).success, false);
  }
});

test('pages require descending timestamp and UUID order, unique IDs and matching cursor', () => {
  const higher = { ...item, id: other };
  notificationPageSchema.parse({ notifications: [], nextCursor: null });
  notificationPageSchema.parse({ notifications: [higher, item], nextCursor: cursor });
  notificationPageSchema.parse({ notifications: [{ ...item, createdAt: later }, higher], nextCursor: null });
  for (const notifications of [[item, higher], [{ ...item, createdAt: later }, item],
    [item, { ...higher, createdAt: later }], Array(51).fill(item)]) {
    assert.equal(notificationPageSchema.safeParse({ notifications, nextCursor: null }).success, false);
  }
  for (const invalid of [{ notifications: [], nextCursor: cursor },
    { notifications: [higher], nextCursor: cursor }, { notifications: [], nextCursor: null, extra: true }]) {
    assert.equal(notificationPageSchema.safeParse(invalid).success, false);
  }
});

test('unread and updated counts preserve exact unsigned values within signed BIGINT', () => {
  for (const value of ['0', '1', '9007199254740993', '9223372036854775807']) {
    assert.equal(unreadCountSchema.parse({ unreadCount: value }).unreadCount, value);
    assert.equal(markAllReadResultSchema.parse({ updatedCount: value }).updatedCount, value);
  }
  for (const value of [0, 1n, '', '00', '01', '-1', '+1', '1.0', '1e2', ' 1', '9223372036854775808', '1'.repeat(20)]) {
    assert.equal(unreadCountSchema.safeParse({ unreadCount: value }).success, false);
    assert.equal(markAllReadResultSchema.safeParse({ updatedCount: value }).success, false);
  }
  assert.equal(unreadCountSchema.safeParse({ unreadCount: '1', userId: id }).success, false);
  assert.equal(markAllReadResultSchema.safeParse({ updatedCount: '1', extra: true }).success, false);
});

const actor = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const maxCount = '9223372036854775807';

function fixture(t: TestContext) {
  const pool = new pg.Pool();
  t.after(() => pool.end());
  const calls: [string, unknown[]][] = [];
  const replies: unknown[][] = [];
  t.mock.method(pool, 'query', async (sql: string, values: unknown[]) => {
    calls.push([sql, values]);
    const results = replies.shift();
    if (!results) throw new Error('Unexpected query');
    return { rows: results.map(result => ({ result })) };
  });
  return { service: new NotificationService(pool), calls, replies };
}

test('service binds defaults and preserves cursor precision and filters', async t => {
  const { service, calls, replies } = fixture(t);
  const empty = { notifications: [], nextCursor: null };
  const page = { notifications: [item], nextCursor: cursor };
  replies.push([empty], [page], [page]);
  assert.deepEqual(await service.getNotifications(actor.toUpperCase()), empty);
  const sql = 'SELECT tv.notifications_for($1::uuid, $2::integer, $3::text, $4::boolean, $5::tv.notification_type) AS result';
  assert.deepEqual(calls[0], [sql, [actor, 20, null, false, null]]);
  for (const boundary of [later + '~' + id, time + '~' + other]) {
    const query = { limit: '1', cursor: boundary, unreadOnly: 'true', type: 'BOOKING' } as const;
    assert.deepEqual(await service.getNotifications(actor, query), page);
    assert.deepEqual(calls.at(-1), [sql, [actor, 1, boundary, true, 'BOOKING']]);
  }
});

test('service rejects out-of-range pages, duplicates, filter mismatches and private fields', async t => {
  const { service, replies } = fixture(t);
  const query = { limit: 2, cursor: later + '~' + id, unreadOnly: true, type: 'BOOKING' } as const;
  const higher = { ...item, id: other };
  for (const notifications of [
    [{ ...item, createdAt: later }], [{ ...higher, createdAt: later }],
    [{ ...item, readAt: time }], [{ ...item, type: 'WISH' }], [{ ...item, userId: actor }],
    [item, higher], [item, item], [higher, item, { ...item, createdAt: time.replace('456Z', '455Z') }],
  ]) {
    replies.push([{ notifications, nextCursor: null }]);
    await assert.rejects(service.getNotifications(actor, query), /Invalid notification database response/);
  }
  replies.push([{ notifications: [item], nextCursor: cursor }]);
  await assert.rejects(service.getNotifications(actor, query), /Invalid notification database response/);
});

test('count and bulk read use only the actor and preserve BIGINT results', async t => {
  const { service, replies, calls } = fixture(t);
  replies.push([{ unreadCount: maxCount }], [{ updatedCount: maxCount }], [{ updatedCount: '0' }]);
  assert.deepEqual(await service.getUnreadCount(actor), { unreadCount: maxCount });
  assert.deepEqual(await service.markAllNotificationsRead(actor), { updatedCount: maxCount });
  assert.deepEqual(await service.markAllNotificationsRead(actor), { updatedCount: '0' });
  assert.deepEqual(calls[0], ['SELECT tv.notification_unread_count($1::uuid) AS result', [actor]]);
  assert.deepEqual(calls[1], ['SELECT tv.mark_all_notifications_read($1::uuid) AS result', [actor]]);
});

test('single read binds both IDs and verifies the returned resource', async t => {
  const { service, replies, calls } = fixture(t);
  const result = { id, readAt: later };
  replies.push([result], [{ ...result, id: other }], [{ ...result, readAt: null }]);
  assert.deepEqual(await service.markNotificationRead(actor, id.toUpperCase()), result);
  assert.deepEqual(calls[0], ['SELECT tv.mark_notification_read($1::uuid, $2::uuid) AS result', [actor, id]]);
  await assert.rejects(service.markNotificationRead(actor, id), /Invalid notification database response/);
  await assert.rejects(service.markNotificationRead(actor, id), /Invalid notification database response/);
});

test('service rejects invalid inputs before accessing the pool', async t => {
  const { service, calls } = fixture(t);
  await assert.rejects(service.getNotifications(actor, { limit: 51 }));
  await assert.rejects(service.getNotifications(actor, { cursor: 'invalid' }));
  await assert.rejects(service.getNotifications('invalid'));
  await assert.rejects(service.getUnreadCount('invalid'));
  await assert.rejects(service.markNotificationRead(actor, 'invalid'));
  await assert.rejects(service.markNotificationRead('invalid', id));
  await assert.rejects(service.markAllNotificationsRead('invalid'));
  assert.equal(calls.length, 0);
});

test('service rejects missing, extra, null and malformed database results', async t => {
  const { service, replies } = fixture(t);
  const count = { unreadCount: '1' };
  for (const rows of [[], [null], [count, count], [{ unreadCount: 1 }], [{ ...count, private: true }]]) {
    replies.push(rows);
    await assert.rejects(service.getUnreadCount(actor), /Invalid notification database response/);
  }
  replies.push([{ updatedCount: '9223372036854775808' }]);
  await assert.rejects(service.markAllNotificationsRead(actor), /Invalid notification database response/);
});

test('query errors propagate for shared error handling without retrying writes', async t => {
  const pool = new pg.Pool();
  t.after(() => pool.end());
  const failure = Object.assign(new Error('not found'), { code: 'P0002' });
  const query = t.mock.method(pool, 'query', async () => { throw failure; });
  const service = new NotificationService(pool);
  await assert.rejects(service.markNotificationRead(actor, id), { code: 'P0002' });
  assert.equal(query.mock.callCount(), 1);
});

type Controller = ReturnType<typeof createNotificationController>;
const handlers: (keyof Controller)[] = [
  'getNotifications', 'getUnreadCount', 'markNotificationRead', 'markAllNotificationsRead',
];

async function invoke(handler: Controller[keyof Controller], input: Partial<Request> = {}) {
  const req = { params: {}, query: {}, ...input } as Request;
  const output = { status: 0, body: undefined as unknown, headers: {} as Record<string, string> };
  const res = {
    set(name: string, value: string) { output.headers[name] = value; return this; },
    status(status: number) { output.status = status; return this; },
    json(body: unknown) { output.body = body; return this; },
  } as Response;
  await handler(req, res);
  return output;
}

test('controller dispatches all four operations with verified identity and validated inputs', async t => {
  const { service, calls, replies } = fixture(t);
  const controller = createNotificationController(service, async () => actor.toUpperCase());
  const page = { notifications: [item], nextCursor: cursor };
  const count = { unreadCount: maxCount };
  const read = { id, readAt: later };
  const bulk = { updatedCount: '0' };
  replies.push([page], [count], [read], [bulk]);
  const results = [
    await invoke(controller.getNotifications, {
      query: { limit: '1', type: 'BOOKING', unreadOnly: 'false', cursor: later + '~' + id },
    }),
    await invoke(controller.getUnreadCount),
    await invoke(controller.markNotificationRead, { params: { notificationId: id.toUpperCase() } }),
    await invoke(controller.markAllNotificationsRead, { body: {} }),
  ];
  for (const result of results) {
    assert.equal(result.status, 200);
    assert.equal(result.headers['Cache-Control'], 'private, no-store');
  }
  assert.deepEqual(results.map(result => result.body), [page, count, read, bulk]);
  assert.deepEqual(calls.map(call => call[1]), [
    [actor, 1, later + '~' + id, false, 'BOOKING'], [actor], [actor, id], [actor],
  ]);
});

test('all handlers require a verified actor before validation and isolate resolver failures', async t => {
  const { service, calls } = fixture(t);
  for (const identity of [undefined, null, 'bad']) {
    const controller = createNotificationController(service, () => identity);
    for (const name of handlers) {
      const result = await invoke(controller[name], { body: { actorId: actor } });
      assert.equal(result.status, 401);
    }
  }
  const controller = createNotificationController(service, async () => {
    throw Object.assign(new Error('private identity details'), { code: 'P0002' });
  });
  const result = await invoke(controller.getUnreadCount);
  assert.equal(result.status, 500);
  assert.deepEqual(result.body, { code: 'INTERNAL_SERVER_ERROR', error: 'An unexpected error occurred' });
  assert.equal(calls.length, 0);
});

test('controllers reject invalid pagination, extra parameters and client identity or read overrides', async t => {
  const { service, calls } = fixture(t);
  const controller = createNotificationController(service, () => actor);
  for (const name of handlers) {
    const params: Request['params'] = name === 'markNotificationRead' ? { notificationId: id } : {};
    for (const body of [{ actorId: other }, { readAt: time }, null, []]) {
      assert.equal((await invoke(controller[name], { params, body })).status, 400);
    }
    assert.equal((await invoke(controller[name], { params, query: { userId: other } })).status, 400);
    assert.equal((await invoke(controller[name], { params: { ...params, extra: id } })).status, 400);
  }
  for (const query of [{ cursor: 'bad' }, { limit: '0' }, { type: 'CHAT' }, { unreadOnly: '0' }]) {
    const result = await invoke(controller.getNotifications, { query });
    assert.equal(result.status, 400);
    assert.deepEqual(result.body, { code: 'VALIDATION_ERROR', error: 'Invalid request data' });
  }
  assert.equal((await invoke(controller.markNotificationRead, { params: { notificationId: 'bad' } })).status, 400);
  assert.equal((await invoke(controller.getUnreadCount, { query: { limit: '1' } })).status, 400);
  assert.equal(calls.length, 0);
});

test('controller allowlists database failures and conceals SQL and private details', async t => {
  const { service } = fixture(t);
  for (const [code, message, status, expected] of [
    ['P0002', 'private row', 404, 'NOT_FOUND'],
    ['P0001', 'disabled', 403, 'ACCOUNT_DISABLED'],
    ['P0001', 'invalid cursor', 400, 'INVALID_CURSOR'],
    ['P0001', 'private rule', 500, 'INTERNAL_SERVER_ERROR'],
    ['57014', 'private query', 503, 'DATABASE_TIMEOUT'],
    ['40P01', 'private locks', 503, 'DATABASE_BUSY'],
    ['08006', 'private host', 503, 'DATABASE_UNAVAILABLE'],
    ['XX000', 'private details', 500, 'INTERNAL_SERVER_ERROR'],
  ] as const) {
    const controller = createNotificationController({
      getNotifications: service.getNotifications,
      getUnreadCount: service.getUnreadCount,
      markAllNotificationsRead: service.markAllNotificationsRead,
      async markNotificationRead() {
        throw Object.assign(new Error(message), { code, detail: 'private SQL' });
      },
    }, () => actor);
    const result = await invoke(controller.markNotificationRead, { params: { notificationId: id } });
    assert.equal(result.status, status);
    assert.equal((result.body as { code: string }).code, expected);
    assert.doesNotMatch(JSON.stringify(result.body), /private|SQL|P000/);
  }
});

test('malformed database results produce generic 500 responses', async t => {
  const { service, replies } = fixture(t);
  const controller = createNotificationController(service, () => actor);
  replies.push([{ unreadCount: '1', deduplicationKey: 'private' }]);
  const result = await invoke(controller.getUnreadCount);
  assert.equal(result.status, 500);
  assert.deepEqual(result.body, { code: 'INTERNAL_SERVER_ERROR', error: 'An unexpected error occurred' });
});

class SharedError extends Error {
  statusCode: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.statusCode = status;
    this.code = code;
  }
}

test('optional shared HttpError constructor forwards sanitized failures to Express 5', async t => {
  const { service, replies } = fixture(t);
  const controller = createNotificationController(service, () => actor, SharedError);
  await assert.rejects(invoke(controller.markNotificationRead), { statusCode: 400, code: 'VALIDATION_ERROR' });
  replies.push([null]);
  await assert.rejects(invoke(controller.getUnreadCount), {
    statusCode: 500, code: 'INTERNAL_SERVER_ERROR', message: 'An unexpected error occurred',
  });
});

async function httpFixture(t: TestContext, deny = false) {
  const mock = fixture(t);
  const resolveActor = t.mock.fn(() => actor);
  const controller = createNotificationController(mock.service, resolveActor);
  const app = express();
  app.use(express.json());
  app.use('/api', createNotificationRouter(controller, (_req, res, next) => {
    if (deny) return res.sendStatus(401);
    next();
  }));

  const server = app.listen(0, '127.0.0.1');
  t.after(async () => {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
  });
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const url = 'http://127.0.0.1:' + address.port + '/api/notifications';
  function patch(path: string, body?: unknown) {
    return fetch(url + path, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  }
  return { ...mock, resolveActor, url, patch };
}

test('HTTP authentication stops all four routes before identity resolution and SQL', async t => {
  const { url, patch, calls, resolveActor } = await httpFixture(t, true);
  const responses = [
    await fetch(url), await fetch(url + '/unread-count'),
    await patch('/' + id + '/read'), await patch('/read-all'),
  ];
  for (const response of responses) assert.equal(response.status, 401);
  assert.equal(resolveActor.mock.callCount(), 0);
  assert.equal(calls.length, 0);
});

test('HTTP inbox carries pagination and filters across pages without losing microseconds', async t => {
  const { url, replies, calls } = await httpFixture(t);
  const first = { notifications: [item], nextCursor: cursor };
  const last = { notifications: [], nextCursor: null };
  replies.push([first], [last]);
  const query = '?limit=1&unreadOnly=true&type=BOOKING';
  const response = await fetch(url + query);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual(await response.json(), first);
  const next = await fetch(url + query + '&cursor=' + encodeURIComponent(cursor));
  assert.equal(next.status, 200);
  assert.deepEqual(await next.json(), last);
  assert.deepEqual(calls.map(call => call[1]), [
    [actor, 1, null, true, 'BOOKING'], [actor, 1, cursor, true, 'BOOKING'],
  ]);
});

test('HTTP unread count and both read operations map to the correct service methods', async t => {
  const { url, patch, calls, replies } = await httpFixture(t);
  const count = { unreadCount: maxCount };
  const read = { id, readAt: later };
  const bulk = { updatedCount: '0' };
  replies.push([count], [read], [bulk]);
  const responses = [
    await fetch(url + '/unread-count'),
    await patch('/' + id.toUpperCase() + '/read'),
    await patch('/read-all', {}),
  ];
  for (const response of responses) assert.equal(response.status, 200);
  assert.deepEqual(await Promise.all(responses.map(response => response.json())), [count, read, bulk]);
  assert.deepEqual(calls.map(call => call[1]), [[actor], [actor, id], [actor]]);
});

test('HTTP rejects invalid filters, pagination, forged identities and timestamps before SQL', async t => {
  const { url, patch, calls } = await httpFixture(t);
  const responses = [
    await fetch(url + '?cursor=bad'), await fetch(url + '?limit=51'),
    await fetch(url + '?unreadOnly=1'), await fetch(url + '?type=CHAT'),
    await fetch(url + '?limit=1&limit=2'), await fetch(url + '/unread-count?userId=' + other),
    await patch('/invalid/read'), await patch('/' + id + '/read', { readAt: time }),
    await patch('/read-all', { actorId: other }),
  ];
  for (const response of responses) {
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { error: 'Invalid request data', code: 'VALIDATION_ERROR' });
  }
  assert.equal(calls.length, 0);
});

test('HTTP conceals foreign notifications and sanitizes database failures and malformed results', async t => {
  const { service, patch, replies, url } = await httpFixture(t);
  t.mock.method(service, 'markNotificationRead', async () => {
    throw Object.assign(new Error('private recipient'), { code: 'P0002' });
  });
  const missing = await patch('/' + id + '/read');
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), { error: 'Notification not found', code: 'NOT_FOUND' });
  t.mock.method(service, 'markAllNotificationsRead', async () => {
    throw Object.assign(new Error('private SQL'), { code: '57014' });
  });
  const timeout = await patch('/read-all');
  assert.equal(timeout.status, 503);
  assert.deepEqual(await timeout.json(), { error: 'Service temporarily unavailable', code: 'DATABASE_TIMEOUT' });
  replies.push([{ notifications: [{ ...item, deduplicationKey: 'private' }], nextCursor: null }]);
  const failed = await fetch(url);
  assert.equal(failed.status, 500);
  assert.deepEqual(await failed.json(), { error: 'An unexpected error occurred', code: 'INTERNAL_SERVER_ERROR' });
});

test('HTTP rejects unsupported framed bodies before read operations, including chunked requests', async t => {
  const { url, calls, replies } = await httpFixture(t);
  for (const [path, type] of [
    ['/read-all', 'text/plain'],
    ['/' + id + '/read', 'application/x-www-form-urlencoded'],
    ['/read-all', 'multipart/form-data; boundary=test'],
  ]) {
    const response = await fetch(url + path, {
      method: 'PATCH', headers: { 'Content-Type': type }, body: 'actorId=' + other,
    });
    assert.equal(response.status, 415);
    assert.deepEqual(await response.json(), {
      code: 'UNSUPPORTED_MEDIA_TYPE', error: 'Expected an empty request or JSON',
    });
  }
  const chunked = await fetch(url + '/read-all', {
    method: 'PATCH', body: new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('unparsed'));
        controller.close();
      },
    }), duplex: 'half',
  } as RequestInit);
  assert.equal(chunked.status, 415);
  assert.equal(calls.length, 0);
  replies.push([{ updatedCount: '0' }]);
  const empty = await fetch(url + '/read-all', { method: 'PATCH' });
  assert.equal(empty.status, 200);
});

test('standalone errors distinguish connection failures from invalid SQLSTATE strings', async t => {
  const { service } = fixture(t);
  let failure: Error;
  t.mock.method(service, 'getUnreadCount', async () => { throw failure; });
  const controller = createNotificationController(service, () => actor);
  for (failure of [
    Object.assign(new Error('private'), { code: 'ECONNRESET' }),
    Object.assign(new Error('private'), { code: '08P01' }),
    new Error('timeout exceeded when trying to connect'),
    new Error('Connection terminated unexpectedly'),
  ]) {
    const result = await invoke(controller.getUnreadCount);
    assert.equal(result.status, 503);
    assert.deepEqual(result.body, { code: 'DATABASE_UNAVAILABLE', error: 'Service temporarily unavailable' });
  }
  for (const code of ['08abc', '08???', '0800', '080000', '08 A1']) {
    failure = Object.assign(new Error('private'), { code });
    const result = await invoke(controller.getUnreadCount);
    assert.equal(result.status, 500);
    assert.deepEqual(result.body, { code: 'INTERNAL_SERVER_ERROR', error: 'An unexpected error occurred' });
  }
});

test('shared validation and mapped errors reach Express while inbox business errors stay local', async t => {
  const { service, calls, replies } = fixture(t);
  const validation = new Error('validation sentinel');
  const mapped = new Error('mapped sentinel');
  const dbFailure = Object.assign(new Error('private'), { code: '08006' });
  const mapPgError = t.mock.fn((error: unknown) => error === dbFailure ? mapped : undefined);
  const controller = createNotificationController(service, () => actor, {
    HttpError: SharedError,
    parseInput(schema, raw) {
      try { return schema.parse(raw); } catch { throw validation; }
    },
    mapPgError,
  });
  await assert.rejects(invoke(controller.getNotifications, { query: { limit: '0' } }), validation);
  assert.equal(calls.length, 0);
  replies.push([{ notifications: [], nextCursor: null }]);
  await invoke(controller.getNotifications, { query: { limit: '3', unreadOnly: 'false' } });
  assert.deepEqual(calls[0][1], [actor, 3, null, false, null]);
  let failure = dbFailure;
  t.mock.method(service, 'getUnreadCount', async () => { throw failure; });
  await assert.rejects(invoke(controller.getUnreadCount), mapped);
  failure = Object.assign(new Error('disabled'), { code: 'P0001' });
  await assert.rejects(invoke(controller.getUnreadCount), { statusCode: 403, code: 'ACCOUNT_DISABLED' });
  failure = Object.assign(new Error('private'), { code: 'P0001' });
  await assert.rejects(invoke(controller.getUnreadCount), { statusCode: 500, code: 'INTERNAL_SERVER_ERROR' });
  assert.equal(mapPgError.mock.callCount(), 1);
});
