// Cancelling a booking with a penalty preview and a saved reason (TV-26, TV-61, TV-62, TV-63, TV-31), through the real
// routes, controller, service, repository and database functions.
//
// This test WRITES data, so it refuses the shared development database (port 5433).
// Use a throw-away PostgreSQL 17 instance with every migration applied, then:
//   TV_TEST_PORT=5434 TV_TEST_OWNER_PASSWORD=ownerpw TV_TEST_RUNTIME_PASSWORD=runtimepw \
//     node --test tests/cancellation.test.ts
//
// Time rules (48 / 24 / 12 / 7 hours, 10-minute grace) depend on the clock, which a test cannot
// set. Each boundary is therefore tested one minute on either side of it, and fixtures move a
// booking's created_at into the past with session_replication_role = replica (fixtures only; the
// functions under test are never bypassed).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test, after } from "node:test";
import type { AddressInfo } from "node:net";
import express from "express";
import jwt from "jsonwebtoken";
import pg from "pg";
import { disabledCode, enableTwoFactor } from "./twoFactorFixture.ts";

const port = Number(process.env.TV_TEST_PORT);
if (!port || port === 5433) {
  throw new Error("Set TV_TEST_PORT to an isolated instance. 5433 is the shared development database.");
}
const SECRET = "cancellation-test-secret";
process.env.ACCESS_TOKEN_SECRET = SECRET;
process.env.DATABASE_URL = `postgresql://tv_runtime:${process.env.TV_TEST_RUNTIME_PASSWORD}@127.0.0.1:${port}/timeverse`;

// Imported after the environment is set: db.ts reads DATABASE_URL when it loads.
const { default: bookingRoutes } = await import("../booking/bookingRoutes.ts");
const { pool: appPool } = await import("../db.ts");
const { errorMiddleware, notFoundMiddleware } = await import("../middleware/errorMiddleware.ts");

const owner = new pg.Pool({ host: "127.0.0.1", port, database: "timeverse", user: "tv_owner", password: process.env.TV_TEST_OWNER_PASSWORD, max: 4, options: "-c search_path=pg_catalog,tv" });

const app = express();
app.use(express.json({ limit: "100kb" }));
app.use("/api/bookings", bookingRoutes);
app.use(notFoundMiddleware);
app.use(errorMiddleware);
const server = app.listen(0, "127.0.0.1");
await new Promise((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

after(async () => {
  server.close();
  await appPool.end();
  await owner.end();
});

// --- helpers ---
const tokenFor = (userId: string) => jwt.sign({ role: "USER" }, SECRET, { subject: userId, algorithm: "HS256", expiresIn: "5m" });
async function call(method: string, path: string, userId?: string, body?: unknown) {
  const response = await fetch(base + path, {
    method,
    headers: {
      ...(userId ? { authorization: "Bearer " + tokenFor(userId) } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, text, body: text ? JSON.parse(text) : null };
}
const HOUR = 3_600_000;
const COST = 15; // chosen so that every tier rounds: 10% = 1.5, 25% = 3.75, 50% = 7.5, 75% = 11.25

const category = randomUUID();
await owner.query("INSERT INTO tv.categories(id, name) VALUES ($1, $2)", [category, "Cancel " + category]);

async function newUser(credit = 0) {
  const id = randomUUID();
  await owner.query("INSERT INTO tv.users(id, email, password_hash) VALUES ($1, $2, '$argon2id$fixture')", [id, id + "@test"]);
  await enableTwoFactor(owner, id);
  await owner.query("INSERT INTO tv.wallets(user_id) VALUES ($1)", [id]);
  if (credit) await owner.query("SELECT tv.post($1, $2, 'INITIAL_CREDIT', gen_random_uuid())", [id, credit]);
  return id;
}
async function newProvider(cost = COST) {
  const id = await newUser();
  await owner.query("INSERT INTO tv.availability_slots(provider_id, start_at, end_at) VALUES ($1, now(), now() + interval '60 days')", [id]);
  const service = randomUUID();
  await owner.query(
    "INSERT INTO tv.services(id, provider_id, category_id, title, description, duration_minutes, cost_minutes) VALUES ($1,$2,$3,'lesson','demo',30,$4)",
    [service, id, category, cost],
  );
  return { id, service };
}
const balanceOf = async (user: string) =>
  (await owner.query("SELECT balance_minutes FROM tv.wallets WHERE user_id = $1", [user])).rows[0].balance_minutes as string;

/** Creates a booking through the real API. `startInMs` is relative to now; `ageMinutes` backdates it. */
async function create(opts: { startInMs: number; ageMinutes?: number; accept?: boolean; wishId?: string; consumer?: string }) {
  const consumer = opts.consumer ?? (await newUser(120));
  const provider = await newProvider();
  const key = randomUUID();
  const response = await fetch(base + "/api/bookings", {
    method: "POST",
    headers: { authorization: "Bearer " + tokenFor(consumer), "content-type": "application/json", "idempotency-key": key },
    body: JSON.stringify({
      serviceId: provider.service,
      providerId: provider.id,
      startAt: new Date(Date.now() + opts.startInMs).toISOString(),
      ...(opts.wishId ? { wishId: opts.wishId } : {}),
    }),
  });
  assert.equal(response.status, 201, await response.text());
  if (opts.ageMinutes) await backdate(key, opts.ageMinutes);
  if (opts.accept) assert.equal((await call("POST", `/api/bookings/${key}/accept`, provider.id)).status, 200);
  return { consumer, provider, key };
}
/** Fixture only: make a booking look older, so the 10-minute grace period can be tested. */
async function backdate(booking: string, minutes: number) {
  const client = await owner.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL session_replication_role = replica");
    // bookings_check2 ties the acceptance deadline to created_at, so both move together.
    await client.query(
      `UPDATE tv.bookings SET created_at = created_at - make_interval(mins => $2),
              acceptance_deadline = LEAST(start_at, created_at - make_interval(mins => $2) + interval '12 hours')
       WHERE id = $1`,
      [booking, minutes],
    );
    await client.query("COMMIT");
  } finally {
    client.release();
  }
}
async function ledgerMatchesBalances(users: string[]) {
  const { rows } = await owner.query(
    `SELECT w.user_id FROM tv.wallets w WHERE w.user_id = ANY($1)
     AND w.balance_minutes <> (SELECT coalesce(sum(amount_minutes), 0) FROM tv.wallet_transactions WHERE wallet_id = w.id)`,
    [users],
  );
  assert.deepEqual(rows, []);
}
const typesFor = async (booking: string) =>
  (await owner.query("SELECT w.user_id AS \"user\", t.type, t.amount_minutes::text AS amount FROM tv.wallet_transactions t JOIN tv.wallets w ON w.id = t.wallet_id WHERE t.booking_id = $1 ORDER BY t.created_at, t.id", [booking])).rows as
    Array<{ user: string; type: string; amount: string }>;

// --- penalty tiers: every boundary, one minute on each side ---
// [hours until start, expected penalty %, provider share of 15, refund]
const tiers: Array<[string, number, number, number, number]> = [
  ["48 h + 1 min", 48 * HOUR + 60_000, 10, 1, 14],
  ["48 h - 1 min", 48 * HOUR - 60_000, 25, 3, 12],
  ["24 h + 1 min", 24 * HOUR + 60_000, 25, 3, 12],
  ["24 h - 1 min", 24 * HOUR - 60_000, 50, 7, 8],
  ["12 h + 1 min", 12 * HOUR + 60_000, 50, 7, 8],
  ["12 h - 1 min", 12 * HOUR - 60_000, 75, 11, 4],
  ["7 h + 1 min", 7 * HOUR + 60_000, 75, 11, 4],
  ["7 h - 1 min", 7 * HOUR - 60_000, 100, 15, 0],
  ["1 h", HOUR, 100, 15, 0],
];
for (const [label, startInMs, pct, penalty, refund] of tiers) {
  test(`consumer cancelling ${label} before the start pays ${pct}% (provider ${penalty}, refund ${refund})`, async () => {
    const { consumer, provider, key } = await create({ startInMs, ageMinutes: 60, accept: true });
    assert.equal(await balanceOf(consumer), String(120 - COST));

    const preview = await call("GET", `/api/bookings/${key}/cancellation`, consumer);
    assert.equal(preview.status, 200);
    assert.equal(preview.body.cancellation.final, false);
    assert.equal(preview.body.cancellation.rule, "TIME_LEFT_TIER");
    assert.equal(preview.body.cancellation.penaltyPercentage, pct);
    assert.equal(preview.body.cancellation.penaltyMinutes, String(penalty));
    assert.equal(preview.body.cancellation.refundMinutes, String(refund));
    assert.equal(preview.body.cancellation.refundTo, "WALLET");
    assert.match(preview.body.cancellation.note, /may change/);
    assert.equal((await call("GET", `/api/bookings/${key}`, consumer)).body.booking.status, "CONFIRMED", "a preview changes nothing");

    const done = await call("POST", `/api/bookings/${key}/cancel`, consumer);
    assert.equal(done.status, 200);
    assert.equal(done.body.booking.status, "CANCELLED");
    assert.equal(done.body.booking.cancelledBy, consumer);
    assert.equal(done.body.cancellation.final, true);
    assert.equal(done.body.cancellation.penaltyMinutes, String(penalty));
    assert.equal(done.body.cancellation.refundMinutes, String(refund));
    assert.equal(done.body.cancellation.note, undefined);

    assert.equal(await balanceOf(consumer), String(120 - COST + refund));
    assert.equal(await balanceOf(provider.id), String(penalty));
    const ledger = await typesFor(key);
    assert.deepEqual(ledger.map((l) => l.type), ["RESERVATION", ...(penalty > 0 ? ["CANCELLATION_COMPENSATION"] : []), ...(refund > 0 ? ["REFUND"] : [])]);
    await ledgerMatchesBalances([consumer, provider.id]);
    const history = (await owner.query("SELECT new_status, changed_by FROM tv.booking_status_history WHERE booking_id = $1 ORDER BY created_at, id", [key])).rows;
    assert.deepEqual(history.map((h) => h.new_status), ["REQUESTED", "CONFIRMED", "CANCELLED"]);
    assert.equal(history[2].changed_by, consumer);
  });
}

// --- no penalty: grace period and provider ---
test("the consumer pays nothing within 10 minutes of booking when 24 hours or more remain", async () => {
  const { consumer, provider, key } = await create({ startInMs: 3 * 24 * HOUR });
  const preview = await call("GET", `/api/bookings/${key}/cancellation`, consumer);
  assert.equal(preview.body.cancellation.rule, "GRACE_PERIOD");
  assert.equal(preview.body.cancellation.penaltyPercentage, 0);
  const done = await call("POST", `/api/bookings/${key}/cancel`, consumer);
  assert.equal(done.status, 200);
  assert.equal(done.body.cancellation.penaltyMinutes, "0");
  assert.equal(done.body.cancellation.refundMinutes, String(COST));
  assert.equal(await balanceOf(consumer), "120");
  assert.equal(await balanceOf(provider.id), "0");
  await ledgerMatchesBalances([consumer, provider.id]);
});

test("the grace period ends after 10 minutes and needs 24 hours left", async () => {
  const inside = await create({ startInMs: 3 * 24 * HOUR, ageMinutes: 9 });
  assert.equal((await call("GET", `/api/bookings/${inside.key}/cancellation`, inside.consumer)).body.cancellation.rule, "GRACE_PERIOD");
  const outside = await create({ startInMs: 3 * 24 * HOUR, ageMinutes: 11 });
  const late = (await call("GET", `/api/bookings/${outside.key}/cancellation`, outside.consumer)).body.cancellation;
  assert.equal(late.rule, "TIME_LEFT_TIER");
  assert.equal(late.penaltyPercentage, 10); // 3 days left: the 48-hour tier
  // Just booked, but only 23 hours left: the grace period does not apply.
  const soon = await create({ startInMs: 23 * HOUR });
  const tier = (await call("GET", `/api/bookings/${soon.key}/cancellation`, soon.consumer)).body.cancellation;
  assert.equal(tier.rule, "TIME_LEFT_TIER");
  assert.equal(tier.penaltyPercentage, 50);
  assert.equal(tier.penaltyMinutes, "7");
});

test("a provider can cancel at any time before the start without penalty", async () => {
  for (const accept of [false, true]) {
    const { consumer, provider, key } = await create({ startInMs: 2 * HOUR, ageMinutes: 60, accept });
    const preview = await call("GET", `/api/bookings/${key}/cancellation`, provider.id);
    assert.equal(preview.body.cancellation.rule, "PROVIDER_CANCELLED");
    assert.equal(preview.body.cancellation.penaltyMinutes, "0");
    assert.equal(preview.body.cancellation.refundTo, null, "the provider is not told where the refund goes");
    const done = await call("POST", `/api/bookings/${key}/cancel`, provider.id);
    assert.equal(done.status, 200);
    assert.equal(done.body.booking.cancelledBy, provider.id);
    assert.equal(done.body.booking.yourRole, "provider");
    assert.equal(await balanceOf(consumer), "120");
    assert.equal(await balanceOf(provider.id), "0");
    await ledgerMatchesBalances([consumer, provider.id]);
    // The consumer now sees the settled amounts.
    const seen = await call("GET", `/api/bookings/${key}/cancellation`, consumer);
    assert.equal(seen.body.cancellation.final, true);
    assert.equal(seen.body.cancellation.rule, "PROVIDER_CANCELLED");
    assert.equal(seen.body.cancellation.refundMinutes, String(COST));
  }
});

test("after cancelling, both participants read the amounts that were really settled", async () => {
  const { consumer, provider, key } = await create({ startInMs: 10 * HOUR, ageMinutes: 60, accept: true });
  const done = await call("POST", `/api/bookings/${key}/cancel`, consumer);
  assert.equal(done.body.cancellation.penaltyPercentage, 75);
  for (const user of [consumer, provider.id]) {
    const { status, body } = await call("GET", `/api/bookings/${key}/cancellation`, user);
    assert.equal(status, 200);
    assert.equal(body.cancellation.final, true);
    assert.equal(body.cancellation.penaltyMinutes, "11");
    assert.equal(body.cancellation.refundMinutes, "4");
    assert.equal(body.cancellation.rule, "TIME_LEFT_TIER");
  }
});

// --- not allowed ---
test("a booking that cannot be cancelled returns 409 and changes nothing", async () => {
  // Already cancelled, rejected, or past its start / acceptance deadline.
  const cancelled = await create({ startInMs: 3 * 24 * HOUR });
  assert.equal((await call("POST", `/api/bookings/${cancelled.key}/cancel`, cancelled.consumer)).status, 200);
  const again = await call("POST", `/api/bookings/${cancelled.key}/cancel`, cancelled.consumer);
  assert.equal(again.status, 409);
  assert.equal(again.body.code, "CANCELLATION_NOT_ALLOWED");
  assert.equal(await balanceOf(cancelled.consumer), "120", "refunded once only");

  const rejected = await create({ startInMs: 3 * 24 * HOUR });
  assert.equal((await call("POST", `/api/bookings/${rejected.key}/reject`, rejected.provider.id)).status, 200);
  for (const [method, path] of [["POST", "cancel"], ["GET", "cancellation"]] as const) {
    const { status, body } = await call(method, `/api/bookings/${rejected.key}/${path}`, rejected.consumer);
    assert.equal(status, 409);
    assert.equal(body.code, "CANCELLATION_NOT_ALLOWED");
  }

  // Past the acceptance deadline while still REQUESTED (fixture moves the deadline back).
  const stale = await create({ startInMs: 3 * 24 * HOUR });
  await backdate(stale.key, 13 * 60); // created 13 hours ago: the 12-hour acceptance window is over
  for (const [method, path] of [["GET", "cancellation"], ["POST", "cancel"]] as const) {
    const { status, body } = await call(method, `/api/bookings/${stale.key}/${path}`, stale.consumer);
    assert.equal(status, 409, path);
    assert.equal(body.code, "CANCELLATION_NOT_ALLOWED");
  }
  assert.equal((await call("GET", `/api/bookings/${stale.key}`, stale.consumer)).body.booking.status, "REQUESTED");

  // After the start time.
  const started = await create({ startInMs: 3 * 24 * HOUR, accept: true });
  await fixture(
    `UPDATE tv.bookings SET created_at = now() - interval '5 hours', start_at = now() - interval '2 hours',
            end_at = now() - interval '90 minutes', acceptance_deadline = now() - interval '2 hours' WHERE id = $1`,
    [started.key],
  );
  for (const [method, path] of [["GET", "cancellation"], ["POST", "cancel"]] as const) {
    const { status, body } = await call(method, `/api/bookings/${started.key}/${path}`, started.consumer);
    assert.equal(status, 409, path);
    assert.equal(body.code, "CANCELLATION_NOT_ALLOWED");
  }
  assert.equal(await balanceOf(started.consumer), String(120 - COST), "the hold is untouched");
});
async function fixture(sql: string, params: unknown[]) {
  const client = await owner.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL session_replication_role = replica");
    await client.query(sql, params);
    await client.query("COMMIT");
  } finally {
    client.release();
  }
}

// --- authorization ---
test("a stranger can neither preview nor cancel, and learns nothing", async () => {
  const { consumer, key } = await create({ startInMs: 3 * 24 * HOUR });
  const stranger = await newUser(120);
  for (const [method, path] of [["GET", "cancellation"], ["POST", "cancel"]] as const) {
    const { status, body, text } = await call(method, `/api/bookings/${key}/${path}`, stranger);
    assert.equal(status, 404, path);
    assert.equal(body.code, "BOOKING_NOT_FOUND");
    assert.ok(!text.includes(consumer));
  }
  const unknown = randomUUID();
  assert.equal((await call("POST", `/api/bookings/${unknown}/cancel`, stranger)).body.code, "BOOKING_NOT_FOUND");
  assert.equal((await call("GET", `/api/bookings/${unknown}/cancellation`, stranger)).body.code, "BOOKING_NOT_FOUND");
  assert.equal((await call("GET", `/api/bookings/${key}`, consumer)).body.booking.status, "REQUESTED");
});

test("both routes require a token and a valid id, and the body is validated", async () => {
  const { consumer, key } = await create({ startInMs: 3 * 24 * HOUR });
  assert.equal((await call("POST", `/api/bookings/${key}/cancel`)).status, 401);
  assert.equal((await call("GET", `/api/bookings/${key}/cancellation`)).status, 401);
  assert.equal((await call("POST", "/api/bookings/not-a-uuid/cancel", consumer)).status, 400);
  assert.equal((await call("GET", "/api/bookings/not-a-uuid/cancellation", consumer)).status, 400);
  // Unknown fields, a reason that is too long and a reason with a NUL character are refused.
  for (const bad of [{ note: "x" }, { reason: "x".repeat(501) }, { reason: "a\u0000b" }, { reason: 5 }]) {
    const { status, body } = await call("POST", `/api/bookings/${key}/cancel`, consumer, bad);
    assert.equal(status, 400, JSON.stringify(bad).slice(0, 30));
    assert.equal(body.code, "VALIDATION_ERROR");
  }
  assert.equal((await call("GET", `/api/bookings/${key}`, consumer)).body.booking.status, "REQUESTED", "refused requests change nothing");
  assert.equal((await call("POST", `/api/bookings/${key}/cancel`, consumer, {})).status, 200, "an empty JSON body is fine");
});

test("a disabled account can neither preview nor cancel", async () => {
  const { consumer, key } = await create({ startInMs: 3 * 24 * HOUR });
  await owner.query("UPDATE tv.users SET is_active = false WHERE id = $1", [consumer]);
  for (const [method, path] of [["GET", "cancellation"], ["POST", "cancel"]] as const) {
    const { status, body } = await call(method, `/api/bookings/${key}/${path}`, consumer);
    assert.equal(status, 403, path);
    assert.equal(body.code, await disabledCode(owner));
  }
  assert.equal(await balanceOf(consumer), String(120 - COST));
});

// --- races ---
test("simultaneous cancellations settle exactly once", async () => {
  const same = await create({ startInMs: 10 * HOUR, ageMinutes: 60, accept: true });
  const results = await Promise.all([1, 2, 3, 4].map(() => call("POST", `/api/bookings/${same.key}/cancel`, same.consumer)));
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409, 409, 409]);
  assert.equal(await balanceOf(same.consumer), String(120 - COST + 4));
  assert.equal(await balanceOf(same.provider.id), "11");
  assert.equal((await typesFor(same.key)).length, 3, "one reservation, one compensation, one refund");
  await ledgerMatchesBalances([same.consumer, same.provider.id]);

  // The consumer and the provider cancel at the same moment: whoever the database serves first wins.
  const both = await create({ startInMs: 10 * HOUR, ageMinutes: 60, accept: true });
  const duel = await Promise.all([
    call("POST", `/api/bookings/${both.key}/cancel`, both.consumer),
    call("POST", `/api/bookings/${both.key}/cancel`, both.provider.id),
  ]);
  assert.deepEqual(duel.map((r) => r.status).sort(), [200, 409]);
  const winner = duel[0]!.status === 200 ? both.consumer : both.provider.id;
  const row = (await owner.query("SELECT status, cancelled_by FROM tv.bookings WHERE id = $1", [both.key])).rows[0];
  assert.equal(row.status, "CANCELLED");
  assert.equal(row.cancelled_by, winner);
  assert.equal(await owner.query("SELECT count(*) FROM tv.credit_reservations WHERE booking_id = $1 AND settled_at IS NOT NULL", [both.key]).then((r) => r.rows[0].count), "1");
  await ledgerMatchesBalances([both.consumer, both.provider.id]);
});

test("accepting and cancelling at the same moment leaves one consistent outcome", async () => {
  const { consumer, provider, key } = await create({ startInMs: 3 * 24 * HOUR, ageMinutes: 60 });
  const [accepted, cancelled] = await Promise.all([
    call("POST", `/api/bookings/${key}/accept`, provider.id),
    call("POST", `/api/bookings/${key}/cancel`, consumer),
  ]);
  assert.equal(cancelled.status, 200, "cancelling is allowed both before and after acceptance");
  assert.ok([200, 409].includes(accepted.status));
  assert.equal((await call("GET", `/api/bookings/${key}`, consumer)).body.booking.status, "CANCELLED");
  assert.equal(await balanceOf(consumer), String(120 - COST + (COST - 1)), "10% penalty at 3 days");
  await ledgerMatchesBalances([consumer, provider.id]);
});

// --- previews change nothing ---
test("previewing never writes anything", async () => {
  const { consumer, provider, key } = await create({ startInMs: 10 * HOUR, ageMinutes: 60, accept: true });
  const snapshot = async () => JSON.stringify([
    (await owner.query("SELECT count(*) FROM tv.wallet_transactions")).rows[0].count,
    (await owner.query("SELECT count(*) FROM tv.audit_logs")).rows[0].count,
    (await owner.query("SELECT count(*) FROM tv.booking_status_history WHERE booking_id = $1", [key])).rows[0].count,
    await balanceOf(consumer), await balanceOf(provider.id),
  ]);
  const before = await snapshot();
  for (let i = 0; i < 5; i++) {
    assert.equal((await call("GET", `/api/bookings/${key}/cancellation`, consumer)).status, 200);
    assert.equal((await call("GET", `/api/bookings/${key}/cancellation`, provider.id)).status, 200);
  }
  assert.equal(await snapshot(), before);
});

// --- Wish Tree funded bookings ---
test("a booking paid from a wish returns the unpenalised part to the wish, never to a wallet", async () => {
  const wisher = await newUser(0);
  const donor = await newUser(120);
  const wish = (await owner.query("SELECT tv.wish($1, $2, 'cancel test', 'demo', 60) AS id", [wisher, category])).rows[0].id as string;
  await owner.query("SELECT tv.donate($1, $2, 60, gen_random_uuid())", [donor, wish]);
  const { consumer, provider, key } = await create({ startInMs: 10 * HOUR, ageMinutes: 60, accept: true, wishId: wish, consumer: wisher });
  assert.equal(await balanceOf(consumer), "0");

  const consumerView = await call("GET", `/api/bookings/${key}/cancellation`, consumer);
  assert.equal(consumerView.body.cancellation.refundTo, "WISH");
  const providerView = await call("GET", `/api/bookings/${key}/cancellation`, provider.id);
  assert.equal(providerView.body.cancellation.refundTo, null, "the provider must not learn the booking is wish-funded");

  const done = await call("POST", `/api/bookings/${key}/cancel`, consumer);
  assert.equal(done.status, 200);
  assert.equal(done.body.cancellation.penaltyMinutes, "11");
  assert.equal(await balanceOf(consumer), "0", "no wish money enters the owner's wallet");
  assert.equal(await balanceOf(provider.id), "11");
  const spent = (await owner.query("SELECT tv.spent($1) AS spent", [wish])).rows[0].spent;
  assert.equal(String(spent), "11", "only the provider's share counts against the wish; the rest is available again");
  await ledgerMatchesBalances([consumer, provider.id, donor]);
});

// --- permissions ---
test("the runtime role can run the preview function and still cannot cancel or settle directly", async () => {
  const api = new pg.Pool({ host: "127.0.0.1", port, database: "timeverse", user: "tv_runtime", password: process.env.TV_TEST_RUNTIME_PASSWORD, max: 1 });
  try {
    const executable = (await api.query(
      "SELECT proname FROM pg_proc WHERE pronamespace = 'tv'::regnamespace AND has_function_privilege(oid, 'EXECUTE')",
    )).rows.map((r) => r.proname as string);
    assert.ok(executable.includes("booking_cancellation"));
    for (const core of ["act", "settle", "book", "post", "gate"]) assert.ok(!executable.includes(core), core + " must stay private");
    const meta = (await owner.query(
      `SELECT prosecdef, provolatile, proconfig::text AS cfg,
              EXISTS (SELECT 1 FROM aclexplode(coalesce(proacl, acldefault('f', proowner))) a WHERE a.grantee = 0) AS public_execute
       FROM pg_proc WHERE pronamespace = 'tv'::regnamespace AND proname = 'booking_cancellation'`,
    )).rows[0];
    assert.equal(meta.prosecdef, true);
    assert.equal(meta.provolatile, "s");
    assert.ok(meta.cfg.includes("search_path=pg_catalog, tv, pg_temp"));
    assert.equal(meta.public_execute, false);
    await assert.rejects(api.query("SELECT * FROM tv.booking_cancellation(NULL, gen_random_uuid())"), (e: { message?: string }) => e.message === "unauthorized");
    await assert.rejects(api.query("SELECT tv.act($1, $2, 'cancel')", [randomUUID(), randomUUID()]), (e: { code?: string }) => e.code === "42501");
    await assert.rejects(api.query("SELECT * FROM tv.cancellation_policies"), (e: { code?: string }) => e.code === "42501");
  } finally {
    await api.end();
  }
});

// --- TV-31: the reason reaches the status history ---
test("a cancellation reason is saved in the history, trimmed, and only for the cancellation", async () => {
  const { consumer, provider, key } = await create({ startInMs: 10 * HOUR, ageMinutes: 60, accept: true });
  const done = await call("POST", `/api/bookings/${key}/cancel`, consumer, { reason: "  Family emergency  " });
  assert.equal(done.status, 200);
  const history = (await call("GET", `/api/bookings/${key}/history`, provider.id)).body.history;
  assert.deepEqual(history.map((h: { to: string }) => h.to), ["REQUESTED", "CONFIRMED", "CANCELLED"]);
  assert.deepEqual(history.map((h: { reason: string | null }) => h.reason), [null, null, "Family emergency"]);
  assert.deepEqual(history.map((h: { by: string }) => h.by), ["consumer", "provider", "consumer"]);
  const stored = (await owner.query("SELECT reason FROM tv.booking_status_history WHERE booking_id = $1 AND new_status = 'CANCELLED'", [key])).rows[0];
  assert.equal(stored.reason, "Family emergency");
});

test("cancelling without a reason, or with a blank one, saves no reason", async () => {
  for (const body of [undefined, {}, { reason: "" }, { reason: "   " }]) {
    const { consumer, key } = await create({ startInMs: 3 * 24 * HOUR });
    assert.equal((await call("POST", `/api/bookings/${key}/cancel`, consumer, body)).status, 200);
    const reasons = (await owner.query("SELECT reason FROM tv.booking_status_history WHERE booking_id = $1 AND new_status = 'CANCELLED'", [key])).rows;
    assert.deepEqual(reasons, [{ reason: null }]);
  }
});

test("the reason setting cannot leak into another status change in the same transaction", async () => {
  // cancel_booking clears tv.reason, and history() only reads it for CANCELLED rows.
  const { consumer, provider, key } = await create({ startInMs: 3 * 24 * HOUR });
  const client = await owner.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT tv.cancel_booking($1, $2, 'only here')", [consumer, key]);
    assert.equal((await client.query("SELECT current_setting('tv.reason', true) AS r")).rows[0].r, "");
    await client.query("COMMIT");
  } finally {
    client.release();
  }
  const other = await create({ startInMs: 3 * 24 * HOUR });
  assert.equal((await call("POST", `/api/bookings/${other.key}/reject`, other.provider.id)).status, 200);
  const rows = (await owner.query("SELECT reason FROM tv.booking_status_history WHERE booking_id = $1", [other.key])).rows;
  assert.ok(rows.every((r) => r.reason === null));
  void provider;
});

test("a stranger or a disabled account cannot cancel with a reason and nothing is saved", async () => {
  const { consumer, key } = await create({ startInMs: 3 * 24 * HOUR });
  const stranger = await newUser();
  assert.equal((await call("POST", `/api/bookings/${key}/cancel`, stranger, { reason: "hack" })).status, 404);
  await owner.query("UPDATE tv.users SET is_active = false WHERE id = $1", [consumer]);
  assert.equal((await call("POST", `/api/bookings/${key}/cancel`, consumer, { reason: "x" })).status, 403);
  const rows = (await owner.query("SELECT 1 FROM tv.booking_status_history WHERE booking_id = $1 AND reason IS NOT NULL", [key])).rows;
  assert.deepEqual(rows, []);
});
