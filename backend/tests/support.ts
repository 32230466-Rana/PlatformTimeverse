// Shared setup for the booking lifecycle tests: the real routes on a random port, a connection
// as the owner for fixtures and checks, and small builders. Nothing here bypasses the functions
// under test; fixtures only move a booking's dates into the past (session_replication_role).
//
// This WRITES data, so it refuses the shared development database (port 5433).
import { enableTwoFactor } from "./twoFactorFixture.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import express from "express";
import jwt from "jsonwebtoken";
import pg from "pg";

const port = Number(process.env.TV_TEST_PORT);
if (!port || port === 5433) {
  throw new Error("Set TV_TEST_PORT to an isolated instance. 5433 is the shared development database.");
}
const SECRET = "lifecycle-test-secret";
process.env.ACCESS_TOKEN_SECRET = SECRET;
process.env.DATABASE_URL = `postgresql://tv_runtime:${process.env.TV_TEST_RUNTIME_PASSWORD}@127.0.0.1:${port}/timeverse`;
// The worker logs in as its own restricted role (migration 025); the owner enables that login for the test cluster below.
const WORKER_PASSWORD = "worker-test-password";
process.env.WORKER_DATABASE_URL = `postgresql://tv_worker:${WORKER_PASSWORD}@127.0.0.1:${port}/timeverse`;
// The suites send far more requests per user than real clients; the limiter itself is tested in rateLimit.test.ts.
process.env.RATE_LIMIT_READS_PER_MIN = "100000";
process.env.RATE_LIMIT_WRITES_PER_MIN = "100000";
process.env.RATE_LIMIT_WISH_CREATE_PER_10MIN = "100000";

// Imported after the environment is set: db.ts reads DATABASE_URL when it loads.
const { default: bookingRoutes } = await import("../booking/bookingRoutes.ts");
const { default: wishRoutes } = await import("../wish/wishRoutes.ts");
const { default: availabilityRoutes } = await import("../availability/availabilityRoutes.ts");
const { pool: appPool } = await import("../db.ts");
const { errorMiddleware, notFoundMiddleware } = await import("../middleware/errorMiddleware.ts");

export const owner = new pg.Pool({
  host: "127.0.0.1", port, database: "timeverse", user: "tv_owner",
  password: process.env.TV_TEST_OWNER_PASSWORD, max: 4, options: "-c search_path=pg_catalog,tv",
});
export const runtimePool = appPool;
await owner.query(`ALTER ROLE tv_worker LOGIN PASSWORD '${WORKER_PASSWORD}'`);
export const workerPool = new pg.Pool({
  host: "127.0.0.1", port, database: "timeverse", user: "tv_worker", password: WORKER_PASSWORD, max: 2,
  options: "-c search_path=pg_catalog,tv",
});

const app = express();
app.use(express.json({ limit: "100kb" }));
app.use("/api/bookings", bookingRoutes);
app.use("/api/wishes", wishRoutes);
app.use("/api", availabilityRoutes);
app.use(notFoundMiddleware);
app.use(errorMiddleware);
const server = app.listen(0, "127.0.0.1");
await new Promise((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

export async function shutdown() {
  server.close();
  await appPool.end();
  await workerPool.end();
  const { closeWorkerPool } = await import("../worker/workerDb.ts");
  await closeWorkerPool();
  await owner.end();
}

export const HOUR = 3_600_000;
export const COST = 15;
export const category = randomUUID();
await owner.query("INSERT INTO tv.categories(id, name) VALUES ($1, $2)", [category, "Lifecycle " + category]);

const tokenFor = (userId: string) => jwt.sign({ role: "USER" }, SECRET, { subject: userId, algorithm: "HS256", expiresIn: "5m" });

export async function call(method: string, path: string, userId?: string, body?: unknown, headers: Record<string, string> = {}) {
  const response = await fetch(base + path, {
    method,
    headers: {
      ...headers,
      ...(userId ? { authorization: "Bearer " + tokenFor(userId) } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, text, body: text ? JSON.parse(text) : null };
}

export async function newUser(credit = 0, role: "USER" | "ADMIN" = "USER") {
  const id = randomUUID();
  await owner.query("INSERT INTO tv.users(id, email, password_hash, role) VALUES ($1, $2, '$argon2id$fixture', $3)", [id, id + "@test", role]);
  await enableTwoFactor(owner, id);
  await owner.query("INSERT INTO tv.wallets(user_id) VALUES ($1)", [id]);
  if (credit) await owner.query("SELECT tv.post($1, $2, 'INITIAL_CREDIT', gen_random_uuid())", [id, credit]);
  return id;
}

export async function newProvider() {
  const id = await newUser();
  await owner.query("INSERT INTO tv.availability_slots(provider_id, start_at, end_at) VALUES ($1, now(), now() + interval '60 days')", [id]);
  const service = randomUUID();
  await owner.query(
    "INSERT INTO tv.services(id, provider_id, category_id, title, description, duration_minutes, cost_minutes) VALUES ($1,$2,$3,'lesson','demo',30,$4)",
    [service, id, category, COST],
  );
  return { id, service };
}

export const balanceOf = async (user: string) =>
  (await owner.query("SELECT balance_minutes FROM tv.wallets WHERE user_id = $1", [user])).rows[0].balance_minutes as string;

/** Creates a booking through the real API. `accept` confirms it as the provider. */
export async function create(opts: { startInMs?: number; accept?: boolean; consumer?: string } = {}) {
  const consumer = opts.consumer ?? (await newUser(120));
  const provider = await newProvider();
  const key = randomUUID();
  const response = await fetch(base + "/api/bookings", {
    method: "POST",
    headers: { authorization: "Bearer " + tokenFor(consumer), "content-type": "application/json", "idempotency-key": key },
    body: JSON.stringify({
      serviceId: provider.service,
      providerId: provider.id,
      startAt: new Date(Date.now() + (opts.startInMs ?? 3 * 24 * HOUR)).toISOString(),
    }),
  });
  assert.equal(response.status, 201, await response.text());
  if (opts.accept) assert.equal((await call("POST", `/api/bookings/${key}/accept`, provider.id)).status, 200);
  return { consumer, provider, key };
}

export async function fixture(sql: string, params: unknown[]) {
  const client = await owner.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL session_replication_role = replica");
    await client.query(sql, params);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK"); // never hand an aborted transaction back to the pool
    throw error;
  } finally {
    client.release();
  }
}

/** Moves a booking into the past: it started 90 and ended 60 minutes ago (bookings_check2 kept true). */
export const finish = (booking: string) =>
  fixture(
    `UPDATE tv.bookings SET created_at = now() - interval '5 hours', start_at = now() - interval '90 minutes',
            end_at = now() - interval '60 minutes', acceptance_deadline = now() - interval '90 minutes' WHERE id = $1`,
    [booking],
  );

/** Created 13 hours ago and never answered: its acceptance deadline has passed. */
export const letRequestGoStale = (booking: string) =>
  fixture(
    `UPDATE tv.bookings SET created_at = now() - interval '13 hours',
            acceptance_deadline = LEAST(start_at, now() - interval '13 hours' + interval '12 hours') WHERE id = $1`,
    [booking],
  );

/** Closes the report window of a booking that is AWAITING_COMPLETION. */
export const closeReportWindow = (booking: string) =>
  fixture("UPDATE tv.bookings SET report_deadline = now() - interval '1 minute' WHERE id = $1", [booking]);

export async function ledgerFor(booking: string) {
  return (await owner.query(
    `SELECT w.user_id AS "user", t.type, t.amount_minutes::int AS amount
     FROM tv.wallet_transactions t JOIN tv.wallets w ON w.id = t.wallet_id
     WHERE t.booking_id = $1 ORDER BY t.created_at, t.id`,
    [booking],
  )).rows as Array<{ user: string; type: string; amount: number }>;
}

export async function expectConsistent(users: string[], booking?: string) {
  const { rows } = await owner.query(
    `SELECT w.user_id FROM tv.wallets w WHERE w.user_id = ANY($1)
     AND w.balance_minutes <> (SELECT coalesce(sum(amount_minutes), 0) FROM tv.wallet_transactions WHERE wallet_id = w.id)`,
    [users],
  );
  assert.deepEqual(rows, [], "every wallet balance equals its ledger");
  if (booking) {
    const r = (await owner.query("SELECT * FROM tv.credit_reservations WHERE booking_id = $1", [booking])).rows[0];
    if (r.settled_at) assert.equal(Number(r.provider_credit_minutes) + Number(r.refunded_minutes), Number(r.amount_minutes));
    // Money for one booking moves out of the consumer's wallet exactly once.
    const reservations = (await ledgerFor(booking)).filter((l) => l.type === "RESERVATION");
    assert.ok(reservations.length <= 1, "at most one reservation debit");
  }
}

export const statusOf = async (booking: string) =>
  (await owner.query("SELECT status FROM tv.bookings WHERE id = $1", [booking])).rows[0].status as string;
export const escrowOf = async (booking: string) =>
  (await owner.query("SELECT status, provider_credit_minutes::int AS provider, refunded_minutes::int AS refunded, settled_at FROM tv.credit_reservations WHERE booking_id = $1", [booking])).rows[0] as
    { status: string; provider: number; refunded: number; settled_at: Date | null };
