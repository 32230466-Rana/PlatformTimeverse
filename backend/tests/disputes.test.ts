import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import pg from 'pg';
import { ZodError } from 'zod';
import { once } from 'node:events';
import express, { type Request, type RequestHandler, type Response } from 'express';
import { createChatRouter } from '../chat/chatRoutes.ts';
import { createReviewRouter } from '../reviews/reviewRoutes.ts';
import { createDisputeRouter } from '../disputes/disputeRoutes.ts';
import { createDisputeController, type DisputeIdentity } from '../disputes/disputeController.ts';
import { DisputeService } from '../disputes/disputeService.ts';
import {
  bookingParamsSchema,
  disputeQueueQuerySchema,
  reportParamsSchema,
  reportsQuerySchema,
  resolveDisputeSchema,
  submitReportSchema,
} from '../disputes/disputeValidation.ts';

const id = '11111111-1111-4111-8111-111111111111';
const cursor = '2026-12-18T12:00:00.123456Z~' + id;
const report = { reason: 'NO_SHOW', description: 'No attendance' };
const resolution = { providerCreditMinutes: '60', serviceOccurred: false, resolutionNotes: 'Decision' };
const lists = [reportsQuerySchema, disputeQueueQuerySchema];

const actor = '22222222-2222-4222-8222-222222222222';
const booking = '33333333-3333-4333-8333-333333333333';
const admin = '44444444-4444-4444-8444-444444444444';
const other = '55555555-5555-4555-8555-555555555555';
const createdAt = '2026-12-18T12:00:00.123456Z';
const earlier = '2026-12-18T12:00:00.123455Z';
const amount = '9007199254740993';
const input = submitReportSchema.parse({ ...report, description: "Didn't arrive" });
const filed = {
  ...input, id, reporterId: actor, bookingId: booking, status: 'OPEN',
  createdAt, updatedAt: createdAt, resolvedAt: null,
};
const history = { reports: [filed], nextCursor: cursor };
const dispute = { bookingId: booking, createdAt, status: 'DISPUTED', costMinutes: '9223372036854775807' };
const queue = { disputes: [dispute], nextCursor: createdAt + '~' + booking };
const details = { ...dispute, providerId: other, consumerId: actor, reports: [filed] };
const decision = { ...resolution, providerCreditMinutes: amount };
const summary = {
  id: other, bookingId: booking, createdAt, providerCreditMinutes: amount,
  consumerRefundMinutes: '9214364837600034814', serviceOccurred: false,
};
const resolved = { ...summary, resolvedBy: admin, resolutionNotes: decision.resolutionNotes };

function fixture(t: TestContext) {
  const pool = new pg.Pool();
  t.after(() => pool.end());
  const calls: [string, unknown[]][] = [];
  const db = { rows: [] as { result: unknown }[], error: null as unknown };
  t.mock.method(pool, 'query', async (sql: string, values: unknown[]) => {
    calls.push([sql, values]);
    if (db.error) throw db.error;
    return { rows: db.rows };
  });
  return { db, calls, service: new DisputeService(pool) };
}

type Method = keyof ReturnType<typeof createDisputeController>;
const bookingParams = { bookingId: booking };
const requests: Record<Method, Partial<Request>> = {
  submitReport: { params: bookingParams, body: { ...input, description: ' ' + input.description } },
  getMyReports: { query: { limit: '1', status: 'OPEN' } },
  getReportDetails: { params: { reportId: id } },
  getDisputeQueue: { query: { limit: '1', status: 'DISPUTED' } },
  getDisputeDetails: { params: bookingParams },
  resolveDispute: { params: bookingParams, body: { ...decision, resolutionNotes: ' Decision ' } },
  getResolution: { params: bookingParams },
};
const administrator: DisputeIdentity = { id: admin, role: 'ADMIN' };

const bookingPath = '/api/bookings/' + booking;
const adminPath = '/api/admin/disputes/' + booking;
const endpoints = [
  ['POST', bookingPath + '/reports', input, filed, 'submit_report'],
  ['GET', '/api/reports/me?limit=1', undefined, history, 'reports_for'],
  ['GET', '/api/reports/' + id, undefined, filed, 'report_details'],
  ['GET', bookingPath + '/resolution', undefined, summary, 'resolution_for'],
  ['GET', '/api/admin/disputes?limit=1', undefined, queue, 'dispute_queue'],
  ['GET', adminPath, undefined, details, 'dispute_details'],
  ['POST', adminPath + '/resolution', decision, resolved, 'resolve_dispute'],
] as const;

async function httpFixture(t: TestContext) {
  const { db, calls, service } = fixture(t);
  const state = { authenticated: true, adminAllowed: false, identity: { id: actor, role: 'USER' } as DisputeIdentity };
  const steps: string[] = [];
  const requireAuth: RequestHandler = (_req, res, next) => {
    steps.push('auth');
    if (!state.authenticated) return res.sendStatus(401);
    next();
  };
  const requireAdmin: RequestHandler = (_req, res, next) => {
    steps.push('admin');
    if (!state.adminAllowed) return res.sendStatus(403);
    next();
  };
  const controller = createDisputeController(service, () => {
    steps.push('controller');
    return state.identity;
  });
  const app = express();
  app.use(express.json());
  app.use('/api', createDisputeRouter(controller, requireAuth, requireAdmin));

  // Exercise the real sibling routers without invoking their services.
  const marker = (name: string) => async (_req: Request, res: Response) => res.json({ name });
  app.use('/api', createChatRouter({
    getConversations: marker('getConversations'),
    getConversationDetails: marker('getConversationDetails'),
    getConversationForBooking: marker('getConversationForBooking'),
    getMessages: marker('getMessages'),
    sendMessage: marker('sendMessage'),
    markMessagesRead: marker('markMessagesRead'),
    getDisputeMessages: marker('getDisputeMessages'),
  }, requireAuth, requireAdmin));
  app.use('/api', createReviewRouter({
    submitReview: marker('submitReview'),
    getReceivedReviews: marker('getReceivedReviews'),
    getSubmittedReviews: marker('getSubmittedReviews'),
    getReviewSummary: marker('getReviewSummary'),
  }, requireAuth));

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
      method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const text = await response.text();
    assert.equal(response.status, status, method + ' ' + path);
    return text;
  }
  return { db, calls, request, steps, state };
}

test('HTTP maps all seven dispute routes including literal /reports/me before report IDs', async t => {
  const { db, calls, request, steps, state } = await httpFixture(t);
  for (const [method, path, body, result, operation] of endpoints) {
    const restricted = path.startsWith('/api/admin/');
    if (restricted) {
      state.identity = administrator;
      state.adminAllowed = true;
    }
    db.rows = [{ result }];
    const response = await request(method, path, method === 'POST' ? 201 : 200, body);
    assert.deepEqual(JSON.parse(response), result);
    assert.deepEqual(steps, restricted ? ['auth', 'admin', 'controller'] : ['auth', 'controller']);
    assert.ok(calls.at(-1)?.[0].startsWith('SELECT tv.' + operation + '('));
  }
  assert.equal(calls.length, endpoints.length);
});

test('HTTP authentication blocks every dispute route before admin checks or SQL', async t => {
  const { calls, request, steps, state } = await httpFixture(t);
  state.authenticated = false;
  for (const [method, path, body] of endpoints) {
    await request(method, path, 401, body);
    assert.deepEqual(steps, ['auth']);
  }
  assert.equal(calls.length, 0);
});

test('HTTP admin endpoints require the guard and verified administrator identity', async t => {
  const { calls, request, steps, state } = await httpFixture(t);
  for (const [method, path, body] of endpoints) {
    if (!path.startsWith('/api/admin/')) continue;
    state.adminAllowed = false;
    await request(method, path, 403, body);
    assert.deepEqual(steps, ['auth', 'admin']);
    state.adminAllowed = true;
    await request(method, path, 403, body);
    assert.deepEqual(steps, ['auth', 'admin', 'controller']);
  }
  assert.equal(calls.length, 0);
});

test('HTTP rejects invalid inputs, forged identities and refund overrides before SQL', async t => {
  const { calls, request, state } = await httpFixture(t);
  await request('POST', bookingPath + '/reports', 400, { ...input, reporterId: admin });
  await request('GET', '/api/reports/me?cursor=bad', 400);
  await request('GET', '/api/reports/bad', 400);
  await request('GET', '/api/bookings/bad/resolution', 400);
  state.adminAllowed = true;
  state.identity = administrator;
  await request('GET', '/api/admin/disputes?status=OPEN', 400);
  await request('GET', '/api/admin/disputes/bad', 400);
  await request('POST', adminPath + '/resolution', 400, { ...decision, consumerRefundMinutes: '10' });
  assert.equal(calls.length, 0);
});

test('HTTP preserves sibling Chat and Reviews routes under one API prefix', async t => {
  const { calls, request, state } = await httpFixture(t);
  state.adminAllowed = true;
  state.identity = administrator;
  for (const [method, path, name] of [
    ['GET', adminPath + '/messages', 'getDisputeMessages'],
    ['GET', bookingPath + '/conversation', 'getConversationForBooking'],
    ['POST', bookingPath + '/reviews', 'submitReview'],
    ['GET', '/api/reviews/me', 'getSubmittedReviews'],
  ]) {
    assert.deepEqual(JSON.parse(await request(method, path, 200)), { name });
  }
  await request('GET', '/reports/me', 404);
  await request('GET', '/api/api/reports/me', 404);
  await request('DELETE', adminPath, 404);
  assert.equal(calls.length, 0);
});

function controllerFixture(t: TestContext) {
  const { db, calls, service } = fixture(t);
  const session: { identity: DisputeIdentity | null | Error } = { identity: { id: actor, role: 'USER' } };
  const controller = createDisputeController(service, async () => {
    if (session.identity instanceof Error) throw session.identity;
    return session.identity;
  });
  async function invoke(method: Method, expected: number, overrides: Partial<Request> = {}) {
    const req = { params: {}, query: {}, ...requests[method], ...overrides } as Request;
    let status: number | undefined;
    let payload: unknown;
    const res = {
      status(code: number) { status = code; return this; },
      json(value: unknown) { payload = value; return this; },
    };
    await controller[method](req, res as Response);
    assert.equal(status, expected, method);
    return payload;
  }
  return { db, calls, session, invoke };
}

test('all seven handlers use verified actors, parsed inputs and exact monetary strings', async t => {
  const { db, session, calls, invoke } = controllerFixture(t);
  const cases: [Method, number, unknown, unknown[]][] = [
    ['submitReport', 201, filed, [actor, booking, input.reason, input.description]],
    ['getMyReports', 200, history, [actor, 'OPEN', 1, null]],
    ['getReportDetails', 200, filed, [actor, id]],
    ['getResolution', 200, summary, [actor, booking]],
    ['getDisputeQueue', 200, queue, [admin, 'DISPUTED', 1, null]],
    ['getDisputeDetails', 200, details, [admin, booking]],
    ['resolveDispute', 201, resolved, [admin, booking, amount, false, 'Decision']],
  ];
  for (const [method, status, result, args] of cases) {
    if (args[0] === admin) session.identity = administrator;
    db.rows = [{ result }];
    assert.deepEqual(await invoke(method, status), result);
    assert.deepEqual(calls.at(-1)?.[1], args);
  }
  assert.equal(calls.length, cases.length);
});

test('controller rejects invalid inputs and identity, status and refund overrides before SQL', async t => {
  const { session, calls, invoke } = controllerFixture(t);
  await invoke('submitReport', 400, { body: { ...input, reporterId: other } });
  await invoke('submitReport', 400, { body: { ...input, description: ' ' } });
  await invoke('getMyReports', 400, { query: { actorId: admin } });
  await invoke('getMyReports', 400, { query: { cursor: 'bad' } });
  await invoke('getReportDetails', 400, { params: { reportId: 'bad' } });
  await invoke('getResolution', 400, { query: { userId: other } });
  session.identity = administrator;
  await invoke('getDisputeQueue', 400, { query: { status: 'OPEN' } });
  await invoke('getDisputeDetails', 400, { params: {} });
  for (const invalid of [{ resolvedBy: other }, { consumerRefundMinutes: '10' }, { status: 'RESOLVED' },
    { providerCreditMinutes: 1 }, { providerCreditMinutes: '9223372036854775808' }, { serviceOccurred: 'false' }]) {
    await invoke('resolveDispute', 400, { body: { ...decision, ...invalid } });
  }
  assert.equal(calls.length, 0);
});

test('all methods require a verified actor and admin operations reject ordinary users', async t => {
  const { session, calls, invoke } = controllerFixture(t);
  await invoke('getDisputeQueue', 403);
  await invoke('getDisputeDetails', 403);
  await invoke('resolveDispute', 403);
  await invoke('resolveDispute', 403, { body: { ...decision, role: 'ADMIN', resolvedBy: admin } });
  session.identity = null;
  for (const method of Object.keys(requests) as Method[]) await invoke(method, 401);
  session.identity = { id: 'invalid', role: 'ADMIN' };
  await invoke('resolveDispute', 401);
  session.identity = new Error('private detail');
  assert.deepEqual(await invoke('getResolution', 500), { error: 'Unable to verify identity' });
  assert.equal(calls.length, 0);
});

test('foreign report details are concealed from users and available to authorized admins', async t => {
  const { session, db, invoke } = controllerFixture(t);
  const foreign = { ...filed, reporterId: other };
  db.rows = [{ result: foreign }];
  const hidden = await invoke('getReportDetails', 404);
  db.error = { code: 'P0002' };
  assert.deepEqual(await invoke('getReportDetails', 404), hidden);
  db.error = null;
  session.identity = administrator;
  assert.deepEqual(await invoke('getReportDetails', 200), foreign);
});

test('duplicate reports and resolutions map only known unique constraints to conflicts', async t => {
  const { session, db, invoke } = controllerFixture(t);
  db.error = { code: '23505', constraint: 'reports_booking_id_reporter_id_key' };
  assert.deepEqual(await invoke('submitReport', 409), { error: 'Report already submitted' });
  session.identity = administrator;
  db.error = { code: '23505', constraint: 'dispute_resolutions_booking_id_key' };
  assert.deepEqual(await invoke('resolveDispute', 409), { error: 'Dispute already resolved' });
  db.error = { code: '23505', constraint: 'unexpected' };
  assert.deepEqual(await invoke('resolveDispute', 500), { error: 'Dispute request failed' });
});

test('controller handles booking conflicts and suppresses unexpected failure details without retries', async t => {
  const { session, db, calls, invoke } = controllerFixture(t);
  for (const [message, status] of [['window', 409], ['no hold', 409], ['disabled', 403], ['unauthorized', 403]] as const) {
    db.error = { code: 'P0001', message };
    await invoke('submitReport', status);
  }
  db.error = { code: 'P0001', message: 'invalid cursor' };
  await invoke('getMyReports', 400);
  session.identity = administrator;
  for (const message of ['resolution', 'settled']) {
    db.error = { code: 'P0001', message };
    await invoke('resolveDispute', 409);
  }
  for (const code of ['57014', 'ECONNRESET', '42501', 'P0001']) {
    const before = calls.length;
    db.error = { code, message: 'private database detail', detail: 'private parameters' };
    assert.deepEqual(await invoke('resolveDispute', 500), { error: 'Dispute request failed' });
    assert.equal(calls.length, before + 1);
  }
  db.error = null;
  db.rows = [{ result: resolved }];
  assert.deepEqual(await invoke('getResolution', 500), { error: 'Dispute request failed' });
});

test('all seven restricted interfaces bind exact arguments and validate returned resources', async t => {
  const { db, calls, service } = fixture(t);
  db.rows = [{ result: filed }];
  assert.deepEqual(await service.submitReport(actor, booking, input), filed);
  assert.deepEqual(await service.getReportDetails(actor, id), filed);
  db.rows = [{ result: history }];
  assert.deepEqual(await service.getMyReports(actor, { limit: 1, status: 'OPEN' }), history);
  db.rows = [{ result: queue }];
  assert.deepEqual(await service.getDisputeQueue(admin, { limit: 1, status: 'DISPUTED' }), queue);
  db.rows = [{ result: details }];
  assert.deepEqual(await service.getDisputeDetails(admin, booking), details);
  db.rows = [{ result: resolved }];
  assert.deepEqual(await service.resolveDispute(admin, booking, {
    ...decision, providerCreditMinutes: '00' + amount, resolutionNotes: ' Decision ',
  }), resolved);
  db.rows = [{ result: summary }];
  assert.deepEqual(await service.getResolution(actor, booking), summary);
  assert.deepEqual(calls, [
    ['SELECT tv.submit_report($1::uuid, $2::uuid, $3::tv.report_reason, $4::text) AS result',
      [actor, booking, input.reason, input.description]],
    ['SELECT tv.report_details($1::uuid, $2::uuid) AS result', [actor, id]],
    ['SELECT tv.reports_for($1::uuid, $2::tv.report_status, $3::integer, $4::text) AS result',
      [actor, 'OPEN', 1, null]],
    ['SELECT tv.dispute_queue($1::uuid, $2::tv.booking_status, $3::integer, $4::text) AS result',
      [admin, 'DISPUTED', 1, null]],
    ['SELECT tv.dispute_details($1::uuid, $2::uuid) AS result', [admin, booking]],
    ['SELECT tv.resolve_dispute($1::uuid, $2::uuid, $3::bigint, $4::boolean, $5::text) AS result',
      [admin, booking, amount, false, 'Decision']],
    ['SELECT tv.resolution_for($1::uuid, $2::uuid) AS result', [actor, booking]],
  ]);
});

test('reject mismatched report, reporter, booking and nested investigation data', async t => {
  const { db, service } = fixture(t);
  for (const change of [{ bookingId: other }, { reporterId: admin }, { reason: 'OTHER' },
    { description: 'different' }, { status: 'REJECTED' }]) {
    db.rows = [{ result: { ...filed, ...change } }];
    await assert.rejects(service.submitReport(actor, booking, input), ZodError);
  }
  for (const change of [{ id: other }, { privateField: true }, { createdAt: 'bad' }, { status: 'RESOLVED' }]) {
    db.rows = [{ result: { ...filed, ...change } }];
    await assert.rejects(service.getReportDetails(actor, id), ZodError);
  }
  for (const change of [{ bookingId: other, reports: [] }, { reports: [filed, filed] },
    { reports: [{ ...filed, bookingId: other }] }, { reports: [{ ...filed, reporterId: admin }] },
    { costMinutes: 60 }, { providerId: actor }]) {
    db.rows = [{ result: { ...details, ...change } }];
    await assert.rejects(service.getDisputeDetails(admin, booking), ZodError);
  }
});

test('automatic review can have zero reports but a disputed booking requires evidence of a report', async t => {
  const { db, service } = fixture(t);
  db.rows = [{ result: { ...details, reports: [] } }];
  await assert.rejects(service.getDisputeDetails(admin, booking), ZodError);
  const automatic = { ...details, status: 'UNDER_REVIEW', reports: [] };
  db.rows = [{ result: automatic }];
  assert.deepEqual(await service.getDisputeDetails(admin, booking), automatic);
});

test('two participants can report once each, with distinct report IDs', async t => {
  const { db, service } = fixture(t);
  const second = { ...filed, id: other, reporterId: other };
  const both = { ...details, reports: [filed, second] };
  db.rows = [{ result: both }];
  assert.deepEqual(await service.getDisputeDetails(admin, booking), both);
  for (const invalid of [{ ...second, reporterId: actor }, { ...second, id }]) {
    db.rows = [{ result: { ...details, reports: [filed, invalid] } }];
    await assert.rejects(service.getDisputeDetails(admin, booking), ZodError);
  }
});

test('unresolved investigations reject terminal reports and reports predating the booking', async t => {
  const { db, service } = fixture(t);
  for (const status of ['DISPUTED', 'UNDER_REVIEW']) {
    for (const invalid of [
      { ...filed, status: 'RESOLVED', resolvedAt: createdAt },
      { ...filed, status: 'REJECTED' },
      { ...filed, createdAt: earlier },
    ]) {
      db.rows = [{ result: { ...details, status, reports: [invalid] } }];
      await assert.rejects(service.getDisputeDetails(admin, booking), ZodError);
    }
  }
});

test('report chronology and resolution status are consistent to the microsecond', async t => {
  const { db, service } = fixture(t);
  const later = '2026-12-18T12:00:00.123457Z';
  const closed = { ...filed, status: 'RESOLVED', resolvedAt: createdAt };
  for (const valid of [closed, { ...closed, createdAt: earlier, updatedAt: later }]) {
    db.rows = [{ result: valid }];
    assert.deepEqual(await service.getReportDetails(actor, id), valid);
  }
  for (const invalid of [
    { ...filed, updatedAt: earlier },
    { ...closed, resolvedAt: earlier },
    { ...closed, resolvedAt: later },
    { ...closed, resolvedAt: null },
    { ...filed, resolvedAt: createdAt },
    { ...closed, status: 'UNDER_REVIEW' },
    { ...closed, status: 'REJECTED' },
  ]) {
    db.rows = [{ result: invalid }];
    await assert.rejects(service.getReportDetails(actor, id), ZodError);
  }
});

test('HTTP preserves zero and maximum BIGINT amounts for full credit and full refund', async t => {
  const { db, calls, request, state } = await httpFixture(t);
  state.adminAllowed = true;
  state.identity = administrator;
  const max = '9223372036854775807';
  for (const [providerCreditMinutes, consumerRefundMinutes, serviceOccurred] of [
    ['0', max, true], [max, '0', false],
  ] as const) {
    const body = { ...decision, providerCreditMinutes, serviceOccurred };
    const result = { ...resolved, ...body, consumerRefundMinutes };
    db.rows = [{ result }];
    const response = await request('POST', adminPath + '/resolution', 201, body);
    assert.deepEqual(JSON.parse(response), result);
    assert.deepEqual(calls.at(-1)?.[1], [admin, booking, providerCreditMinutes, serviceOccurred, body.resolutionNotes]);
  }
});

test('resolution must match every submitted value and keep internal fields out of summaries', async t => {
  const { db, service } = fixture(t);
  for (const change of [{ bookingId: other }, { resolvedBy: actor }, { serviceOccurred: true },
    { providerCreditMinutes: '9007199254740992' }, { resolutionNotes: 'different' },
    { consumerRefundMinutes: '9223372036854775808' }, { providerCreditMinutes: Number(amount) }]) {
    db.rows = [{ result: { ...resolved, ...change } }];
    await assert.rejects(service.resolveDispute(admin, booking, decision), ZodError);
  }
  for (const result of [resolved, { ...summary, bookingId: actor }, { ...summary, consumerRefundMinutes: 0 },
    { ...summary, providerCreditMinutes: '01' }, { ...summary, consumerRefundMinutes: '-1' }]) {
    db.rows = [{ result }];
    await assert.rejects(service.getResolution(actor, booking), ZodError);
  }
  for (const rows of [[], [{ result: null }], [{ result: summary }, { result: summary }]]) {
    db.rows = rows;
    await assert.rejects(service.getResolution(actor, booking), /one non-null result/);
  }
});

test('pages preserve microseconds and tie order, and accept empty last pages', async t => {
  const { db, calls, service } = fixture(t);
  const prior = cursor.replace('123456', '123457');
  const tied = { ...history, reports: [{ ...filed, id: other, bookingId: other }, filed] };
  db.rows = [{ result: tied }];
  assert.deepEqual(await service.getMyReports(actor, { limit: 2, cursor: prior }), tied);
  const empty = { reports: [], nextCursor: null };
  db.rows = [{ result: empty }];
  assert.deepEqual(await service.getMyReports(actor, { limit: 2, cursor }), empty);
  const end = { disputes: [{ ...dispute, createdAt: earlier, bookingId: other }], nextCursor: null };
  db.rows = [{ result: end }];
  assert.deepEqual(await service.getDisputeQueue(admin, { limit: 2, cursor: queue.nextCursor }), end);
  assert.deepEqual(calls.map(([, args]) => args.slice(1)), [
    [null, 2, prior], [null, 2, cursor], [null, 2, queue.nextCursor],
  ]);
});

test('live queue accepts an empty page and uses booking UUIDs to break timestamp ties', async t => {
  const { db, service, calls } = fixture(t);
  const empty = { disputes: [], nextCursor: null };
  db.rows = [{ result: empty }];
  assert.deepEqual(await service.getDisputeQueue(admin, { limit: 2 }), empty);
  const first = { ...dispute, bookingId: other };
  const tied = { disputes: [first, dispute], nextCursor: queue.nextCursor };
  db.rows = [{ result: tied }];
  assert.deepEqual(await service.getDisputeQueue(admin, { limit: 2 }), tied);
  db.rows = [{ result: { disputes: [dispute, first], nextCursor: null } }];
  await assert.rejects(service.getDisputeQueue(admin, { limit: 2 }), ZodError);
  const next = { disputes: [{ ...dispute, bookingId: id }], nextCursor: null };
  db.rows = [{ result: next }];
  assert.deepEqual(await service.getDisputeQueue(admin, { limit: 2, cursor: tied.nextCursor }), next);
  assert.deepEqual(calls.at(-1)?.[1], [admin, null, 2, createdAt + '~' + booking]);
});

test('reject duplicate IDs, foreign reports, wrong filters, bad order and inconsistent cursors', async t => {
  const { db, service } = fixture(t);
  for (const reports of [
    [filed, { ...filed, createdAt: earlier }],
    [{ ...filed, reporterId: other }], [{ ...filed, status: 'REJECTED' }],
    [filed, { ...filed, id: other }],
  ]) {
    db.rows = [{ result: { reports, nextCursor: null } }];
    await assert.rejects(service.getMyReports(actor, { limit: 2, status: 'OPEN' }), ZodError);
  }
  for (const disputes of [[dispute, { ...dispute, createdAt: earlier }],
    [{ ...dispute, status: 'UNDER_REVIEW' }], [{ ...dispute, costMinutes: '0' }]]) {
    db.rows = [{ result: { disputes, nextCursor: null } }];
    await assert.rejects(service.getDisputeQueue(admin, { limit: 2, status: 'DISPUTED' }), ZodError);
  }
  for (const nextCursor of ['invalid', createdAt + '~' + actor]) {
    db.rows = [{ result: { ...queue, nextCursor } }];
    await assert.rejects(service.getDisputeQueue(admin, { limit: 1 }), ZodError);
    db.rows = [{ result: { ...history, nextCursor } }];
    await assert.rejects(service.getMyReports(actor, { limit: 1 }), ZodError);
  }
  db.rows = [{ result: history }];
  await assert.rejects(service.getMyReports(actor, { limit: 1, cursor }), ZodError);
  db.rows = [{ result: queue }];
  await assert.rejects(service.getDisputeQueue(admin, { limit: 1, cursor: queue.nextCursor }), ZodError);
});

test('booking and report routes accept exactly one matching UUID', () => {
  for (const [schema, key] of [[bookingParamsSchema, 'bookingId'], [reportParamsSchema, 'reportId']] as const) {
    assert.deepEqual(schema.parse({ [key]: id }), { [key]: id });
    for (const value of [undefined, null, 'bad', id + '\0', [id]]) {
      assert.equal(schema.safeParse({ [key]: value }).success, false);
    }
    assert.equal(schema.safeParse({ [key]: id, actorId: id }).success, false);
  }
});

test('all five database report reasons are accepted exactly', () => {
  for (const reason of ['NO_SHOW', 'SERVICE_NOT_COMPLETED', 'INAPPROPRIATE_BEHAVIOR',
    'SERVICE_NOT_AS_DESCRIBED', 'OTHER']) {
    assert.equal(submitReportSchema.parse({ ...report, reason }).reason, reason);
  }
  for (const reason of ['OTHER\0', 'no_show', 'UNKNOWN', undefined, null]) {
    assert.equal(submitReportSchema.safeParse({ ...report, reason }).success, false);
  }
});

test('descriptions and notes are trimmed before length checks and reject NUL', () => {
  for (const value of ['x', 'x'.repeat(5000)]) {
    const padded = ' \t' + value + '\n';
    assert.equal(submitReportSchema.parse({ ...report, description: padded }).description, value);
    assert.equal(resolveDisputeSchema.parse({ ...resolution, resolutionNotes: padded }).resolutionNotes, value);
  }
  for (const value of ['', ' \n', 'x\0y', 'x'.repeat(5001), null, undefined, 1]) {
    assert.equal(submitReportSchema.safeParse({ ...report, description: value }).success, false);
    assert.equal(resolveDisputeSchema.safeParse({ ...resolution, resolutionNotes: value }).success, false);
  }
});

test('award is an exact unsigned decimal string within signed BIGINT range', () => {
  for (const amount of ['0', '1', '9007199254740993', '9223372036854775807']) {
    const parsed = resolveDisputeSchema.parse({ ...resolution, providerCreditMinutes: '00' + amount });
    assert.equal(parsed.providerCreditMinutes, amount);
  }
  for (const providerCreditMinutes of ['9223372036854775808', '10000000000000000000', '-1', '+1',
    '1.0', '1e2', ' 1', '1\0', '', 0, 60n, true, undefined, null]) {
    assert.equal(resolveDisputeSchema.safeParse({ ...resolution, providerCreditMinutes }).success, false);
  }
});

test('serviceOccurred requires a real boolean including false', () => {
  for (const serviceOccurred of [true, false]) {
    assert.equal(resolveDisputeSchema.parse({ ...resolution, serviceOccurred }).serviceOccurred, serviceOccurred);
  }
  for (const serviceOccurred of ['true', 'false', 0, 1, null, undefined]) {
    assert.equal(resolveDisputeSchema.safeParse({ ...resolution, serviceOccurred }).success, false);
  }
});

test('write bodies reject identities, allocations, status overrides and unknown fields', () => {
  for (const key of ['actorId', 'reporterId', 'resolvedBy', 'userId', 'role', 'bookingId',
    'consumerRefundMinutes', 'refundMinutes', 'status', 'bookingStatus', 'extra']) {
    const extra = { [key]: key === 'status' ? 'OPEN' : id };
    assert.equal(submitReportSchema.safeParse({ ...report, ...extra }).success, false);
    assert.equal(resolveDisputeSchema.safeParse({ ...resolution, ...extra }).success, false);
  }
  assert.equal(submitReportSchema.safeParse({ ...report, providerCreditMinutes: '1' }).success, false);
});

test('personal history and administrative queue filter different statuses', () => {
  for (const status of ['OPEN', 'UNDER_REVIEW', 'RESOLVED', 'REJECTED', 'DISPUTED', 'COMPLETED', 'bad']) {
    assert.equal(reportsQuerySchema.safeParse({ status }).success,
      ['OPEN', 'UNDER_REVIEW', 'RESOLVED', 'REJECTED'].includes(status));
    assert.equal(disputeQueueQuerySchema.safeParse({ status }).success,
      ['DISPUTED', 'UNDER_REVIEW'].includes(status));
  }
});

test('both lists default to 20, bound limits and reject actor overrides', () => {
  for (const schema of lists) {
    assert.deepEqual(schema.parse({}), { limit: 20 });
    for (const limit of [1, 50, '1', '50']) {
      assert.equal(schema.parse({ limit }).limit, Number(limit));
    }
    for (const limit of [0, 51, '0', '51', 1.5, '1.5', '1e1', '', true, null, ['1']]) {
      assert.equal(schema.safeParse({ limit }).success, false);
    }
    assert.equal(schema.safeParse({ actorId: id }).success, false);
  }
});

test('both lists preserve UTC microseconds and reject malformed cursor pairs', () => {
  for (const schema of lists) {
    assert.deepEqual(schema.parse({ cursor }), { limit: 20, cursor });
    for (const invalid of [null, '', id, cursor + ' ', cursor.replace('~', ':'),
      cursor.replace('12-18', '02-30'), cursor.replace('123456', '123'),
      cursor.replace('Z', '+00:00'), cursor.slice(0, -1) + 'x', [cursor]]) {
      assert.equal(schema.safeParse({ cursor: invalid }).success, false);
    }
  }
});
