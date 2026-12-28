// Booking module (TV-23, TV-25, and the list/details part of TV-65), through the real routes,
// controller, service, repository and database functions.
//
// This test WRITES data, so it refuses the shared development database (port 5433).
// Use a throw-away PostgreSQL 17 instance with every migration applied (same setup as
// runtimeAccess.test.ts), then:
//   TV_TEST_PORT=5434 TV_TEST_OWNER_PASSWORD=ownerpw TV_TEST_RUNTIME_PASSWORD=runtimepw \
//     node --test tests/booking.test.ts
//
// TV-24 (resending a request) is covered by migration 018_idempotent_request_booking.sql:
// the same Idempotency-Key with the same details returns the original booking.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test, after } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import type { AddressInfo } from "node:net";
import express from "express";
import jwt from "jsonwebtoken";
import pg from "pg";
import { disabledCode, enableTwoFactor } from "./twoFactorFixture.ts";

const port = Number(process.env.TV_TEST_PORT);
if (!port || port === 5433) {
  throw new Error("Set TV_TEST_PORT to an isolated instance. 5433 is the shared development database.");
}
const SECRET = "booking-test-secret";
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
async function call(method: string, path: string, userId?: string, body?: unknown, headers: Record<string, string> = {}) {
  const auth: Record<string, string> = userId ? { authorization: "Bearer " + tokenFor(userId) } : {};
  const json: Record<string, string> = body === undefined ? {} : { "content-type": "application/json" };
  const response = await fetch(base + path, {
    method,
    headers: { ...auth, ...json, ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, text, body: text ? JSON.parse(text) : null };
}
const keyed = (key: string = randomUUID()) => ({ "idempotency-key": key });
const startIn = (days: number, hours = 0) => new Date(Date.now() + days * 86_400_000 + hours * 3_600_000).toISOString();

const category = randomUUID();
await owner.query("INSERT INTO tv.categories(id, name) VALUES ($1, $2)", [category, "Booking " + category]);

async function newUser(credit = 0) {
  const id = randomUUID();
  await owner.query("INSERT INTO tv.users(id, email, password_hash) VALUES ($1, $2, '$argon2id$fixture')", [id, id + "@test"]);
  await enableTwoFactor(owner, id);
  await owner.query("INSERT INTO tv.wallets(user_id) VALUES ($1)", [id]);
  if (credit) await owner.query("SELECT tv.post($1, $2, 'INITIAL_CREDIT', gen_random_uuid())", [id, credit]);
  return id;
}
/** A provider with a 60-day availability slot and one 30-minute service. */
async function newProvider(cost = 50) {
  const id = await newUser();
  await owner.query("INSERT INTO tv.availability_slots(provider_id, start_at, end_at) VALUES ($1, now(), now() + interval '60 days')", [id]);
  const service = randomUUID();
  await owner.query(
    "INSERT INTO tv.services(id, provider_id, category_id, title, description, duration_minutes, cost_minutes) VALUES ($1,$2,$3,'lesson','demo',30,$4)",
    [service, id, category, cost],
  );
  return { id, service };
}
const credit120 = () => newUser(120);
const balanceOf = async (user: string) =>
  (await owner.query("SELECT balance_minutes FROM tv.wallets WHERE user_id = $1", [user])).rows[0].balance_minutes as string;
const bookingsOf = async (consumer: string) =>
  Number((await owner.query("SELECT count(*) FROM tv.bookings WHERE consumer_id = $1", [consumer])).rows[0].count);
const countFor = async (table: string, booking: string) =>
  Number((await owner.query(`SELECT count(*) FROM tv.${table} WHERE booking_id = $1`, [booking])).rows[0].count);
/** Rows a single request leaves behind: the booking, its escrow reservation, its wallet debit. */
const footprint = async (booking: string) => ({
  bookings: Number((await owner.query("SELECT count(*) FROM tv.bookings WHERE id = $1", [booking])).rows[0].count),
  escrowReservations: await countFor("credit_reservations", booking),
  walletDebits: Number((await owner.query(
    "SELECT count(*) FROM tv.wallet_transactions WHERE booking_id = $1 AND type = 'RESERVATION'", [booking])).rows[0].count),
});
const request = (consumer: string, provider: { id: string; service: string }, startAt: string, key = randomUUID(), extra: object = {}) =>
  call("POST", "/api/bookings", consumer, { serviceId: provider.service, providerId: provider.id, startAt, ...extra }, keyed(key));

async function ledgerMatchesBalances(users: string[]) {
  const { rows } = await owner.query(
    `SELECT w.user_id FROM tv.wallets w WHERE w.user_id = ANY($1)
     AND w.balance_minutes <> (SELECT coalesce(sum(amount_minutes), 0) FROM tv.wallet_transactions WHERE wallet_id = w.id)`,
    [users],
  );
  assert.deepEqual(rows, []);
}

// --- TV-23: request a booking ---
test("a valid request creates a REQUESTED booking and holds its cost", async () => {
  const consumer = await credit120();
  const provider = await newProvider(50);
  const key = randomUUID();
  const start = startIn(3);
  const { status, body } = await request(consumer, provider, start, key);

  assert.equal(status, 201);
  const booking = body.booking;
  assert.equal(booking.id, key);
  assert.equal(booking.status, "REQUESTED");
  assert.equal(booking.costMinutes, "50");
  assert.equal(booking.yourRole, "consumer");
  assert.equal(booking.consumerId, consumer);
  assert.equal(booking.providerId, provider.id);
  assert.equal(Date.parse(booking.startAt), Date.parse(start));
  assert.equal(Date.parse(booking.endAt) - Date.parse(booking.startAt), 30 * 60_000); // duration comes from the service
  const created = Date.parse(booking.createdAt);
  assert.equal(Date.parse(booking.acceptanceDeadline), Math.min(Date.parse(start), created + 12 * 3_600_000));

  assert.equal(await balanceOf(consumer), "70");
  const hold = (await owner.query("SELECT status, amount_minutes FROM tv.credit_reservations WHERE booking_id = $1", [key])).rows;
  assert.deepEqual(hold, [{ status: "RESERVED", amount_minutes: "50" }]);
  const ledger = (await owner.query("SELECT type, amount_minutes FROM tv.wallet_transactions WHERE booking_id = $1", [key])).rows;
  assert.deepEqual(ledger, [{ type: "RESERVATION", amount_minutes: "-50" }]);
  await ledgerMatchesBalances([consumer]);
});

test("values the server decides are never taken from the client", async () => {
  const consumer = await credit120();
  const provider = await newProvider(50);
  for (const field of [{ costMinutes: 1 }, { endAt: startIn(3, 1) }, { status: "CONFIRMED" }, { consumerId: randomUUID() }, { acceptanceDeadline: startIn(1) }]) {
    const { status, body } = await request(consumer, provider, startIn(3), randomUUID(), field);
    assert.equal(status, 400, JSON.stringify(field));
    assert.equal(body.code, "VALIDATION_ERROR");
  }
  assert.equal(await bookingsOf(consumer), 0);
  assert.equal(await balanceOf(consumer), "120");
});

test("invalid request data is rejected with 400 and nothing is charged", async () => {
  const consumer = await credit120();
  const provider = await newProvider();
  const valid = { serviceId: provider.service, providerId: provider.id, startAt: startIn(3) };
  const send = (body: unknown, headers: Record<string, string> = keyed()) => call("POST", "/api/bookings", consumer, body, headers);

  assert.equal((await send(valid, {})).status, 400); // no Idempotency-Key
  assert.equal((await send(valid, keyed("not-a-uuid"))).status, 400);
  assert.equal((await call("POST", "/api/bookings", consumer, undefined, keyed())).status, 400); // no body
  for (const bad of [
    {}, { ...valid, serviceId: "x" }, { ...valid, providerId: undefined }, { ...valid, startAt: "tomorrow" },
    { ...valid, startAt: "2030-01-01T10:00:00" }, // no UTC offset
    { ...valid, startAt: 1_900_000_000_000 }, { ...valid, wishId: "x" }, { ...valid, extra: 1 }, [],
  ]) {
    const { status, body } = await send(bad);
    assert.equal(status, 400, JSON.stringify(bad));
    assert.equal(body.code, "VALIDATION_ERROR");
  }
  assert.equal(await bookingsOf(consumer), 0);
  assert.equal(await balanceOf(consumer), "120");
});

test("past dates, unknown services and a wrong provider return 422", async () => {
  const consumer = await credit120();
  const provider = await newProvider();
  const other = await newProvider();
  for (const attempt of [
    request(consumer, provider, startIn(-1)),
    request(consumer, { id: provider.id, service: randomUUID() }, startIn(3)),
    request(consumer, { id: other.id, service: provider.service }, startIn(3)),
  ]) {
    const { status, body } = await attempt;
    assert.equal(status, 422);
    assert.equal(body.code, "SERVICE_UNAVAILABLE");
  }
  assert.equal(await balanceOf(consumer), "120");
});

test("a time outside the provider's availability returns 409 and charges nothing", async () => {
  const consumer = await credit120();
  const provider = await newProvider();
  const { status, body } = await request(consumer, provider, startIn(90)); // slot ends after 60 days
  assert.equal(status, 409);
  assert.equal(body.code, "PROVIDER_UNAVAILABLE");
  assert.equal(await balanceOf(consumer), "120");
});

test("users cannot book their own service", async () => {
  const provider = await newProvider();
  await owner.query("SELECT tv.post($1, 120, 'INITIAL_CREDIT', gen_random_uuid())", [provider.id]);
  const { status, body } = await request(provider.id, provider, startIn(3));
  assert.equal(status, 422);
  assert.equal(body.code, "OWN_SERVICE");
  assert.equal(await balanceOf(provider.id), "120");
});

test("overlapping bookings are rejected, including across roles", async () => {
  const first = await credit120();
  const second = await credit120();
  const provider = await newProvider(10);
  assert.equal((await request(first, provider, startIn(3))).status, 201);

  const sameTime = await request(second, provider, startIn(3));
  assert.equal(sameTime.status, 409);
  assert.equal(sameTime.body.code, "BOOKING_OVERLAP");
  assert.equal(await balanceOf(second), "120");

  // Someone busy as a consumer cannot be booked as a provider at the same time.
  const busy = await credit120();
  assert.equal((await request(busy, provider, startIn(5))).status, 201);
  const busyProvider = { id: busy, service: randomUUID() };
  await owner.query("INSERT INTO tv.availability_slots(provider_id, start_at, end_at) VALUES ($1, now(), now() + interval '60 days')", [busy]);
  await owner.query(
    "INSERT INTO tv.services(id, provider_id, category_id, title, description, duration_minutes, cost_minutes) VALUES ($1,$2,$3,'t','d',30,10)",
    [busyProvider.service, busy, category],
  );
  const asProvider = await request(second, busyProvider, startIn(5));
  assert.equal(asProvider.status, 409);
  assert.equal(asProvider.body.code, "BOOKING_OVERLAP");
});

test("not enough credit returns 409 and creates nothing", async () => {
  const consumer = await credit120();
  const provider = await newProvider(130);
  const { status, body } = await request(consumer, provider, startIn(3));
  assert.equal(status, 409);
  assert.equal(body.code, "INSUFFICIENT_CREDIT");
  assert.equal(await bookingsOf(consumer), 0);
  assert.equal(await balanceOf(consumer), "120");
});

test("two simultaneous requests cannot spend the same credit twice", async () => {
  const consumer = await credit120();
  const providerA = await newProvider(100);
  const providerB = await newProvider(100);
  const results = await Promise.all([
    request(consumer, providerA, startIn(3)),
    request(consumer, providerB, startIn(4)),
  ]);
  assert.deepEqual(results.map((r) => r.status).sort(), [201, 409]);
  assert.equal(results.find((r) => r.status === 409)!.body.code, "INSUFFICIENT_CREDIT");
  assert.equal(await bookingsOf(consumer), 1);
  assert.equal(await balanceOf(consumer), "20");
  await ledgerMatchesBalances([consumer]);
});

// --- TV-24: resending a request ---
test("resending a request never creates a second booking or a second charge", async () => {
  const consumer = await credit120();
  const provider = await newProvider(50);
  const key = randomUUID();
  const start = startIn(3);
  assert.equal((await request(consumer, provider, start, key)).status, 201);

  const retry = await request(consumer, provider, start, key);
  assert.equal(retry.status, 201); // the original booking is returned
  assert.equal(retry.body.booking.id, key);
  assert.equal(retry.body.booking.status, "REQUESTED");
  assert.deepEqual(await footprint(key), { bookings: 1, escrowReservations: 1, walletDebits: 1 });
  assert.equal(await balanceOf(consumer), "70");
});

test("identical requests arriving together are held once", async () => {
  const consumer = await credit120();
  const provider = await newProvider(50);
  const key = randomUUID();
  const start = startIn(3);
  const results = await Promise.all([1, 2, 3, 4].map(() => request(consumer, provider, start, key)));
  assert.ok(results.every((r) => r.status === 201 && r.body.booking.id === key));
  assert.equal(await bookingsOf(consumer), 1);
  assert.deepEqual(await footprint(key), { bookings: 1, escrowReservations: 1, walletDebits: 1 });
  assert.equal(await balanceOf(consumer), "70"); // charged exactly once
  await ledgerMatchesBalances([consumer]);
});

test("two users racing for one request ID: one booking, one charge, the other refused", async () => {
  const first = await credit120();
  const second = await credit120();
  const provider = await newProvider(50);
  const key = randomUUID();
  const start = startIn(3);
  const results = await Promise.all([first, second, first, second].map((user) => request(user, provider, start, key)));
  const winner = results[0]!.status === 201 ? first : second;
  const loser = winner === first ? second : first;
  for (const [index, user] of [first, second, first, second].entries()) {
    const result = results[index]!;
    if (user === winner) assert.equal(result.status, 201);
    else {
      assert.equal(result.status, 409);
      assert.equal(result.body.code, "REQUEST_ID_REUSED");
    }
  }
  assert.deepEqual(await footprint(key), { bookings: 1, escrowReservations: 1, walletDebits: 1 });
  assert.equal(await balanceOf(winner), "70");
  assert.equal(await balanceOf(loser), "120");
});

test("a disabled account cannot replay a request", async () => {
  const consumer = await credit120();
  const provider = await newProvider(50);
  const key = randomUUID();
  const start = startIn(3);
  assert.equal((await request(consumer, provider, start, key)).status, 201);
  await owner.query("UPDATE tv.users SET is_active = false WHERE id = $1", [consumer]);
  const retry = await request(consumer, provider, start, key);
  assert.equal(retry.status, 403);
  assert.equal(retry.body.code, await disabledCode(owner));
  assert.ok(!retry.text.includes(key), "the booking must not be returned");
  assert.deepEqual(await footprint(key), { bookings: 1, escrowReservations: 1, walletDebits: 1 });
});

test("reusing a request ID with other details or by another user is rejected", async () => {
  const consumer = await credit120();
  const stranger = await credit120();
  const provider = await newProvider(50);
  const key = randomUUID();
  assert.equal((await request(consumer, provider, startIn(3), key)).status, 201);

  const otherDetails = await request(consumer, provider, startIn(3, 5), key);
  const otherUser = await request(stranger, provider, startIn(9), key);
  for (const rejected of [otherDetails, otherUser]) {
    assert.equal(rejected.status, 409);
    assert.equal(rejected.body.code, "REQUEST_ID_REUSED");
    assert.ok(!rejected.text.includes(consumer), "the booking must not be shown");
  }
  assert.equal(await balanceOf(stranger), "120");
  assert.equal(await bookingsOf(consumer), 1);
});

test("a real overlap with a new request ID is still rejected", async () => {
  const consumer = await credit120();
  const provider = await newProvider(50);
  assert.equal((await request(consumer, provider, startIn(3))).status, 201);
  const { status, body } = await request(consumer, provider, startIn(3));
  assert.equal(status, 409);
  assert.equal(body.code, "BOOKING_OVERLAP");
});

// --- listing and details ---
test("consumers and providers each see the booking with their own role", async () => {
  const consumer = await credit120();
  const provider = await newProvider(10);
  const key = randomUUID();
  await request(consumer, provider, startIn(3), key);

  const asConsumer = await call("GET", "/api/bookings", consumer);
  assert.equal(asConsumer.status, 200);
  assert.deepEqual(asConsumer.body.bookings.map((b: { id: string; yourRole: string }) => [b.id, b.yourRole]), [[key, "consumer"]]);
  assert.deepEqual(asConsumer.body.pagination, { limit: 20, offset: 0, hasMore: false });

  const asProvider = await call("GET", "/api/bookings", provider.id);
  assert.deepEqual(asProvider.body.bookings.map((b: { id: string; yourRole: string }) => [b.id, b.yourRole]), [[key, "provider"]]);

  assert.equal((await call("GET", "/api/bookings?role=consumer", provider.id)).body.bookings.length, 0);
  assert.equal((await call("GET", "/api/bookings?role=provider", provider.id)).body.bookings.length, 1);
  assert.equal((await call("GET", "/api/bookings?status=CONFIRMED", consumer)).body.bookings.length, 0);
  assert.equal((await call("GET", "/api/bookings?status=REQUESTED", consumer)).body.bookings.length, 1);
  assert.equal((await call("GET", "/api/bookings", await credit120())).body.bookings.length, 0);
});

test("the list is paged newest first without gaps or repeats", async () => {
  const consumer = await credit120();
  const provider = await newProvider(10);
  const keys: string[] = [];
  for (let day = 3; day < 8; day++) {
    const key = randomUUID();
    assert.equal((await request(consumer, provider, startIn(day), key)).status, 201);
    keys.unshift(key); // newest first
  }
  const collected: string[] = [];
  for (let offset = 0; offset < 6; offset += 2) {
    const { body } = await call("GET", `/api/bookings?limit=2&offset=${offset}`, consumer);
    collected.push(...body.bookings.map((b: { id: string }) => b.id));
    assert.equal(body.pagination.hasMore, offset + 2 < 5);
  }
  assert.deepEqual(collected, keys);
});

test("invalid list parameters return 400", async () => {
  const user = await credit120();
  for (const query of ["limit=0", "limit=101", "offset=-1", "limit=abc", "role=admin", "status=DONE", "userId=" + randomUUID(), "role=consumer&role=provider"]) {
    const { status, body } = await call("GET", "/api/bookings?" + query, user);
    assert.equal(status, 400, query);
    assert.equal(body.code, "VALIDATION_ERROR");
  }
});

test("only the two participants can view a booking", async () => {
  const consumer = await credit120();
  const provider = await newProvider(10);
  const stranger = await credit120();
  const key = randomUUID();
  await request(consumer, provider, startIn(3), key);

  assert.equal((await call("GET", "/api/bookings/" + key, consumer)).status, 200);
  assert.equal((await call("GET", "/api/bookings/" + key, provider.id)).status, 200);

  const hidden = await call("GET", "/api/bookings/" + key, stranger);
  const missing = await call("GET", "/api/bookings/" + randomUUID(), stranger);
  assert.equal(hidden.status, 404);
  assert.equal(hidden.body.code, "BOOKING_NOT_FOUND");
  assert.deepEqual(hidden.body, missing.body); // a stranger cannot tell the two apart
  assert.equal((await call("GET", "/api/bookings/not-a-uuid", consumer)).status, 400);
});

// --- TV-25: accept or reject ---
test("only the provider can respond, and a booking can be answered once", async () => {
  const consumer = await credit120();
  const provider = await newProvider(10);
  const stranger = await credit120();
  const key = randomUUID();
  await request(consumer, provider, startIn(3), key);

  const byConsumer = await call("POST", `/api/bookings/${key}/accept`, consumer);
  assert.equal(byConsumer.status, 409);
  assert.equal(byConsumer.body.code, "BOOKING_NOT_PENDING");
  const byStranger = await call("POST", `/api/bookings/${key}/accept`, stranger);
  assert.equal(byStranger.status, 404);
  assert.equal(byStranger.body.code, "BOOKING_NOT_FOUND");
  assert.equal((await call("POST", `/api/bookings/${randomUUID()}/accept`, provider.id)).status, 404);
  assert.equal((await call("POST", `/api/bookings/${key}/reject`, consumer)).status, 409);
  assert.equal((await call("GET", "/api/bookings/" + key, consumer)).body.booking.status, "REQUESTED");

  const accepted = await call("POST", `/api/bookings/${key}/accept`, provider.id);
  assert.equal(accepted.status, 200);
  assert.equal(accepted.body.booking.status, "CONFIRMED");
  assert.equal(accepted.body.booking.yourRole, "provider");
  // Accepting opens the booking's conversation for Tarek's Messages module (a database trigger does it).
  assert.equal((await owner.query("SELECT count(*) FROM tv.conversations WHERE booking_id = $1", [key])).rows[0].count, "1");

  for (const again of ["accept", "reject"]) {
    const repeated = await call("POST", `/api/bookings/${key}/${again}`, provider.id);
    assert.equal(repeated.status, 409);
    assert.equal(repeated.body.code, "BOOKING_NOT_PENDING");
  }
  assert.equal((await call("GET", "/api/bookings/" + key, consumer)).body.booking.status, "CONFIRMED");
  assert.equal(await balanceOf(consumer), "110"); // the hold stays until the session is settled
});

test("rejecting returns the full hold to the consumer", async () => {
  const consumer = await credit120();
  const provider = await newProvider(50);
  const key = randomUUID();
  await request(consumer, provider, startIn(3), key);
  assert.equal(await balanceOf(consumer), "70");

  const rejected = await call("POST", `/api/bookings/${key}/reject`, provider.id);
  assert.equal(rejected.status, 200);
  assert.equal(rejected.body.booking.status, "REJECTED");
  assert.equal(await balanceOf(consumer), "120");
  const hold = (await owner.query("SELECT status, refunded_minutes FROM tv.credit_reservations WHERE booking_id = $1", [key])).rows;
  assert.deepEqual(hold, [{ status: "REFUNDED", refunded_minutes: "50" }]);
  assert.equal((await call("POST", `/api/bookings/${key}/accept`, provider.id)).status, 409);
  await ledgerMatchesBalances([consumer, provider.id]);

  // The freed time can be booked again.
  assert.equal((await request(consumer, provider, startIn(3))).status, 201);
});

test("a response after the booking's start is a conflict", async () => {
  const consumer = await credit120();
  const provider = await newProvider(10);
  const key = randomUUID();
  assert.equal((await request(consumer, provider, new Date(Date.now() + 2_000).toISOString(), key)).status, 201);
  await sleep(2_500);
  for (const action of ["accept", "reject"]) {
    const late = await call("POST", `/api/bookings/${key}/${action}`, provider.id);
    assert.equal(late.status, 409);
    assert.equal(late.body.code, "BOOKING_NOT_PENDING");
  }
  assert.equal((await owner.query("SELECT status FROM tv.bookings WHERE id = $1", [key])).rows[0].status, "REQUESTED");
});

// --- security ---
test("every booking route requires a valid token", async () => {
  const id = randomUUID();
  for (const [method, path] of [["POST", "/api/bookings"], ["GET", "/api/bookings"], ["GET", "/api/bookings/" + id], ["POST", `/api/bookings/${id}/accept`], ["POST", `/api/bookings/${id}/reject`]]) {
    assert.equal((await call(method!, path!)).status, 401, method + " " + path);
    assert.equal((await call(method!, path!, undefined, undefined, { authorization: "Bearer nope" })).status, 401);
  }
});

test("a disabled account is refused on every booking route", async () => {
  const consumer = await credit120();
  const provider = await newProvider(10);
  const key = randomUUID();
  await request(consumer, provider, startIn(3), key);
  await owner.query("UPDATE tv.users SET is_active = false WHERE id = ANY($1)", [[consumer, provider.id]]);
  const attempts = [
    request(consumer, await newProvider(), startIn(4)),
    call("GET", "/api/bookings", consumer),
    call("GET", "/api/bookings/" + key, consumer),
    call("POST", `/api/bookings/${key}/accept`, provider.id),
  ];
  for (const { status, body } of await Promise.all(attempts)) {
    assert.equal(status, 403);
    assert.equal(body.code, await disabledCode(owner));
  }
});

test("the acting user is never taken from the request", async () => {
  const consumer = await credit120();
  const provider = await newProvider(10);
  const impostor = await credit120();
  const spoofed = await call("POST", "/api/bookings", impostor,
    { serviceId: provider.service, providerId: provider.id, startAt: startIn(3), consumerId: consumer }, keyed());
  assert.equal(spoofed.status, 400);
  const header = await call("POST", "/api/bookings", impostor,
    { serviceId: provider.service, providerId: provider.id, startAt: startIn(3) }, { ...keyed(), "x-user-id": consumer });
  assert.equal(header.status, 201);
  assert.equal(header.body.booking.consumerId, impostor);
  assert.equal(await bookingsOf(consumer), 0);
});

test("an unexpected database error becomes a safe 500", async () => {
  const user = await credit120();
  await owner.query("REVOKE EXECUTE ON FUNCTION tv.booking_list(uuid, text, tv.booking_status, integer, integer) FROM tv_runtime");
  try {
    const { status, text, body } = await call("GET", "/api/bookings", user);
    assert.equal(status, 500);
    assert.ok(!/permission|booking_list|tv\.|function/i.test(text), text);
    assert.equal(body.code, "INTERNAL_SERVER_ERROR");
  } finally {
    await owner.query("GRANT EXECUTE ON FUNCTION tv.booking_list(uuid, text, tv.booking_status, integer, integer) TO tv_runtime");
  }
  assert.equal((await call("GET", "/api/bookings", user)).status, 200);
});

test("the runtime role gets the two read functions and still no table or core access", async () => {
  const api = new pg.Pool({ host: "127.0.0.1", port, database: "timeverse", user: "tv_runtime", password: process.env.TV_TEST_RUNTIME_PASSWORD, max: 1 });
  try {
    const names = ["booking_list", "booking_details", "request_booking", "act_on_booking"];
    const executable = (await api.query(
      "SELECT proname FROM pg_proc WHERE pronamespace = 'tv'::regnamespace AND has_function_privilege(oid, 'EXECUTE')",
    )).rows.map((r) => r.proname as string);
    for (const name of names) assert.ok(executable.includes(name), name);
    for (const core of ["book", "act", "post", "settle", "gate", "audit", "sweep", "tick"]) assert.ok(!executable.includes(core), core + " must stay private");

    const meta = (await owner.query(
      `SELECT proname, prosecdef, provolatile, proconfig::text AS cfg,
              EXISTS (SELECT 1 FROM aclexplode(coalesce(proacl, acldefault('f', proowner))) a WHERE a.grantee = 0) AS public_execute
       FROM pg_proc WHERE pronamespace = 'tv'::regnamespace AND proname IN ('booking_list','booking_details')`,
    )).rows;
    assert.equal(meta.length, 2);
    for (const fn of meta) {
      assert.equal(fn.prosecdef, true);
      assert.equal(fn.provolatile, "s");
      assert.ok(fn.cfg.includes("search_path=pg_catalog, tv, pg_temp"));
      assert.equal(fn.public_execute, false);
    }
    for (const sql of ["SELECT * FROM tv.bookings", "SELECT * FROM tv.credit_reservations", "SELECT * FROM tv.wallets", "UPDATE tv.bookings SET status = 'CONFIRMED'"]) {
      await assert.rejects(api.query(sql), (e: { code?: string }) => e.code === "42501", sql);
    }
    await assert.rejects(api.query("SELECT * FROM tv.booking_list(NULL, NULL, NULL, 10, 0)"), (e: { message?: string }) => e.message === "unauthorized");
    await assert.rejects(api.query("SELECT * FROM tv.booking_details(NULL, gen_random_uuid())"), (e: { message?: string }) => e.message === "unauthorized");
    await assert.rejects(api.query("SELECT * FROM tv.act_on_booking(gen_random_uuid(), gen_random_uuid(), 'tick')"), (e: { message?: string }) => e.message === "command");
  } finally {
    await api.end();
  }
});

// --- Wish Tree compatibility ---
test("a funded wish can pay for a booking, with no wallet debit", async () => {
  const wisher = await newUser();
  const donor = await credit120();
  const provider = await newProvider(30);
  const wishId = (await owner.query("SELECT tv.wish($1, $2, 'Learn', 'details', 60) AS id", [wisher, category])).rows[0].id;
  await owner.query("SELECT tv.donate($1, $2, 60, gen_random_uuid())", [donor, wishId]);

  const key = randomUUID();
  const made = await request(wisher, provider, startIn(3), key, { wishId });
  assert.equal(made.status, 201);
  assert.equal(made.body.booking.wishId, wishId);
  assert.equal(await balanceOf(wisher), "0"); // paid from the wish, not the wallet
  assert.equal((await owner.query("SELECT status FROM tv.wish_requests WHERE id = $1", [wishId])).rows[0].status, "IN_USE");
  assert.equal((await owner.query("SELECT count(*) FROM tv.wallet_transactions WHERE booking_id = $1", [key])).rows[0].count, "0");

  // The provider does not see the consumer's wish.
  assert.equal((await call("GET", "/api/bookings/" + key, provider.id)).body.booking.wishId, null);

  const rejected = await call("POST", `/api/bookings/${key}/reject`, provider.id);
  assert.equal(rejected.status, 200);
  assert.equal(await balanceOf(wisher), "0"); // a wish hold goes back to the wish, not the wallet
  await ledgerMatchesBalances([wisher, donor]);
});

test("a wish that cannot pay is refused, and another user's wish cannot be used", async () => {
  const wisher = await newUser();
  const thief = await credit120();
  const provider = await newProvider(30);
  const wishId = (await owner.query("SELECT tv.wish($1, $2, 'Learn', 'details', 60) AS id", [wisher, category])).rows[0].id;

  const unfunded = await request(wisher, provider, startIn(3), randomUUID(), { wishId });
  assert.equal(unfunded.status, 409);
  assert.equal(unfunded.body.code, "WISH_UNAVAILABLE");

  const donor = await credit120();
  await owner.query("SELECT tv.donate($1, $2, 60, gen_random_uuid())", [donor, wishId]);
  const stolen = await request(thief, provider, startIn(4), randomUUID(), { wishId });
  assert.equal(stolen.status, 409);
  assert.equal(stolen.body.code, "WISH_UNAVAILABLE");
  assert.equal(await balanceOf(thief), "120");
});

test("wallet and escrow stay consistent after a mix of operations", async () => {
  const consumer = await credit120();
  const provider = await newProvider(20);
  const keys = [randomUUID(), randomUUID(), randomUUID()];
  for (const [i, key] of keys.entries()) await request(consumer, provider, startIn(3 + i), key);
  await call("POST", `/api/bookings/${keys[0]}/accept`, provider.id);
  await call("POST", `/api/bookings/${keys[1]}/reject`, provider.id);

  const held = (await owner.query(
    "SELECT coalesce(sum(amount_minutes), 0) AS held FROM tv.credit_reservations WHERE booking_id = ANY($1) AND status IN ('RESERVED','FROZEN')", [keys])).rows[0].held;
  assert.equal(held, "40"); // bookings 0 and 2 still hold 20 each
  assert.equal(await balanceOf(consumer), String(120 - 40));
  await ledgerMatchesBalances([consumer, provider.id]);
});
