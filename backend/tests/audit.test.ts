import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import pg from 'pg';
import { once } from 'node:events';
import express, { type Request, type Response } from 'express';
import { createAuditRouter } from '../audit/auditRoutes.ts';
import { createAuditController } from '../audit/auditController.ts';
import { AuditService } from '../audit/auditService.ts';
import {
  auditCursorSchema,
  auditLogDetailsSchema,
  auditLogPageSchema,
  auditLogParamsSchema,
  auditLogSchema,
  auditOutcomeSchema,
  auditQuerySchema,
  auditReadBodySchema,
} from '../audit/auditValidation.ts';

const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const other = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const upper = id.toUpperCase();
const time = '2026-12-23T10:30:00.123456Z';
const later = '2026-12-23T10:30:00.123457Z';
const cursor = time + '~' + id;
const event = {
  id, actorUserId: null, action: 'SETTLE', entityType: 'bookings',
  entityId: other, requestId: null, outcome: 'SUCCESS', createdAt: time,
};
const details = {
  ...event, actorUserId: other, action: 'RECLASSIFY', entityType: 'services',
  oldValues: { category: id }, newValues: { category: other },
};

test('path and search UUIDs normalize valid identifiers and reject malformed ones', () => {
  assert.deepEqual(auditLogParamsSchema.parse({ auditLogId: upper }), { auditLogId: id });
  for (const key of ['actorUserId', 'entityId', 'requestId']) {
    assert.deepEqual(auditQuerySchema.parse({ [key]: upper }), { [key]: id, limit: 20 });
    for (const value of ['bad', null, id + ' ', [id], id.replace('-8aaa-', '-1aaa-')]) {
      assert.equal(auditQuerySchema.safeParse({ [key]: value }).success, false);
      assert.equal(auditLogParamsSchema.safeParse({ auditLogId: value }).success, false);
    }
  }
});

test('rejects forged administrator identities, unexpected fields and nonempty bodies', () => {
  auditReadBodySchema.parse(undefined);
  auditReadBodySchema.parse({});
  for (const key of ['adminId', 'requestingAdminId', 'currentUserId', 'actorId', 'role', 'isAdmin', 'sort', 'extra']) {
    const forged = { [key]: other };
    assert.equal(auditQuerySchema.safeParse(forged).success, false);
    assert.equal(auditLogParamsSchema.safeParse({ auditLogId: id, ...forged }).success, false);
    assert.equal(auditReadBodySchema.safeParse(forged).success, false);
  }
  for (const body of [null, [], { actorUserId: id }]) {
    assert.equal(auditReadBodySchema.safeParse(body).success, false);
  }
});

test('search and exact filters trim text, preserve literal wildcard characters and reject controls', () => {
  assert.deepEqual(auditQuerySchema.parse({
    search: ' %_ ', action: ' NEW_EVENT ', entityType: ' users ', outcome: 'FAILURE',
  }), { search: '%_', action: 'NEW_EVENT', entityType: 'users', outcome: 'FAILURE', limit: 20 });
  for (const key of ['action', 'entityType', 'search']) {
    auditQuerySchema.parse({ [key]: 'a'.repeat(100) });
    for (const value of ['  ', 'a'.repeat(101), 'ab\0cd', 'ab\ncd', ['ab'], 2]) {
      assert.equal(auditQuerySchema.safeParse({ [key]: value }).success, false);
    }
  }
  assert.equal(auditQuerySchema.safeParse({ search: ' a ' }).success, false);
});

test('exact filters require response identifiers while search allows literal text', () => {
  for (const key of ['action', 'entityType']) {
    assert.deepEqual(auditQuerySchema.parse({ [key]: '  Event_2.v1-test  ' }),
      { [key]: 'Event_2.v1-test', limit: 20 });
    for (const value of ['two words', '1label', 'label%', '_label', 'label/other']) {
      assert.equal(auditQuerySchema.safeParse({ [key]: value }).success, false);
      assert.equal(auditLogSchema.safeParse({ ...event, [key]: value }).success, false);
    }
  }
  assert.equal(auditQuerySchema.parse({ search: ' two words %_ ' }).search, 'two words %_');
});

test('all text filters reject bidi, invisible formatting and line controls before trimming', () => {
  for (const key of ['action', 'entityType', 'search']) {
    for (const value of ['a\u202Eb', 'ab\u2066', '\uFEFFab', 'a\u200Bb', '\nab', 'ab\u2028', 'ab\u2029']) {
      assert.equal(auditQuerySchema.safeParse({ [key]: value }).success, false);
    }
  }
});

test('year zero is rejected across date bounds, input and output cursors and event timestamps', () => {
  const zero = time.replace('2026', '0000');
  const invalidCursor = zero + '~' + id;
  for (const field of ['from', 'to']) {
    assert.equal(auditQuerySchema.safeParse({ [field]: zero }).success, false);
  }
  assert.equal(auditCursorSchema.safeParse(invalidCursor).success, false);
  assert.equal(auditLogSchema.safeParse({ ...event, createdAt: zero }).success, false);
  assert.equal(auditLogDetailsSchema.safeParse({ ...details, createdAt: zero }).success, false);
  assert.equal(auditLogPageSchema.safeParse({
    auditLogs: [{ ...event, createdAt: zero }], nextCursor: invalidCursor,
  }).success, false);
  auditQuerySchema.parse({ from: '0001-01-01T00:00:00Z', to: '9999-12-31T23:59:59.999999Z' });
});

test('only SUCCESS and FAILURE outcomes are accepted', () => {
  for (const outcome of ['SUCCESS', 'FAILURE']) {
    auditQuerySchema.parse({ outcome });
    auditLogSchema.parse({ ...event, outcome });
  }
  for (const value of ['success', 'FAILED', 'UNKNOWN', null, true]) {
    assert.equal(auditOutcomeSchema.safeParse(value).success, false);
  }
});

test('UTC date filters preserve microseconds and enforce a strictly increasing range', () => {
  const seconds = '2026-12-23T10:30:00';
  assert.equal(auditQuerySchema.parse({ from: seconds + 'Z' }).from, seconds + '.000000Z');
  assert.equal(auditQuerySchema.parse({ to: seconds + '.1Z' }).to, seconds + '.100000Z');
  auditQuerySchema.parse({ from: time, to: later });
  for (const invalid of [
    { from: later, to: time }, { from: time, to: time },
    { from: seconds + '.1Z', to: seconds + '.100000Z' },
    { from: '2026-02-30T00:00:00Z' }, { to: '2026-12-23' },
    { to: seconds + '+02:00' }, { from: seconds + '.1234567Z' },
  ]) assert.equal(auditQuerySchema.safeParse(invalid).success, false);
});

test('limits default to 20 and accept integers from 1 through 50', () => {
  assert.deepEqual(auditQuerySchema.parse({}), { limit: 20 });
  for (const limit of ['1', 1, '50', 50]) {
    assert.equal(auditQuerySchema.parse({ limit }).limit, Number(limit));
  }
  for (const limit of [0, '51', -1, 1.5, '1e1', true, null, ['1']]) {
    assert.equal(auditQuerySchema.safeParse({ limit }).success, false);
  }
});

test('cursor requires six UTC fractional digits and a UUID', () => {
  assert.equal(auditQuerySchema.parse({ cursor: time + '~' + upper }).cursor, cursor);
  for (const value of [id, cursor.replace('~', ':'), cursor.replace('456Z', 'Z'), cursor + ' ',
    cursor.replace('12-23', '02-30'), cursor.slice(0, -1) + 'x']) {
    assert.equal(auditCursorSchema.safeParse(value).success, false);
  }
});

test('system actors and absent references are valid, malformed response metadata fails closed', () => {
  auditLogSchema.parse(event);
  auditLogSchema.parse({ ...event, actorUserId: other, entityId: null, requestId: id });
  for (const invalid of [{ actorUserId: upper }, { id: upper }, { entityId: 'bad' }, { requestId: 5 },
    { action: ' ' }, { action: 'Bearer private' }, { entityType: 'a\0b' }, { createdAt: 'bad' },
    { oldValues: null }, { newValues: null }, { passwordHash: 'private' }]) {
    assert.equal(auditLogSchema.safeParse({ ...event, ...invalid }).success, false);
  }
});

test('details allow only paired category changes for service reclassification or fully redacted values', () => {
  auditLogDetailsSchema.parse(details);
  auditLogDetailsSchema.parse({ ...event, action: 'FUTURE_ACTION', oldValues: null, newValues: null });
  for (const invalid of [{ action: 'LOGIN' }, { entityType: 'users' }, { oldValues: null },
    { newValues: null }, { newValues: {} }, { oldValues: { category: upper } }, { newValues: [id] }]) {
    assert.equal(auditLogDetailsSchema.safeParse({ ...details, ...invalid }).success, false);
  }
});

test('populated category changes require a successful event, service ID and distinct categories', () => {
  for (const change of [{ outcome: 'FAILURE' }, { entityId: null }, { newValues: details.oldValues }]) {
    const invalid = { ...details, ...change };
    assert.equal(auditLogDetailsSchema.safeParse(invalid).success, false);
    auditLogDetailsSchema.parse({ ...invalid, oldValues: null, newValues: null });
  }
});

test('sensitive fields fail at every public response boundary', () => {
  for (const key of ['password_hash', 'token', 'authorization', 'storageKey', 'signedUrl', 'content', 'description']) {
    const secret = { [key]: 'private' };
    assert.equal(auditLogDetailsSchema.safeParse({ ...details, ...secret }).success, false);
    for (const field of ['oldValues', 'newValues']) {
      const payload = { ...details, [field]: { category: id, ...secret } };
      assert.equal(auditLogDetailsSchema.safeParse(payload).success, false);
    }
    assert.equal(auditLogPageSchema.safeParse({ auditLogs: [{ ...event, ...secret }], nextCursor: null }).success, false);
  }
});

test('pages enforce unique IDs, descending tuple order and a matching final cursor', () => {
  const higher = { ...event, id: other };
  auditLogPageSchema.parse({ auditLogs: [], nextCursor: null });
  auditLogPageSchema.parse({ auditLogs: [higher, event], nextCursor: cursor });
  auditLogPageSchema.parse({ auditLogs: [{ ...event, createdAt: later }, higher], nextCursor: null });
  for (const auditLogs of [[event, higher], [{ ...event, createdAt: later }, event],
    [event, { ...higher, createdAt: later }], [details]]) {
    assert.equal(auditLogPageSchema.safeParse({ auditLogs, nextCursor: null }).success, false);
  }
  for (const invalid of [{ auditLogs: [], nextCursor: cursor }, { auditLogs: [higher], nextCursor: cursor },
    { auditLogs: [event], nextCursor: time + '~' + upper }, { auditLogs: [], nextCursor: null, extra: true }]) {
    assert.equal(auditLogPageSchema.safeParse(invalid).success, false);
  }
});

test('page size is capped at 50 distinct events', () => {
  const auditLogs = Array.from({ length: 51 }, (_, index) => ({
    ...event, id: id.slice(0, -2) + String(51 - index).padStart(2, '0'),
  }));
  auditLogPageSchema.parse({ auditLogs: auditLogs.slice(0, 50), nextCursor: null });
  assert.equal(auditLogPageSchema.safeParse({ auditLogs, nextCursor: null }).success, false);
});

const admin = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const invalidResponse = { message: 'Invalid audit database response' };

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
  return { service: new AuditService(pool), calls, replies };
}

test('service binds verified admin separately from filters and pagination', async t => {
  const { service, calls, replies } = fixture(t);
  const page = { auditLogs: [{ ...event, actorUserId: other, requestId: id }], nextCursor: cursor };
  const empty = { auditLogs: [], nextCursor: null };
  replies.push([empty], [page], [empty]);
  assert.deepEqual(await service.getAuditLogs(admin), empty);
  const sql = 'SELECT tv.audit_logs_for($1::uuid, $2::jsonb, $3::integer, $4::text) AS result';
  assert.deepEqual(calls[0], [sql, [admin, '{}', 20, null]]);
  const filters = {
    actorUserId: other, action: 'SETTLE', entityType: 'bookings', entityId: other,
    requestId: id, outcome: 'SUCCESS', search: 'SeT', from: time, to: later,
  } as const;
  const result = await service.getAuditLogs(admin.toUpperCase(), {
    ...filters, requestId: upper, search: ' SeT ', limit: '1', cursor: later + '~' + upper,
  });
  assert.deepEqual(result, page);
  const [statement, values] = calls[1];
  assert.equal(statement, sql);
  assert.deepEqual(JSON.parse(String(values[1])), filters);
  assert.deepEqual([values[0], values[2], values[3]], [admin, 1, later + '~' + id]);
  const search = "user's %_";
  await service.getAuditLogs(admin, { search });
  assert.deepEqual(calls[2], [sql, [admin, JSON.stringify({ search }), 20, null]]);
});

test('service accepts system events and case-insensitive entity matches with equal-time UUID boundaries', async t => {
  const { service, replies } = fixture(t);
  const page = { auditLogs: [event], nextCursor: null };
  replies.push([page]);
  assert.deepEqual(await service.getAuditLogs(admin, {
    cursor: time + '~' + other, search: 'OOKI', from: time, to: later,
  }), page);
});

test('service rejects rows outside any exact filter, date bound or literal search', async t => {
  const { service, replies } = fixture(t);
  for (const filters of [
    { actorUserId: other }, { action: 'settle' }, { entityType: 'users' }, { entityId: id },
    { requestId: id }, { outcome: 'FAILURE' }, { from: later }, { to: time },
    { search: '%_' }, { search: 'success' }, { action: 'SETTLE', search: 'user' },
  ] as const) {
    replies.push([{ auditLogs: [event], nextCursor: null }]);
    await assert.rejects(service.getAuditLogs(admin, filters), invalidResponse);
  }
});

test('service rejects invalid page size, incoming boundaries, order, duplicate IDs and cursors', async t => {
  const { service, replies } = fixture(t);
  const higher = { ...event, id: other };
  for (const [query, auditLogs, nextCursor] of [
    [{ limit: 1 }, [higher, event], cursor],
    [{ limit: 2 }, [event], cursor],
    [{ cursor }, [event], null],
    [{ cursor }, [higher], null],
    [{ cursor }, [{ ...event, createdAt: later }], null],
    [{}, [event, higher], null],
    [{}, [{ ...event, createdAt: later }, event], null],
    [{ limit: 1 }, [higher], cursor],
  ] as const) {
    replies.push([{ auditLogs, nextCursor }]);
    await assert.rejects(service.getAuditLogs(admin, query), invalidResponse);
  }
});

test('details bind both UUIDs and accept sanitized or fully redacted responses', async t => {
  const { service, calls, replies } = fixture(t);
  const redacted = { ...event, oldValues: null, newValues: null };
  replies.push([details], [redacted]);
  assert.deepEqual(await service.getAuditLogDetails(admin.toUpperCase(), upper), details);
  assert.deepEqual(calls[0], ['SELECT tv.audit_log_details($1::uuid, $2::uuid) AS result', [admin, id]]);
  assert.deepEqual(await service.getAuditLogDetails(admin, id), redacted);
});

test('service rejects private fields, mismatched details and invalid result cardinality', async t => {
  const { service, replies } = fixture(t);
  for (const rows of [
    [], [null], [details, details], [{ ...details, id: other }], [{ ...details, action: 'LOGIN' }],
    [{ ...details, newValues: { category: id, token: 'private' } }], [{ ...details, storageKey: 'private' }],
  ]) {
    replies.push(rows);
    await assert.rejects(service.getAuditLogDetails(admin, id), invalidResponse);
  }
  replies.push([{ auditLogs: [details], nextCursor: null }]);
  await assert.rejects(service.getAuditLogs(admin), invalidResponse);
});

test('invalid admin, resource and query inputs fail before SQL', async t => {
  const { service, calls } = fixture(t);
  await assert.rejects(service.getAuditLogDetails('bad', id));
  await assert.rejects(service.getAuditLogDetails(admin, 'bad'));
  await assert.rejects(service.getAuditLogs('bad'));
  await assert.rejects(service.getAuditLogs(admin, { cursor: 'bad' }));
  await assert.rejects(service.getAuditLogs(admin, { from: later, to: time }));
  const forged = { limit: 10, adminId: other };
  await assert.rejects(service.getAuditLogs(admin, forged));
  assert.equal(calls.length, 0);
});

test('database denials propagate for HTTP mapping without retries', async t => {
  const pool = new pg.Pool();
  t.after(() => pool.end());
  const denied = Object.assign(new Error('admin'), { code: 'P0001' });
  const query = t.mock.method(pool, 'query', async () => { throw denied; });
  const service = new AuditService(pool);
  await assert.rejects(service.getAuditLogs(admin), { code: 'P0001', message: 'admin' });
  await assert.rejects(service.getAuditLogDetails(admin, id), { code: 'P0001', message: 'admin' });
  assert.equal(query.mock.callCount(), 2);
});

type Controller = ReturnType<typeof createAuditController>;
const handlers: (keyof Controller)[] = ['getAuditLogs', 'getAuditLogDetails'];
const verified = { id: admin.toUpperCase(), role: 'ADMIN' };

async function invoke(handler: Controller[keyof Controller], input: Partial<Request> = {}) {
  const req = { params: {}, query: {}, headers: {}, ...input } as Request;
  const output = { status: 0, body: undefined as unknown, headers: {} as Record<string, string> };
  const res = {
    set(name: string, value: string) { output.headers[name] = value; return this; },
    status(status: number) { output.status = status; return this; },
    json(body: unknown) { output.body = body; return this; },
  } as Response;
  try {
    await handler(req, res);
    return output;
  } finally {
    assert.equal(output.headers['Cache-Control'], 'private, no-store');
  }
}

const detailInput = { params: { auditLogId: upper } };

test('both handlers use the verified admin independently of the actor filter', async t => {
  const { service, replies, calls } = fixture(t);
  const controller = createAuditController(service, async () => verified);
  const page = { auditLogs: [{ ...event, actorUserId: id }], nextCursor: cursor };
  replies.push([page], [details]);
  const list = await invoke(controller.getAuditLogs, {
    query: { actorUserId: upper, limit: '1', search: ' settle ' },
  });
  assert.equal(list.status, 200);
  assert.deepEqual(list.body, page);
  assert.deepEqual(calls[0][1], [admin, JSON.stringify({ actorUserId: id, search: 'settle' }), 1, null]);
  const detail = await invoke(controller.getAuditLogDetails, detailInput);
  assert.equal(detail.status, 200);
  assert.deepEqual(detail.body, details);
  assert.deepEqual(calls[1][1], [admin, id]);
});

test('both handlers authorize before validation and deny missing, malformed and non-admin identities', async t => {
  const { service, calls } = fixture(t);
  for (const identity of [undefined, null, { id: 'bad', role: 'ADMIN' }, { id, role: 'USER' }]) {
    const controller = createAuditController(service, () => identity);
    for (const name of handlers) {
      const response = await invoke(controller[name], { query: { role: 'ADMIN' } });
      assert.equal(response.status, identity?.role === 'USER' ? 403 : 401);
    }
  }
  assert.equal(calls.length, 0);
});

test('resolver failures are sanitized independently of SQL error codes', async t => {
  const { service, calls } = fixture(t);
  const controller = createAuditController(service, async () => {
    throw Object.assign(new Error('private session'), { code: 'P0002' });
  });
  for (const name of handlers) {
    const result = await invoke(controller[name]);
    assert.equal(result.status, 500);
    assert.deepEqual(result.body, { code: 'INTERNAL_SERVER_ERROR', error: 'An unexpected error occurred' });
  }
  assert.equal(calls.length, 0);
});

test('rejects invalid filters, forged identities and unexpected bodies before database access', async t => {
  const { service, calls } = fixture(t);
  const controller = createAuditController(service, () => verified);
  for (const query of [{ adminId: other }, { cursor: 'bad' }, { limit: '51' }, { from: later, to: time }]) {
    assert.equal((await invoke(controller.getAuditLogs, { query })).status, 400);
  }
  const detail = controller.getAuditLogDetails;
  assert.equal((await invoke(detail, { params: { auditLogId: 'bad' } })).status, 400);
  assert.equal((await invoke(detail, { ...detailInput, query: { actorUserId: id } })).status, 400);
  for (const name of handlers) {
    const params: Request['params'] = name === 'getAuditLogs' ? {} : detailInput.params;
    assert.equal((await invoke(controller[name], { params, body: { adminId: other } })).status, 400);
    const unsupported = { params, headers: { 'content-length': '4' }, is: () => false as const };
    assert.equal((await invoke(controller[name], unsupported)).status, 415);
  }
  assert.equal(calls.length, 0);
});

test('unexpected response fields and wrong IDs cannot leak through injected services', async t => {
  const { service } = fixture(t);
  const controller = createAuditController(service, () => verified);
  t.mock.method(service, 'getAuditLogs', async () => ({
    auditLogs: [{ ...event, oldValues: { token: 'private' } }], nextCursor: null,
  }));
  t.mock.method(service, 'getAuditLogDetails', async () => ({
    ...details, newValues: { category: other, token: 'private' },
  }));
  for (const response of [await invoke(controller.getAuditLogs), await invoke(controller.getAuditLogDetails, detailInput)]) {
    assert.equal(response.status, 500);
    assert.doesNotMatch(JSON.stringify(response.body), /private|token|category/);
  }
  const mismatch = createAuditController({
    getAuditLogs: service.getAuditLogs,
    async getAuditLogDetails() { return { ...details, id: other, outcome: 'SUCCESS' }; },
  }, () => verified);
  assert.equal((await invoke(mismatch.getAuditLogDetails, detailInput)).status, 500);
});

test('allowlisted SQL business failures and absent records have safe responses', async t => {
  const { service } = fixture(t);
  let failure: Error;
  t.mock.method(service, 'getAuditLogDetails', async () => { throw failure; });
  const controller = createAuditController(service, () => verified);
  for (const [code, message, status, expected] of [
    ['P0001', 'disabled', 403, 'ACCOUNT_DISABLED'],
    ['P0001', 'admin', 403, 'FORBIDDEN'],
    ['P0001', 'invalid cursor', 400, 'INVALID_CURSOR'],
    ['P0001', 'invalid filters', 400, 'INVALID_FILTERS'],
    ['P0002', 'private row', 404, 'NOT_FOUND'],
    ['P0001', 'private rule', 500, 'INTERNAL_SERVER_ERROR'],
    ['XX000', 'private query', 500, 'INTERNAL_SERVER_ERROR'],
  ] as const) {
    failure = Object.assign(new Error(message), { code, detail: 'private SQL' });
    const response = await invoke(controller.getAuditLogDetails, detailInput);
    assert.equal(response.status, status);
    assert.equal((response.body as { code: string }).code, expected);
    assert.doesNotMatch(JSON.stringify(response.body), /private|SQL|P000/);
  }
});

test('standalone transient database failures use safe 503 codes and strict SQLSTATE matching', async t => {
  const { service } = fixture(t);
  let failure: Error;
  t.mock.method(service, 'getAuditLogs', async () => { throw failure; });
  const controller = createAuditController(service, () => verified);
  for (const [expected, codes] of [
    ['DATABASE_TIMEOUT', ['57014']],
    ['DATABASE_BUSY', ['40001', '40P01', '55P03']],
    ['DATABASE_UNAVAILABLE', ['08006', '08P01', '53300', '57P01', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT']],
  ] as const) {
    for (const code of codes) {
      failure = Object.assign(new Error('private query'), { code });
      const result = await invoke(controller.getAuditLogs);
      assert.equal(result.status, 503);
      assert.deepEqual(result.body, { code: expected, error: 'Service temporarily unavailable' });
    }
  }
  for (const message of ['timeout exceeded when trying to connect', 'Connection terminated unexpectedly']) {
    failure = new Error(message);
    const result = await invoke(controller.getAuditLogs);
    assert.equal(result.status, 503);
    assert.deepEqual(result.body, { code: 'DATABASE_UNAVAILABLE', error: 'Service temporarily unavailable' });
  }
  for (const code of ['08abc', '08???', '0800', '080000']) {
    failure = Object.assign(new Error('private'), { code });
    assert.equal((await invoke(controller.getAuditLogs)).status, 500);
  }
});

test('shared validation and PostgreSQL mapping forward safe errors to Express', async t => {
  class SharedError extends Error {
    statusCode: number;
    code: string;
    constructor(status: number, code: string, message: string) {
      super(message);
      this.statusCode = status;
      this.code = code;
    }
  }
  const { service } = fixture(t);
  const timeout = Object.assign(new Error('private timeout'), { code: '57014' });
  let failure: Error = timeout;
  t.mock.method(service, 'getAuditLogs', async () => { throw failure; });
  const mapPgError = t.mock.fn((error: unknown) =>
    error === timeout ? new SharedError(503, 'DATABASE_TIMEOUT', 'Service temporarily unavailable') : undefined);
  const controller = createAuditController(service, () => verified, {
    HttpError: SharedError,
    parseInput(schema, input) {
      try { return schema.parse(input); } catch { throw new SharedError(400, 'VALIDATION_ERROR', 'Invalid data'); }
    },
    mapPgError,
  });
  await assert.rejects(invoke(controller.getAuditLogs, { query: { limit: '0' } }), { code: 'VALIDATION_ERROR' });
  await assert.rejects(invoke(controller.getAuditLogs), { statusCode: 503, code: 'DATABASE_TIMEOUT' });
  failure = Object.assign(new Error('admin'), { code: 'P0001' });
  await assert.rejects(invoke(controller.getAuditLogs), { statusCode: 403, code: 'FORBIDDEN' });
  assert.equal(mapPgError.mock.callCount(), 1);
  // An injected mapper is authoritative even when the fallback recognizes this code.
  failure = Object.assign(new Error('private'), { code: 'ECONNRESET' });
  await assert.rejects(invoke(controller.getAuditLogs), { statusCode: 500, message: 'An unexpected error occurred' });
  assert.equal(mapPgError.mock.callCount(), 2);
  failure = new Error('private');
  await assert.rejects(invoke(controller.getAuditLogs), { statusCode: 500, message: 'An unexpected error occurred' });
});

async function httpFixture(t: TestContext) {
  const mock = fixture(t);
  const state = { authenticated: true, allowed: true, identity: verified };
  const steps: string[] = [];
  const controller = createAuditController(mock.service, () => {
    steps.push('identity');
    return state.identity;
  });
  const router = createAuditRouter(controller, (_req, res, next) => {
    steps.push('auth');
    if (!state.authenticated) return res.sendStatus(401);
    next();
  }, (_req, res, next) => {
    steps.push('admin');
    if (!state.allowed) return res.sendStatus(403);
    next();
  });

  const app = express();
  app.use('/api', router);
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
  const url = 'http://127.0.0.1:' + address.port + '/api/admin/audit-logs';
  return { ...mock, state, steps, url, detailUrl: url + '/' + id };
}

test('HTTP authentication runs first on both audit endpoints', async t => {
  const { state, steps, url, detailUrl, calls } = await httpFixture(t);
  state.authenticated = false;
  for (const path of [url, detailUrl]) {
    assert.equal((await fetch(path)).status, 401);
    assert.deepEqual(steps.splice(0), ['auth']);
  }
  assert.equal(calls.length, 0);
});

test('HTTP requires both the admin guard and a verified ADMIN identity', async t => {
  const { state, steps, url, detailUrl, calls } = await httpFixture(t);
  state.allowed = false;
  for (const path of [url, detailUrl]) {
    assert.equal((await fetch(path)).status, 403);
    assert.deepEqual(steps.splice(0), ['auth', 'admin']);
  }
  state.allowed = true;
  state.identity = { id: other, role: 'USER' };
  for (const path of [url, detailUrl]) {
    assert.equal((await fetch(path + '?role=ADMIN')).status, 403);
    assert.deepEqual(steps.splice(0), ['auth', 'admin', 'identity']);
  }
  assert.equal(calls.length, 0);
});

test('HTTP list binds filters separately from the admin and preserves cursor precision', async t => {
  const { url, calls, replies } = await httpFixture(t);
  const filters = {
    actorUserId: other, action: 'SETTLE', entityType: 'bookings', entityId: other,
    requestId: id, outcome: 'SUCCESS', search: 'Book', from: time, to: later,
  };
  const boundary = later + '~' + id;
  const query = new URLSearchParams({ ...filters, limit: '1', cursor: boundary });
  const page = { auditLogs: [{ ...event, actorUserId: other, requestId: id }], nextCursor: cursor };
  replies.push([page]);
  const response = await fetch(url + '?' + query);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual(await response.json(), page);
  const [sql, values] = calls[0];
  assert.match(sql, /tv\.audit_logs_for\(/);
  assert.deepEqual(JSON.parse(String(values[1])), filters);
  assert.deepEqual([values[0], values[2], values[3]], [admin, 1, boundary]);
});

test('HTTP detail returns only the approved category change for the requested ID', async t => {
  const { url, calls, replies } = await httpFixture(t);
  replies.push([details]);
  const response = await fetch(url + '/' + upper);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual(await response.json(), details);
  assert.match(calls[0][0], /tv\.audit_log_details\(/);
  assert.deepEqual(calls[0][1], [admin, id]);
});

test('HTTP rejects invalid parameters, forged admin identity and unsupported filters before SQL', async t => {
  const { url, detailUrl, calls } = await httpFixture(t);
  for (const path of [
    url + '/bad', url + '?adminId=' + other, url + '?cursor=bad', url + '?limit=51',
    url + '?search=x', url + '?outcome=OTHER', url + '?action=A&action=B',
    url + '?from=' + later + '&to=' + time, detailUrl + '?actorUserId=' + other,
  ]) {
    const response = await fetch(path);
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { code: 'VALIDATION_ERROR', error: 'Invalid request data' });
  }
  assert.equal(calls.length, 0);
});

test('HTTP fails closed on private audit fields and mismatched search results', async t => {
  const { url, detailUrl, replies } = await httpFixture(t);
  replies.push(
    [{ auditLogs: [{ ...event, oldValues: { token: 'private' } }], nextCursor: null }],
    [{ ...details, newValues: { category: other, storageKey: 'private' } }],
    [{ auditLogs: [event], nextCursor: null }],
  );
  for (const path of [url, detailUrl, url + '?action=LOGIN']) {
    const response = await fetch(path);
    assert.equal(response.status, 500);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.deepEqual(await response.json(), { code: 'INTERNAL_SERVER_ERROR', error: 'An unexpected error occurred' });
  }
});

test('HTTP write methods have no route on either audit endpoint, even for admins', async t => {
  const { url, detailUrl, steps, calls } = await httpFixture(t);
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    for (const path of [url, detailUrl]) {
      assert.equal((await fetch(path, { method })).status, 404);
    }
  }
  assert.deepEqual(steps, []);
  assert.equal(calls.length, 0);
});
