import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import pg from 'pg';
import { ZodError } from 'zod';
import { once } from 'node:events';
import express, { type Request, type Response } from 'express';
import { createChatController, type ChatIdentity } from '../chat/chatController.ts';
import { createChatRouter } from '../chat/chatRoutes.ts';
import { ChatService } from '../chat/chatService.ts';
import {
  bookingParamsSchema,
  chatPaginationSchema,
  conversationParamsSchema,
  markMessagesReadSchema,
  sendMessageSchema,
} from '../chat/chatValidation.ts';

const id = '11111111-1111-4111-8111-111111111111';
const cursor = '2026-12-18T12:00:00.123456Z~' + id;

const actor = '22222222-2222-4222-8222-222222222222';
const booking = '33333333-3333-4333-8333-333333333333';
const thread = '44444444-4444-4444-8444-444444444444';
const createdAt = '2026-12-18T12:00:00.123456Z';
const conversation = { id: thread, bookingId: booking, createdAt, closedAt: null, unreadCount: 2 };
const content = "Let's meet at noon";
const message = { id, conversationId: thread, senderId: actor, content, createdAt, readAt: null };
const receipt = { conversationId: thread, throughMessageId: id, updatedCount: 0 };
const messages = { messages: [message], nextCursor: cursor };
const investigation = { ...messages, bookingId: booking, conversationId: thread };
const conversations = { conversations: [conversation], nextCursor: createdAt + '~' + thread };

function mockChat(t: TestContext) {
  const pool = new pg.Pool();
  t.after(() => pool.end());
  const calls: [string, unknown[]][] = [];
  const db = { rows: [] as { result: unknown }[], calls, error: null as unknown };
  t.mock.method(pool, 'query', async (sql: string, values: unknown[]) => {
    calls.push([sql, values]);
    if (db.error) throw db.error;
    return { rows: db.rows };
  });
  return { db, service: new ChatService(pool) };
}

type Method = keyof ReturnType<typeof createChatController>;

const listPath = '/api/conversations';
const threadPath = listPath + '/' + thread;
const historyPath = threadPath + '/messages';
const bookingPath = '/api/bookings/' + booking + '/conversation';
const investigationPath = '/api/admin/disputes/' + booking + '/messages';

const routes = [
  ['GET', listPath, undefined, conversations, 'conversations_for'],
  ['GET', threadPath, undefined, conversation, 'conversation_details'],
  ['GET', bookingPath, undefined, conversation, 'conversation_for_booking'],
  ['GET', historyPath, undefined, messages, 'messages_for'],
  ['POST', historyPath, { content }, message, 'send_message'],
  ['PATCH', threadPath + '/read', { throughMessageId: id }, receipt, 'mark_messages_read'],
  ['GET', investigationPath, undefined, investigation, 'dispute_messages'],
] as const;

async function httpFixture(t: TestContext) {
  const { db, service } = mockChat(t);
  const state = { authenticated: true, admin: false, identity: { id: actor, role: 'USER' } as ChatIdentity };
  const steps: string[] = [];
  const controller = createChatController(service, () => {
    steps.push('controller');
    return state.identity;
  });
  const app = express();
  app.use(express.json());
  app.use('/api', createChatRouter(controller, (_req, res, next) => {
    steps.push('auth');
    if (!state.authenticated) return res.sendStatus(401);
    next();
  }, (_req, res, next) => {
    steps.push('admin');
    if (!state.admin) return res.sendStatus(403);
    next();
  }));
  const server = app.listen(0, '127.0.0.1');
  t.after(async () => {
    const closed = once(server, 'close');
    server.close();
    await closed;
  });
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const origin = 'http://127.0.0.1:' + address.port;
  async function request(method: string, path: string, status: number, body?: unknown) {
    steps.length = 0;
    const response = await fetch(origin + path, {
      method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    const text = await response.text();
    assert.equal(response.status, status, method + ' ' + path);
    return text;
  }
  return { request, db, state, steps };
}

test('HTTP routes dispatch all seven operations under a single API prefix', async t => {
  const { request, db, state, steps } = await httpFixture(t);
  for (const [method, path, body, result, operation] of routes) {
    if (path === investigationPath) {
      state.admin = true;
      state.identity.role = 'ADMIN';
    }
    db.rows = [{ result }];
    const text = await request(method, path, method === 'POST' ? 201 : 200, body);
    assert.deepEqual(JSON.parse(text), result);
    assert.deepEqual(steps, state.admin ? ['auth', 'admin', 'controller'] : ['auth', 'controller']);
    assert.ok(db.calls.at(-1)?.[0].startsWith('SELECT tv.' + operation + '('));
  }
  await request('GET', '/api' + listPath, 404);
  await request('GET', '/conversations', 404);
  await request('DELETE', historyPath, 404);
  assert.equal(db.calls.length, routes.length);
});

test('HTTP authentication runs first and can block every route', async t => {
  const { request, db, state, steps } = await httpFixture(t);
  state.authenticated = false;
  for (const [method, path, body] of routes) {
    await request(method, path, 401, body);
    assert.deepEqual(steps, ['auth']);
  }
  assert.equal(db.calls.length, 0);
});

test('HTTP investigation requires both the admin guard and a verified admin identity', async t => {
  const { request, db, state, steps } = await httpFixture(t);
  await request('GET', investigationPath + '?role=ADMIN', 403);
  assert.deepEqual(steps, ['auth', 'admin']);
  state.admin = true;
  await request('GET', investigationPath, 403);
  assert.deepEqual(steps, ['auth', 'admin', 'controller']);
  assert.equal(db.calls.length, 0);
});

test('HTTP validation rejects invalid parameters, pagination and forged bodies before SQL', async t => {
  const { request, db, state } = await httpFixture(t);
  await request('GET', listPath + '?limit=51', 400);
  await request('GET', threadPath.replace(thread, 'bad'), 400);
  await request('GET', bookingPath.replace(booking, 'bad'), 400);
  await request('GET', historyPath + '?cursor=bad', 400);
  await request('POST', historyPath, 400, { content, senderId: actor });
  await request('POST', historyPath, 400, { content: 'hello\0there' });
  await request('PATCH', threadPath + '/read', 400, { throughMessageId: 'bad' });
  state.admin = true;
  state.identity.role = 'ADMIN';
  await request('GET', investigationPath + '?actorId=' + actor, 400);
  assert.equal(db.calls.length, 0);
});

const threadParams = { conversationId: thread };
const bookingParams = { bookingId: booking };
const requests: Record<Method, Partial<Request>> = {
  getConversations: { query: {} },
  getConversationDetails: { params: threadParams },
  getConversationForBooking: { params: bookingParams },
  getMessages: { params: threadParams, query: { limit: '10' } },
  sendMessage: { params: threadParams, body: { content: '  ' + content + ' ' } },
  markMessagesRead: { params: threadParams, body: { throughMessageId: id } },
  getDisputeMessages: { params: bookingParams, query: {} },
};

function controllerFixture(t: TestContext) {
  const { db, service } = mockChat(t);
  const session: { identity: ChatIdentity | null | Error } = { identity: { id: actor, role: 'USER' } };
  const controller = createChatController(service, async () => {
    if (session.identity instanceof Error) throw session.identity;
    return session.identity;
  });
  async function invoke(method: Method, status: number, overrides: Partial<Request> = {}) {
    const req = { query: {}, params: {}, ...requests[method], ...overrides } as Request;
    let actual: number | undefined;
    let payload: unknown;
    const res = {
      status(value: number) { actual = value; return this; },
      json(value: unknown) { payload = value; return this; },
    };
    await controller[method](req, res as Response);
    assert.equal(actual, status, method);
    return payload;
  }
  return { db, session, invoke };
}

test('controller passes verified identity and parsed inputs to all seven operations', async t => {
  const { db, session, invoke } = controllerFixture(t);
  const cases: [Method, unknown, unknown[]][] = [
    ['getConversations', conversations, [actor, 20, null]],
    ['getConversationDetails', conversation, [actor, thread]],
    ['getConversationForBooking', conversation, [actor, booking]],
    ['getMessages', messages, [actor, thread, 10, null]],
    ['sendMessage', message, [actor, thread, content]],
    ['markMessagesRead', receipt, [actor, thread, id]],
    ['getDisputeMessages', investigation, [actor, booking, 20, null]],
  ];
  for (const [method, result, args] of cases) {
    if (method === 'getDisputeMessages') session.identity = { id: actor, role: 'ADMIN' };
    db.rows = [{ result }];
    assert.deepEqual(await invoke(method, method === 'sendMessage' ? 201 : 200), result);
    assert.deepEqual(db.calls.at(-1)?.[1], args);
  }
  assert.equal(db.calls.length, cases.length);
});

test('controller rejects invalid input and forged identities before SQL', async t => {
  const { db, session, invoke } = controllerFixture(t);
  await invoke('getConversations', 400, { query: { limit: '51' } });
  await invoke('getConversationDetails', 400, { params: { conversationId: 'bad' } });
  await invoke('getConversationForBooking', 400, { params: {} });
  await invoke('getMessages', 400, { query: { cursor: 'bad' } });
  await invoke('sendMessage', 400, { body: { content: ' ' } });
  await invoke('sendMessage', 400, { body: { content, senderId: booking } });
  await invoke('markMessagesRead', 400, { body: { throughMessageId: 'bad' } });
  session.identity = { id: actor, role: 'ADMIN' };
  await invoke('getDisputeMessages', 400, { query: { actorId: booking } });
  assert.equal(db.calls.length, 0);
});

test('all handlers require identity and only verified admins can investigate', async t => {
  const { db, session, invoke } = controllerFixture(t);
  await invoke('getDisputeMessages', 403);
  await invoke('getDisputeMessages', 403, { body: { role: 'ADMIN' }, query: { role: 'ADMIN' } });
  session.identity = null;
  for (const method of Object.keys(requests) as Method[]) await invoke(method, 401);
  session.identity = { id: 'bad', role: 'ADMIN' };
  await invoke('getDisputeMessages', 401);
  session.identity = new Error('private detail');
  assert.deepEqual(await invoke('getMessages', 500), { error: 'Unable to verify identity' });
  assert.equal(db.calls.length, 0);
});

test('controller conceals membership and sanitizes database and response failures', async t => {
  const { db, session, invoke } = controllerFixture(t);
  session.identity = { id: actor, role: 'ADMIN' };
  const cases: [Method, string, string, number, string][] = [
    ['getMessages', 'P0001', 'private', 404, 'Chat resource not found'],
    ['getMessages', 'P0002', 'no rows', 404, 'Chat resource not found'],
    ['sendMessage', 'P0001', 'closed', 409, 'Conversation is closed'],
    ['markMessagesRead', 'P0001', 'disabled', 403, 'Access denied'],
    ['getDisputeMessages', 'P0001', 'admin', 403, 'Access denied'],
    ['getConversations', 'P0001', 'invalid cursor', 400, 'Invalid chat cursor'],
    ['getConversationForBooking', '42501', 'private detail', 500, 'Chat request failed'],
    ['getConversationDetails', 'P0001', 'unexpected', 500, 'Chat request failed'],
    ['getMessages', '57014', 'statement timeout', 500, 'Chat request failed'],
    ['sendMessage', 'ECONNRESET', 'private connection details', 500, 'Chat request failed'],
    ['getConversations', '08006', 'connection failure', 500, 'Chat request failed'],
  ];
  for (const [method, code, message, status, expected] of cases) {
    db.error = { code, message, detail: 'private detail' };
    assert.deepEqual(await invoke(method, status), { error: expected });
  }
  db.error = null;
  db.rows = [{ result: { ...messages, privateField: 'private detail' } }];
  assert.deepEqual(await invoke('getMessages', 500), { error: 'Chat request failed' });
});

test('all seven methods bind parameters and return validated objects', async t => {
  const { db, service } = mockChat(t);
  const first = { limit: 1 };
  db.rows = [{ result: conversations }];
  assert.deepEqual(await service.getConversations(actor, first), conversations);
  db.rows = [{ result: conversation }];
  assert.deepEqual(await service.getConversationDetails(actor, thread), conversation);
  assert.deepEqual(await service.getConversationForBooking(actor, booking), conversation);
  db.rows = [{ result: messages }];
  assert.deepEqual(await service.getMessages(actor, thread, first), messages);
  db.rows = [{ result: investigation }];
  assert.deepEqual(await service.getDisputeMessages(actor, booking, first), investigation);
  db.rows = [{ result: message }];
  assert.deepEqual(await service.sendMessage(actor, thread, { content }), message);
  db.rows = [{ result: receipt }];
  assert.deepEqual(await service.markMessagesRead(actor, thread, { throughMessageId: id }), receipt);
  assert.deepEqual(db.calls, [
    ['SELECT tv.conversations_for($1::uuid, $2::integer, $3::text) AS result', [actor, 1, null]],
    ['SELECT tv.conversation_details($1::uuid, $2::uuid) AS result', [actor, thread]],
    ['SELECT tv.conversation_for_booking($1::uuid, $2::uuid) AS result', [actor, booking]],
    ['SELECT tv.messages_for($1::uuid, $2::uuid, $3::integer, $4::text) AS result', [actor, thread, 1, null]],
    ['SELECT tv.dispute_messages($1::uuid, $2::uuid, $3::integer, $4::text) AS result', [actor, booking, 1, null]],
    ['SELECT tv.send_message($1::uuid, $2::uuid, $3::text) AS result', [actor, thread, content]],
    ['SELECT tv.mark_messages_read($1::uuid, $2::uuid, $3::uuid) AS result', [actor, thread, id]],
  ]);
});

test('every method rejects malformed or mismatched results', async t => {
  const { db, service } = mockChat(t);
  const page = { limit: 20 };
  const cases: [unknown, () => Promise<unknown>][] = [
    [{ ...conversations, extra: true }, () => service.getConversations(actor, page)],
    [{ ...conversation, unreadCount: -1 }, () => service.getConversationDetails(actor, thread)],
    [{ ...conversation, bookingId: actor }, () => service.getConversationForBooking(actor, booking)],
    [{ ...messages, messages: [{ ...message, conversationId: actor }] },
      () => service.getMessages(actor, thread, page)],
    [{ ...investigation, messages: [{ ...message, privateField: true }] },
      () => service.getDisputeMessages(actor, booking, page)],
    [{ ...message, senderId: booking }, () => service.sendMessage(actor, thread, { content })],
    [{ ...message, createdAt: '2026-12-18T12:00:00.123Z' }, () => service.sendMessage(actor, thread, { content })],
    [{ ...receipt, updatedCount: -1 }, () => service.markMessagesRead(actor, thread, { throughMessageId: id })],
  ];
  for (const [result, run] of cases) {
    db.rows = [{ result }];
    await assert.rejects(run, ZodError);
  }
  for (const rows of [[], [{ result: null }], [{ result: message }, { result: message }]]) {
    db.rows = rows;
    await assert.rejects(service.sendMessage(actor, thread, { content }), /one non-null result/);
  }
});

test('investigations require matching booking and thread metadata even on empty pages', async t => {
  const { db, service } = mockChat(t);
  const empty = { ...investigation, messages: [], nextCursor: null };
  const other = { ...message, id: booking, conversationId: actor };
  for (const result of [
    messages,
    { ...empty, bookingId: actor },
    { ...empty, conversationId: 'invalid' },
    { ...investigation, conversationId: actor },
    { ...investigation, messages: [other, message] },
    { ...investigation, bookingId: actor },
  ]) {
    db.rows = [{ result }];
    await assert.rejects(service.getDisputeMessages(actor, booking, { limit: 2 }), ZodError);
  }
});

test('sending verifies normalized content and rejects NUL before querying', async t => {
  const { db, service } = mockChat(t);
  const invalid = { content: 'a\0b' };
  assert.equal(sendMessageSchema.safeParse(invalid).success, false);
  await assert.rejects(async () => service.sendMessage(actor, thread, invalid), ZodError);
  assert.equal(db.calls.length, 0);
  db.rows = [{ result: message }];
  await service.sendMessage(actor, thread, { content: ' ' + content + '\n' });
  assert.equal(db.calls[0][1][2], content);
  for (const result of [{ ...message, content: 'earlier' }, { ...message, conversationId: actor }]) {
    db.rows = [{ result }];
    await assert.rejects(service.sendMessage(actor, thread, { content }), ZodError);
  }
  db.rows = [{ result: { messages: [{ ...message, ...invalid }], nextCursor: null } }];
  await assert.rejects(service.getMessages(actor, thread, { limit: 1 }), ZodError);
});

test('details and read receipts must match the requested IDs', async t => {
  const { db, service } = mockChat(t);
  db.rows = [{ result: { ...conversation, id: actor } }];
  await assert.rejects(service.getConversationDetails(actor, thread), ZodError);
  for (const result of [{ ...receipt, conversationId: actor }, { ...receipt, throughMessageId: actor }]) {
    db.rows = [{ result }];
    await assert.rejects(service.markMessagesRead(actor, thread, { throughMessageId: id }), ZodError);
  }
});

test('duplicate resource IDs fail even with distinct timestamps in descending order', async t => {
  const { db, service } = mockChat(t);
  const older = '2026-12-18T12:00:00.123455Z';
  const page = { limit: 2 };
  db.rows = [{ result: { conversations: [conversation, { ...conversation, createdAt: older }], nextCursor: null } }];
  await assert.rejects(service.getConversations(actor, page), ZodError);
  const duplicate = { messages: [message, { ...message, createdAt: older }], nextCursor: null };
  db.rows = [{ result: duplicate }];
  await assert.rejects(service.getMessages(actor, thread, page), ZodError);
  db.rows = [{ result: { ...investigation, ...duplicate } }];
  await assert.rejects(service.getDisputeMessages(actor, booking, page), ZodError);
});

test('conversation and investigation pages reject malformed and unrelated next cursors', async t => {
  const { db, service } = mockChat(t);
  for (const nextCursor of ['bad', createdAt + '~' + actor]) {
    db.rows = [{ result: { ...conversations, nextCursor } }];
    await assert.rejects(service.getConversations(actor, { limit: 1 }), ZodError);
    db.rows = [{ result: { ...investigation, nextCursor } }];
    await assert.rejects(service.getDisputeMessages(actor, booking, { limit: 1 }), ZodError);
  }
});

test('pagination preserves microseconds, breaks ties by UUID and accepts empty final pages', async t => {
  const { db, service } = mockChat(t);
  const prior = createdAt.replace('123456', '123457') + '~' + id;
  const tied = { ...message, id: booking };
  const result = { messages: [tied, message], nextCursor: cursor };
  db.rows = [{ result }];
  assert.deepEqual(await service.getMessages(actor, thread, { limit: 2, cursor: prior }), result);
  const end = { ...investigation, messages: [], nextCursor: null };
  db.rows = [{ result: end }];
  assert.deepEqual(await service.getDisputeMessages(actor, booking, { limit: 2, cursor }), end);
  db.rows = [{ result: { conversations: [], nextCursor: null } }];
  await service.getConversations(actor, { limit: 2, cursor: conversations.nextCursor });
  assert.deepEqual(db.calls.map(([, args]) => args.at(-1)), [prior, cursor, conversations.nextCursor]);
});

test('reject invalid cursor inputs before SQL and inconsistent result pages after SQL', async t => {
  const { db, service } = mockChat(t);
  await assert.rejects(async () => service.getMessages(actor, thread, { limit: 5, cursor: 'bad' }), ZodError);
  assert.equal(db.calls.length, 0);
  const older = { ...message, id: booking, createdAt: createdAt.replace('123456', '123455') };
  for (const result of [
    { messages: [], nextCursor: cursor },
    { ...messages, nextCursor: 'invalid' },
    { ...messages, nextCursor: createdAt + '~' + actor },
    { messages: [older, message], nextCursor: null },
    { messages: [message, message], nextCursor: null },
  ]) {
    db.rows = [{ result }];
    await assert.rejects(service.getMessages(actor, thread, { limit: 2 }), ZodError);
  }
  db.rows = [{ result: messages }];
  await assert.rejects(service.getMessages(actor, thread, { limit: 2, cursor }), ZodError);
  db.rows = [{ result: { messages: [message, older], nextCursor: null } }];
  await assert.rejects(service.getMessages(actor, thread, { limit: 1 }), ZodError);
});

test('conversation, booking and read receipt IDs are required UUIDs', () => {
  for (const [schema, key] of [
    [conversationParamsSchema, 'conversationId'],
    [bookingParamsSchema, 'bookingId'],
    [markMessagesReadSchema, 'throughMessageId'],
  ] as const) {
    assert.deepEqual(schema.parse({ [key]: id }), { [key]: id });
    for (const invalid of [undefined, null, 'bad', 123, [id]]) {
      assert.equal(schema.safeParse({ [key]: invalid }).success, false);
    }
  }
});

test('content is trimmed before enforcing the 1–4000 character range', () => {
  for (const content of ['x', 'x'.repeat(4000)]) {
    assert.deepEqual(sendMessageSchema.parse({ content: '  ' + content + '\n' }), { content });
  }
  for (const content of [undefined, null, 123, '', ' \t\n', 'x'.repeat(4001)]) {
    assert.equal(sendMessageSchema.safeParse({ content }).success, false);
  }
});

test('unknown fields and client-supplied identities are rejected', () => {
  for (const key of ['actorId', 'senderId', 'userId', 'sender_id', 'readAt', 'extra']) {
    const extra = { [key]: id };
    assert.equal(sendMessageSchema.safeParse({ content: 'hello', ...extra }).success, false);
    assert.equal(markMessagesReadSchema.safeParse({ throughMessageId: id, ...extra }).success, false);
    assert.equal(chatPaginationSchema.safeParse(extra).success, false);
    assert.equal(conversationParamsSchema.safeParse({ conversationId: id, ...extra }).success, false);
    assert.equal(bookingParamsSchema.safeParse({ bookingId: id, ...extra }).success, false);
  }
});

test('pagination defaults to 20 and accepts only integer limits from 1 to 50', () => {
  assert.deepEqual(chatPaginationSchema.parse({}), { limit: 20 });
  for (const limit of [1, 50, '1', '50']) {
    assert.equal(chatPaginationSchema.parse({ limit }).limit, Number(limit));
  }
  for (const limit of [0, 51, 1.5, '0', '51', '1.5', '1e1', '', true, null, ['1']]) {
    assert.equal(chatPaginationSchema.safeParse({ limit }).success, false);
  }
});

test('cursor preserves six UTC fractional digits and rejects malformed pairs', () => {
  assert.deepEqual(chatPaginationSchema.parse({ cursor }), { limit: 20, cursor });
  for (const invalid of [
    '', id, cursor + ' ', cursor.replace('~', ':'), cursor.replace('12-18', '02-30'),
    cursor.replace('123456', '123'), cursor.replace('Z', '+00:00'),
    cursor.slice(0, -1) + 'x', [cursor], null,
  ]) {
    assert.equal(chatPaginationSchema.safeParse({ cursor: invalid }).success, false);
  }
});
