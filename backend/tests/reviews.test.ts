import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test, type TestContext } from 'node:test';
import express from 'express';
import pg from 'pg';
import { createReviewController } from '../reviews/reviewController.ts';
import { createReviewRouter } from '../reviews/reviewRoutes.ts';
import { ReviewService, type Review } from '../reviews/reviewService.ts';
import { reviewPaginationSchema, reviewSchema } from '../reviews/reviewValidation.ts';

const actor = '11111111-1111-4111-8111-111111111111';
const user = '22222222-2222-4222-8222-222222222222';
const booking = '33333333-3333-4333-8333-333333333333';
const review: Review = {
  id: '44444444-4444-4444-8444-444444444444',
  reviewerId: actor, revieweeId: user, rating: 5, comment: 'Great',
  createdAt: '2026-12-18T12:00:00.123456Z',
};
const cursor = '2026-12-18T12:00:00.123457Z~' + review.id;
const page = { reviews: [review], nextCursor: review.createdAt + '~' + review.id };
const summary = { averageRating: 5, reviewCount: 1 };

test('rating, comment and pagination boundaries', () => {
  reviewSchema.parse({ rating: 1 });
  reviewSchema.parse({ rating: 5, comment: 'a'.repeat(2000) });
  for (const rating of [0, 6, 1.5, '2']) {
    assert.equal(reviewSchema.safeParse({ rating }).success, false);
  }
  assert.equal(reviewSchema.safeParse({ rating: 5, comment: 'a'.repeat(2001) }).success, false);
  for (const limit of ['1', '50']) {
    assert.equal(reviewPaginationSchema.parse({ limit }).limit, Number(limit));
  }
  for (const limit of ['0', '51', '2.5', true]) {
    assert.equal(reviewPaginationSchema.safeParse({ limit }).success, false);
  }
});

// Replace query before any service call. No connection or environment file is required.
function mockDatabase(t: TestContext) {
  const pool = new pg.Pool();
  t.after(() => pool.end());
  const calls: [string, unknown[]][] = [];
  const db = { rows: [{ result: null as unknown }], error: null as unknown, calls };
  t.mock.method(pool, 'query', async (sql: string, values: unknown[]) => {
    calls.push([sql, values]);
    if (db.error) throw db.error;
    return { rows: db.rows };
  });
  return { db, service: new ReviewService(pool) };
}

test('service binds parameters and rejects missing, null or ambiguous results', async t => {
  const { db, service } = mockDatabase(t);
  db.rows = [{ result: review }];
  await service.submitReview(actor, booking, { rating: 1 });
  db.rows = [{ result: page }];
  await service.getReceivedReviews(actor, user, { limit: 50, cursor });
  await service.getSubmittedReviews(actor, { limit: 20 });
  db.rows = [{ result: summary }];
  await service.getReviewSummary(actor, user);
  assert.deepEqual(db.calls, [
    ['SELECT tv.submit_review($1::uuid, $2::uuid, $3::integer, $4::text) AS result', [actor, booking, 1, null]],
    ['SELECT tv.reviews_for_user($1::uuid, $2::uuid, $3::integer, $4::text) AS result', [actor, user, 50, cursor]],
    ['SELECT tv.reviews_by_user($1::uuid, $2::integer, $3::text) AS result', [actor, 20, null]],
    ['SELECT tv.review_summary($1::uuid, $2::uuid) AS result', [actor, user]],
  ]);
  for (const rows of [[], [{ result: null }], [...db.rows, ...db.rows]]) {
    db.rows = rows;
    await assert.rejects(service.getReviewSummary(actor, user), /Expected one non-null result/);
  }
});

const submit = '/api/bookings/' + booking + '/reviews';
const received = '/api/users/' + user + '/reviews';
const submitted = '/api/reviews/me';
const totals = received + '/summary';

async function fixture(t: TestContext) {
  const { db, service } = mockDatabase(t);
  const session = { blocked: false, identity: actor as string | null | Error, resolutions: 0 };
  const controller = createReviewController(service, () => {
    session.resolutions++;
    if (session.identity instanceof Error) throw session.identity;
    return session.identity;
  });
  const app = express();
  app.use(express.json());
  app.use('/api', createReviewRouter(controller, (_req, res, next) => {
    if (session.blocked) return res.sendStatus(401);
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
  async function request(path: string, status: number, body?: unknown) {
    const response = await fetch(origin + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const text = await response.text();
    assert.equal(response.status, status, path);
    return response.headers.get('content-type')?.includes('application/json') ? JSON.parse(text) : text;
  }
  return { db, session, request };
}

test('HTTP routes dispatch to the correct service methods with validated inputs', async t => {
  const { db, request } = await fixture(t);
  db.rows = [{ result: review }];
  assert.deepEqual(await request(submit, 201, { rating: 5, comment: ' Great ' }), review);
  db.rows = [{ result: page }];
  assert.deepEqual(await request(received + '?limit=10&cursor=' + encodeURIComponent(cursor), 200), page);
  assert.deepEqual(await request(submitted, 200), page);
  db.rows = [{ result: summary }];
  assert.deepEqual(await request(totals, 200), summary);
  assert.deepEqual(db.calls.map(([sql, args]) => [sql.split('(')[0], args]), [
    ['SELECT tv.submit_review', [actor, booking, 5, 'Great']],
    ['SELECT tv.reviews_for_user', [actor, user, 10, cursor]],
    ['SELECT tv.reviews_by_user', [actor, 20, null]],
    ['SELECT tv.review_summary', [actor, user]],
  ]);
  await request(submitted, 404, {});
  await request('/api' + submitted, 404);
  await request('/reviews/me', 404);
  assert.equal(db.calls.length, 4);
});

test('blank comments become undefined and bind as SQL NULL', async t => {
  const { db, request } = await fixture(t);
  const body = { rating: 5, comment: '  \t\n' };
  assert.equal(reviewSchema.parse(body).comment, undefined);
  db.rows = [{ result: { ...review, comment: null } }];
  await request(submit, 201, body);
  assert.deepEqual(db.calls[0][1], [actor, booking, 5, null]);
});

test('both lists reject malformed cursors before SQL and handle SQL cursor rejection', async t => {
  const { db, request } = await fixture(t);
  for (const path of [received, submitted]) {
    for (const bad of [
      '', 'abc', cursor + ' ', cursor.replace('12-18', '02-30'),
      cursor.replace('123457', '123'), cursor.replace('~', ':'), cursor.slice(0, -1) + 'x',
    ]) {
      await request(path + '?cursor=' + encodeURIComponent(bad), 400);
    }
  }
  assert.equal(db.calls.length, 0);
  db.error = { code: 'P0001', message: 'invalid cursor' };
  await request(received + '?cursor=' + cursor, 400);
  assert.equal(db.calls.length, 1);
});

test('invalid database results fail closed without exposing private fields', async t => {
  const { db, request } = await fixture(t);
  for (const [path, result] of [
    [submit, { ...review, rating: 6 }],
    [submit, { ...review, createdAt: 'yesterday' }],
    [received, { ...page, reviews: [{ ...review, bookingId: booking }] }],
    [submitted, { ...page, nextCursor: 'bad' }],
    [submitted, { ...page, nextCursor: cursor }],
    [totals, { ...summary, reviewCount: '1' }],
    [totals, { averageRating: 5, reviewCount: 0 }],
  ] as const) {
    db.rows = [{ result }];
    const response = await request(path, 500, path === submit ? { rating: 5 } : undefined);
    assert.deepEqual(response, { error: 'Review request failed' });
  }
});

test('empty pages and unrated profiles are valid', async t => {
  const { db, request } = await fixture(t);
  const empty = { reviews: [], nextCursor: null };
  db.rows = [{ result: empty }];
  assert.deepEqual(await request(received + '?cursor=' + cursor, 200), empty);
  const unrated = { averageRating: null, reviewCount: 0 };
  db.rows = [{ result: unrated }];
  assert.deepEqual(await request(totals, 200), unrated);
});

test('all routes enforce middleware and verified identity before database access', async t => {
  const { session, request, db } = await fixture(t);
  async function all(status: number) {
    await request(submit, status, { rating: 5, actorId: user });
    for (const path of [received, submitted, totals]) await request(path, status);
  }
  session.blocked = true;
  await all(401);
  assert.equal(session.resolutions, 0);
  session.blocked = false;
  for (const identity of [null, 'invalid', new Error('private detail')]) {
    session.identity = identity;
    await all(identity instanceof Error ? 500 : 401);
  }
  assert.equal(session.resolutions, 12);
  assert.equal(db.calls.length, 0);
});

test('invalid identifiers, input and identity overrides never reach SQL', async t => {
  const { request, db } = await fixture(t);
  await request(submit.replace(booking, 'bad'), 400, { rating: 5 });
  for (const path of [received, totals]) await request(path.replace(user, 'bad'), 400);
  for (const body of [{ rating: 0 }, { rating: 5, actorId: user }, { rating: 5, reviewerId: user }]) {
    await request(submit, 400, body);
  }
  for (const path of [received, submitted]) {
    for (const query of ['limit=51', 'cursor=%20', 'actorId=' + user]) {
      await request(path + '?' + query, 400);
    }
  }
  assert.equal(db.calls.length, 0);
});

test('controller maps known database errors and hides internal details', async t => {
  const { request, db } = await fixture(t);
  for (const [code, message, status, expected] of [
    ['23505', 'duplicate', 409, 'Review already submitted'],
    ['P0001', 'disabled', 403, 'Access denied'],
    ['P0001', 'unauthorized', 403, 'Access denied'],
    ['P0001', 'ineligible', 409, 'Booking is not eligible for review'],
    ['42501', 'private detail', 500, 'Review request failed'],
  ] as const) {
    db.error = { code, message, constraint: 'reviews_booking_id_reviewer_id_key', detail: 'private detail' };
    assert.deepEqual(await request(submit, status, { rating: 5 }), { error: expected });
  }
});
