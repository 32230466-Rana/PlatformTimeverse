// TV-18: what the API role (tv_runtime) can and cannot do.
//
// This test WRITES data, so it refuses to run against the shared development database
// (port 5433). Use a throw-away PostgreSQL 17 instance with every migration applied:
//   docker run -d --name tv-test -e POSTGRES_USER=tv_owner -e POSTGRES_PASSWORD=ownerpw \
//     -e POSTGRES_DB=timeverse -p 127.0.0.1:5434:5432 postgres:17
//   (from backend/, with DATABASE_URL=postgresql://tv_runtime:runtimepw@127.0.0.1:5434/timeverse
//    and POSTGRES_PASSWORD=ownerpw set in the shell, not in .env)
//   TV_ISOLATED_PORT=5434 node migrate.mjs
//   TV_TEST_PORT=5434 TV_TEST_OWNER_PASSWORD=ownerpw TV_TEST_RUNTIME_PASSWORD=runtimepw \
//     node --test tests/runtimeAccess.test.ts
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { AddressInfo } from "node:net";
import express from "express";
import pg from "pg";
import { enableTwoFactor } from "./twoFactorFixture.ts";
import { HttpError } from "../errors/HttpError.ts";
import { getBusinessMessage } from "../errors/pgError.ts";
import { errorMiddleware, notFoundMiddleware } from "../middleware/errorMiddleware.ts";

const port = Number(process.env.TV_TEST_PORT);
if (!port || port === 5433) {
  throw new Error("Set TV_TEST_PORT to an isolated instance. 5433 is the shared development database.");
}
const connect = (user: string, password: string | undefined) =>
  new pg.Pool({ host: "127.0.0.1", port, database: "timeverse", user, password, max: 4, options: "-c search_path=pg_catalog,tv" });
const owner = connect("tv_owner", process.env.TV_TEST_OWNER_PASSWORD);
const api = connect("tv_runtime", process.env.TV_TEST_RUNTIME_PASSWORD);

const WRAPPERS = ["request_booking", "act_on_booking", "create_wish", "donate_to_wish", "cancel_wish"];
const AUTH_FUNCTIONS = ["login_user", "create_session", "refresh_session", "logout_session"];

// --- fixtures (created through the owner connection; every test uses fresh ids) ---
const category = randomUUID();
await owner.query("INSERT INTO tv.categories(id, name) VALUES ($1, $2)", [category, "Math " + category]);

// The welcome credit is the only INITIAL_CREDIT the ledger accepts: exactly 120 minutes, once.
const WELCOME_CREDIT = 120;

async function newUser(welcomeCredit = false) {
  const id = randomUUID();
  await owner.query("INSERT INTO tv.users(id, email, password_hash) VALUES ($1, $2, '$argon2id$fixture')", [id, id + "@test"]);
  await enableTwoFactor(owner, id);
  await owner.query("INSERT INTO tv.wallets(user_id) VALUES ($1)", [id]);
  if (welcomeCredit) await owner.query("SELECT tv.post($1, $2, 'INITIAL_CREDIT', gen_random_uuid())", [id, WELCOME_CREDIT]);
  return id;
}
async function newService(provider: string, cost: number) {
  const id = randomUUID();
  await owner.query(
    "INSERT INTO tv.services(id, provider_id, category_id, title, description, duration_minutes, cost_minutes) VALUES ($1,$2,$3,'lesson','demo',30,$4)",
    [id, provider, category, cost],
  );
  return id;
}
async function newProvider(cost = 60) {
  const id = await newUser();
  await owner.query("INSERT INTO tv.availability_slots(provider_id, start_at, end_at) VALUES ($1, now(), now() + interval '20 days')", [id]);
  return { id, service: await newService(id, cost) };
}
const inDays = (days: number) => new Date(Date.now() + days * 86_400_000);
const balance = async (user: string) =>
  Number((await owner.query("SELECT balance_minutes FROM tv.wallets WHERE user_id = $1", [user])).rows[0].balance_minutes);
const book = (consumer: string | null, service: string, provider: string, days: number, key = randomUUID()) =>
  api.query("SELECT tv.request_booking($1, $2, $3, $4, $5)", [consumer, service, provider, inDays(days), key]);

/** Expects a PostgreSQL error: a SQLSTATE code, or the P0001 rule name. */
const denied = (promise: Promise<unknown>, expected: string) =>
  assert.rejects(promise, (error: { code?: string; message?: string }) => error.code === expected || (error.code === "P0001" && error.message === expected));

async function ledgerMatchesBalances(users: string[]) {
  const { rows } = await owner.query(
    `SELECT w.user_id FROM tv.wallets w WHERE w.user_id = ANY($1)
     AND w.balance_minutes <> (SELECT coalesce(sum(amount_minutes), 0) FROM tv.wallet_transactions WHERE wallet_id = w.id)`,
    [users],
  );
  assert.deepEqual(rows, []);
}

// Core functions that must never be reachable from the API, whatever teammates add later.
const INTERNAL_FUNCTIONS = [
  "book", "act", "wish", "donate", "sweep", "post", "settle", "spent", "gate", "audit", "require",
  // register_user is the one core function the API role may call (migration 044): the register route needs it.
  "consume", "rotate", "revoke_sessions", "reclassify", "disable_user",
  "review", "chat", "inbox_for", "category_activity", "evidence_key", "stamp", "deny", "seal", "history",
];

test("the API role can execute the five wrappers and none of the core functions", async () => {
  const { rows } = await api.query(
    "SELECT p.proname FROM pg_proc p WHERE p.pronamespace = 'tv'::regnamespace AND has_function_privilege(p.oid, 'EXECUTE')",
  );
  const executable = rows.map((r) => r.proname as string);
  for (const name of WRAPPERS) assert.ok(executable.includes(name), name + " should be executable");
  for (const name of INTERNAL_FUNCTIONS) assert.ok(!executable.includes(name), name + " must stay private");
  for (const name of AUTH_FUNCTIONS) assert.ok(executable.includes(name), name + " must keep working");
});

test("the API role has no table privileges at all", async () => {
  const { rows } = await api.query(
    `SELECT c.relname FROM pg_class c WHERE c.relnamespace = 'tv'::regnamespace AND c.relkind IN ('r','v','m','p')
     AND (has_table_privilege(c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
          OR has_any_column_privilege(c.oid, 'SELECT,INSERT,UPDATE,REFERENCES'))`,
  );
  assert.deepEqual(rows, []);
});

test("direct table access and internal functions are denied", async () => {
  const consumer = await newUser(true);
  for (const sql of [
    "UPDATE tv.wallets SET balance_minutes = 999999",
    "SELECT * FROM tv.wallets",
    "SELECT * FROM tv.wallet_transactions",
    "INSERT INTO tv.credit_reservations(booking_id, amount_minutes) VALUES (gen_random_uuid(), 1)",
    "DELETE FROM tv.bookings",
    "SELECT * FROM tv.users",
    "SELECT * FROM tv.audit_logs",
  ]) {
    await denied(api.query(sql), "42501");
  }
  for (const sql of [
    ["SELECT tv.post($1, 500, 'INITIAL_CREDIT', gen_random_uuid())", [consumer]],
    ["SELECT tv.book($1, gen_random_uuid(), gen_random_uuid(), now() + interval '1 day', gen_random_uuid())", [consumer]],
    ["SELECT tv.act($1, gen_random_uuid(), 'accept')", [consumer]],
    ["SELECT tv.act(NULL, gen_random_uuid(), 'tick')", []],
    ["SELECT tv.sweep(gen_random_uuid(), NULL)", []],
    ["SELECT tv.wish($1, gen_random_uuid(), 't', 'd', 10)", [consumer]],
    ["SELECT tv.donate($1, gen_random_uuid(), 1, gen_random_uuid())", [consumer]],
    ["SELECT tv.gate($1)", [consumer]],
    ["SELECT tv.audit($1, 'X', 'users', $1)", [consumer]],
    ["SELECT tv.require(true, 'x')", []],
  ] as const) {
    await denied(api.query(sql[0], [...sql[1]]), "42501");
  }
  assert.equal(await balance(consumer), WELCOME_CREDIT);
});

test("a booking can be requested, accepted and cancelled through the wrappers", async () => {
  const consumer = await newUser(true);
  const provider = await newProvider(60);
  const bookingId = randomUUID();
  await book(consumer, provider.service, provider.id, 5, bookingId);
  assert.equal(await balance(consumer), 60);
  await api.query("SELECT tv.act_on_booking($1, $2, 'accept')", [provider.id, bookingId]);
  assert.equal((await owner.query("SELECT status FROM tv.bookings WHERE id = $1", [bookingId])).rows[0].status, "CONFIRMED");
  await api.query("SELECT tv.act_on_booking($1, $2, 'cancel')", [consumer, bookingId]);
  assert.equal((await owner.query("SELECT status FROM tv.bookings WHERE id = $1", [bookingId])).rows[0].status, "CANCELLED");
  assert.ok((await balance(consumer)) > 60, "the unused credits come back");
  await ledgerMatchesBalances([consumer, provider.id]);
});

test("the API cannot reach the system and administrator paths", async () => {
  const consumer = await newUser(true);
  const stranger = await newUser();
  const provider = await newProvider(60);
  const bookingId = randomUUID();
  await book(consumer, provider.service, provider.id, 5, bookingId);

  await denied(api.query("SELECT tv.act_on_booking(NULL, $1, 'accept')", [bookingId]), "unauthorized");
  for (const command of ["tick", "resolve", "report", "TICK", "", "anything"]) {
    await denied(api.query("SELECT tv.act_on_booking($1, $2, $3)", [consumer, bookingId, command]), "command");
  }
  await denied(api.query("SELECT tv.act_on_booking($1, $2, NULL)", [consumer, bookingId]), "command");
  await denied(api.query("SELECT tv.act_on_booking($1, $2, 'cancel')", [stranger, bookingId]), "unauthorized");
  await denied(api.query("SELECT tv.act_on_booking($1, $2, 'accept')", [consumer, bookingId]), "request");
  await denied(book(null, provider.service, provider.id, 6), "unauthorized");
  await denied(api.query("SELECT tv.create_wish(NULL, $1, 't', 'd', 10)", [category]), "unauthorized");
  await denied(api.query("SELECT tv.donate_to_wish(NULL, gen_random_uuid(), 1, gen_random_uuid())", []), "unauthorized");
  await denied(api.query("SELECT tv.cancel_wish(NULL, gen_random_uuid())", []), "unauthorized");
  assert.equal(await balance(consumer), 60, "nothing besides the one reservation moved");
});

test("double spending is prevented under concurrency", async () => {
  const consumer = await newUser(true);
  const provider = await newProvider(80);
  const results = await Promise.allSettled([
    book(consumer, provider.service, provider.id, 5),
    book(consumer, provider.service, provider.id, 8),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  const failure = results.find((r): r is PromiseRejectedResult => r.status === "rejected");
  assert.equal(failure?.reason.message, "insufficient");
  assert.equal(await balance(consumer), 40);
  await ledgerMatchesBalances([consumer]);
});

test("wish donations keep the ledger exact", async () => {
  const wisher = await newUser();
  const donor = await newUser(true);
  const wishId = (await api.query("SELECT tv.create_wish($1, $2, 'Learn math', 'details', 60) AS id", [wisher, category])).rows[0].id;
  const gift = randomUUID();
  await api.query("SELECT tv.donate_to_wish($1, $2, 30, $3)", [donor, wishId, gift]);
  assert.equal(await balance(donor), 90);
  // Migration 025: a resent gift (same key, same wish, same amount) is a no-op, and a reused key is refused.
  await api.query("SELECT tv.donate_to_wish($1, $2, 30, $3)", [donor, wishId, gift]);
  assert.equal(await balance(donor), 90, "a resent gift is not charged twice");
  await denied(api.query("SELECT tv.donate_to_wish($1, $2, 29, $3)", [donor, wishId, gift]), "request id");
  await denied(api.query("SELECT tv.donate_to_wish($1, $2, -50, $3)", [donor, wishId, randomUUID()]), "amount");
  await denied(api.query("SELECT tv.donate_to_wish($1, $2, 31, $3)", [donor, wishId, randomUUID()]), "overfund");
  await denied(api.query("SELECT tv.donate_to_wish($1, $2, 1, $3)", [wisher, wishId, randomUUID()]), "invalid gift");
  assert.equal(await balance(donor), 90, "rejected gifts never change the wallet");
  await denied(api.query("SELECT tv.cancel_wish($1, $2)", [donor, wishId]), "wish");
  await api.query("SELECT tv.cancel_wish($1, $2)", [wisher, wishId]);
  assert.equal(await balance(donor), WELCOME_CREDIT, "cancelling refunds the donor");
  await ledgerMatchesBalances([wisher, donor]);
});

test("existing authentication functions still work for the API role", async () => {
  const { rows } = await api.query("SELECT * FROM tv.login_user('nobody@example.invalid')");
  assert.deepEqual(rows, []);
});

test("business errors pass through the shared error middleware safely", async () => {
  const consumer = await newUser(true);
  const provider = await newProvider(60);
  const app = express();
  app.use(express.json());
  app.post("/bookings", async (req, res) => {
    try {
      await book(consumer, provider.service, provider.id, req.body.days);
      res.status(201).json({ ok: true });
    } catch (error) {
      // What a module does: map its own P0001 rules, rethrow everything else.
      if (getBusinessMessage(error) === "overlap") throw new HttpError(409, "BOOKING_OVERLAP", "Time slot already booked");
      throw error;
    }
  });
  app.post("/act", async (req) => {
    await api.query("SELECT tv.act_on_booking($1, gen_random_uuid(), $2)", [consumer, req.body.command]);
  });
  app.use(notFoundMiddleware);
  app.use(errorMiddleware);
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = async (path: string, body: object) => {
    const response = await fetch(base + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  };
  try {
    assert.equal((await post("/bookings", { days: 5 })).status, 201);
    const overlap = await post("/bookings", { days: 5 });
    assert.deepEqual([overlap.status, overlap.body.code], [409, "BOOKING_OVERLAP"]);
    const unmapped = await post("/act", { command: "tick" });
    assert.deepEqual(unmapped, { status: 500, body: { error: "An unexpected error occurred", code: "INTERNAL_SERVER_ERROR" } });
  } finally {
    server.close();
  }
});

test.after(async () => {
  await api.end();
  await owner.end();
});
