// TV-22: wallet balance and transaction history, through the real routes, controller,
// service, repository and database functions.
//
// This test WRITES data, so it refuses the shared development database (port 5433).
// Use a throw-away PostgreSQL 17 instance with every migration applied (same setup as
// runtimeAccess.test.ts), then:
//   TV_TEST_PORT=5434 TV_TEST_OWNER_PASSWORD=ownerpw TV_TEST_RUNTIME_PASSWORD=runtimepw \
//     node --test tests/wallet.test.ts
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
const SECRET = "wallet-test-secret";
process.env.ACCESS_TOKEN_SECRET = SECRET;
process.env.DATABASE_URL = `postgresql://tv_runtime:${process.env.TV_TEST_RUNTIME_PASSWORD}@127.0.0.1:${port}/timeverse`;

// Imported after the environment is set: db.ts reads DATABASE_URL when it loads.
const { default: walletRoutes } = await import("../wallet/walletRoutes.ts");
const { pool: appPool } = await import("../db.ts");
const { showBalance, listTransactions } = await import("../wallet/walletController.ts");
const { TRANSACTION_TYPES } = await import("../wallet/walletRepository.ts");
const { errorMiddleware, notFoundMiddleware } = await import("../middleware/errorMiddleware.ts");

const owner = new pg.Pool({ host: "127.0.0.1", port, database: "timeverse", user: "tv_owner", password: process.env.TV_TEST_OWNER_PASSWORD, max: 2, options: "-c search_path=pg_catalog,tv" });

const app = express();
app.use("/api/wallet", walletRoutes);
// Controllers mounted WITHOUT the authentication middleware, to prove they fail closed.
app.get("/unprotected/balance", showBalance);
app.get("/unprotected/transactions", listTransactions);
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
const tokenFor = (userId: string, secret = SECRET) => jwt.sign({ role: "USER" }, secret, { subject: userId, algorithm: "HS256", expiresIn: "5m" });
async function call(path: string, userId?: string, headers: Record<string, string> = {}) {
  const auth: Record<string, string> = userId ? { authorization: "Bearer " + tokenFor(userId) } : {};
  const response = await fetch(base + path, { headers: { ...auth, ...headers } });
  const text = await response.text();
  return { status: response.status, text, body: JSON.parse(text) };
}

async function newUser(welcomeCredit = false) {
  const id = randomUUID();
  await owner.query("INSERT INTO tv.users(id, email, password_hash) VALUES ($1, $2, '$argon2id$fixture')", [id, id + "@test"]);
  await enableTwoFactor(owner, id);
  await owner.query("INSERT INTO tv.wallets(user_id) VALUES ($1)", [id]);
  if (welcomeCredit) await owner.query("SELECT tv.post($1, 120, 'INITIAL_CREDIT', gen_random_uuid())", [id]);
  return id;
}

const category = randomUUID();
await owner.query("INSERT INTO tv.categories(id, name) VALUES ($1, $2)", [category, "Wallet " + category]);

/** A consumer with 120 minutes and `cycles` booking cycles: each adds a RESERVATION and a REFUND row. */
async function userWithHistory(cycles: number) {
  const consumer = await newUser(true);
  const provider = await newUser();
  await owner.query("INSERT INTO tv.availability_slots(provider_id, start_at, end_at) VALUES ($1, now(), now() + interval '60 days')", [provider]);
  const service = randomUUID();
  await owner.query(
    "INSERT INTO tv.services(id, provider_id, category_id, title, description, duration_minutes, cost_minutes) VALUES ($1,$2,$3,'lesson','demo',30,60)",
    [service, provider, category],
  );
  for (let day = 0; day < cycles; day++) {
    const bookingId = (await owner.query("SELECT tv.request_booking($1,$2,$3,$4,$5) AS id", [consumer, service, provider, new Date(Date.now() + (day + 3) * 86_400_000), randomUUID()])).rows[0].id;
    await owner.query("SELECT tv.act_on_booking($1,$2,'cancel')", [consumer, bookingId]);
  }
  return consumer;
}
const ledger = async (userId: string) =>
  (await owner.query(
    `SELECT t.id FROM tv.wallet_transactions t JOIN tv.wallets w ON w.id = t.wallet_id
     WHERE w.user_id = $1 ORDER BY t.created_at DESC, t.id DESC`, [userId])).rows.map((r) => r.id as string);

// --- 1 + 3: balance, including a brand-new wallet ---
test("a signed-in user sees their own balance in minutes", async () => {
  const user = await newUser(true);
  const { status, body } = await call("/api/wallet", user);
  assert.equal(status, 200);
  assert.deepEqual(body, { balanceMinutes: "120" });
});

test("a new wallet returns zero and an empty list", async () => {
  const user = await newUser();
  assert.deepEqual((await call("/api/wallet", user)).body, { balanceMinutes: "0" });
  const { status, body } = await call("/api/wallet/transactions", user);
  assert.equal(status, 200);
  assert.deepEqual(body, { transactions: [], pagination: { limit: 20, offset: 0, hasMore: false } });
});

test("reserved credit is not subtracted twice", async () => {
  const consumer = await newUser(true);
  const provider = await newUser();
  await owner.query("INSERT INTO tv.availability_slots(provider_id, start_at, end_at) VALUES ($1, now(), now() + interval '20 days')", [provider]);
  const service = randomUUID();
  await owner.query("INSERT INTO tv.services(id, provider_id, category_id, title, description, duration_minutes, cost_minutes) VALUES ($1,$2,$3,'l','d',30,50)", [service, provider, category]);
  await owner.query("SELECT tv.request_booking($1,$2,$3,$4,$5)", [consumer, service, provider, new Date(Date.now() + 3 * 86_400_000), randomUUID()]);
  const stored = (await owner.query("SELECT balance_minutes FROM tv.wallets WHERE user_id = $1", [consumer])).rows[0].balance_minutes;
  assert.equal(stored, "70"); // 120 - 50 reserved, already applied by the database
  assert.equal((await call("/api/wallet", consumer)).body.balanceMinutes, "70");
});

// --- 2: history content ---
test("history shows type, amount, balance after and date, newest first", async () => {
  const user = await userWithHistory(1);
  const { status, body } = await call("/api/wallet/transactions", user);
  assert.equal(status, 200);
  assert.deepEqual(body.transactions.map((t: { type: string }) => t.type), ["REFUND", "RESERVATION", "INITIAL_CREDIT"]);
  const [refund, reservation, welcome] = body.transactions;
  assert.equal(reservation.amountMinutes, "-60");
  assert.equal(reservation.balanceAfterMinutes, "60");
  assert.equal(refund.amountMinutes, "60");
  assert.equal(refund.balanceAfterMinutes, "120");
  assert.equal(welcome.amountMinutes, "120");
  assert.ok(!Number.isNaN(Date.parse(refund.createdAt)));
  assert.ok(refund.bookingId && reservation.bookingId && welcome.bookingId === null);
  assert.deepEqual(Object.keys(refund).sort(), ["amountMinutes", "balanceAfterMinutes", "bookingId", "contributionId", "createdAt", "id", "type"]);
});

test("internal fields never appear in the response", async () => {
  const user = await userWithHistory(1);
  const { text } = await call("/api/wallet/transactions", user);
  for (const hidden of ["wallet_id", "walletId", "operation", "idempotency", "user_id", "userId"]) {
    assert.ok(!text.includes(hidden), hidden + " leaked");
  }
});

// --- 4: pagination and stable ordering ---
test("pages are consistent: no gaps, no repeats, newest first", async () => {
  const user = await userWithHistory(3); // 1 welcome + 6 booking rows = 7
  const expected = await ledger(user);
  assert.equal(expected.length, 7);

  const collected: string[] = [];
  for (let offset = 0; offset < 8; offset += 3) {
    const { body } = await call(`/api/wallet/transactions?limit=3&offset=${offset}`, user);
    collected.push(...body.transactions.map((t: { id: string }) => t.id));
    assert.equal(body.pagination.hasMore, offset + 3 < 7);
  }
  assert.deepEqual(collected, expected);

  const dates = (await call("/api/wallet/transactions", user)).body.transactions.map((t: { createdAt: string }) => Date.parse(t.createdAt));
  assert.deepEqual(dates, [...dates].sort((a, b) => b - a));

  const beyond = await call("/api/wallet/transactions?offset=50", user);
  assert.deepEqual(beyond.body.transactions, []);
  assert.equal(beyond.body.pagination.hasMore, false);
});

// --- 5: invalid pagination ---
test("invalid pagination is rejected with 400", async () => {
  const user = await newUser();
  const bad = [
    // out of range
    "limit=0", "limit=101", "limit=-1", "offset=-1", "offset=100001", "limit=99999999999",
    // not plain decimal digits
    "limit=abc", "limit=1.5", "limit=5.0", "limit=1e1", "limit=0x10", "limit=+5", "limit=%205", "limit=5%20",
    "limit=05", "offset=00", "offset=01", "offset=abc", "limit=%EF%BC%95", "limit=1,5",
    // empty
    "limit=", "offset=", "limit=&offset=",
    // repeated, even when the values are equal, and nested forms
    "limit=1&limit=2", "limit=10&limit=10", "offset=0&offset=0", "limit[a]=1", "limit[]=1",
  ];
  for (const query of bad) {
    const { status, body } = await call("/api/wallet/transactions?" + query, user);
    assert.equal(status, 400, query);
    assert.equal(body.code, "VALIDATION_ERROR", query);
  }
  for (const query of ["", "limit=1", "limit=100", "offset=0", "offset=100000", "limit=100&offset=100000", "offset=7&limit=7"]) {
    assert.equal((await call("/api/wallet/transactions?" + query, user)).status, 200, query);
  }
});

// --- 6: unauthorized ---
test("requests without a valid token return 401", async () => {
  for (const path of ["/api/wallet", "/api/wallet/transactions"]) {
    assert.equal((await call(path)).status, 401);
    assert.equal((await call(path, undefined, { authorization: "Bearer not-a-token" })).status, 401);
    assert.equal((await call(path, undefined, { authorization: "Bearer " + tokenFor(randomUUID(), "wrong-secret") })).status, 401);
    assert.equal((await call(path, undefined, { authorization: "Basic abc" })).status, 401);
  }
});

// --- 7: disabled accounts ---
test("a disabled account gets 403 even with a still-valid token", async () => {
  const user = await newUser(true);
  await owner.query("UPDATE tv.users SET is_active = false WHERE id = $1", [user]);
  for (const path of ["/api/wallet", "/api/wallet/transactions"]) {
    const { status, body } = await call(path, user);
    assert.equal(status, 403);
    assert.equal(body.code, await disabledCode(owner));
  }
});

// --- 8: other users' data ---
test("identity comes only from the token, never from the request", async () => {
  const alice = await userWithHistory(1);
  const bob = await newUser(true);
  const aliceIds = await ledger(alice);

  const asBob = (await call("/api/wallet/transactions", bob)).body.transactions.map((t: { id: string }) => t.id);
  assert.equal(asBob.length, 1);
  assert.ok(asBob.every((id: string) => !aliceIds.includes(id)));

  // Identity in query or headers is rejected or ignored.
  assert.equal((await call(`/api/wallet/transactions?userId=${alice}`, bob)).status, 400);
  assert.equal((await call(`/api/wallet?userId=${alice}`, bob)).body.balanceMinutes, "120");
  const spoofed = await call("/api/wallet/transactions", bob, { "x-user-id": alice });
  assert.deepEqual(spoofed.body.transactions.map((t: { id: string }) => t.id), asBob);
});

test("a token for a user that does not exist is refused", async () => {
  const { status, body } = await call("/api/wallet", randomUUID());
  assert.equal(status, 403);
  assert.equal(body.code, await disabledCode(owner));
});

// --- 9: bigint ---
test("bigint values beyond 2^53 are returned exactly", async () => {
  const user = await newUser();
  const huge = "9007199254740993"; // 2^53 + 1: a JavaScript number would round it
  const client = await owner.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL session_replication_role = replica"); // fixture only: skip FKs and ledger triggers
    await client.query("UPDATE tv.wallets SET balance_minutes = $2 WHERE user_id = $1", [user, huge]);
    await client.query(
      `INSERT INTO tv.wallet_transactions(wallet_id, booking_id, operation_id, idempotency_key, type, amount_minutes, balance_after)
       SELECT id, gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 'REFUND', $2, $2 FROM tv.wallets WHERE user_id = $1`,
      [user, huge],
    );
    await client.query("COMMIT");
  } finally {
    client.release();
  }
  const balance = await call("/api/wallet", user);
  assert.equal(balance.body.balanceMinutes, huge);
  assert.ok(balance.text.includes(`"${huge}"`));
  const row = (await call("/api/wallet/transactions", user)).body.transactions[0];
  assert.equal(row.amountMinutes, huge);
  assert.equal(row.balanceAfterMinutes, huge);
});

// --- 10: database errors ---
test("an unexpected database error becomes a safe 500", async () => {
  const user = await newUser(true);
  await owner.query("REVOKE EXECUTE ON FUNCTION tv.wallet_history(uuid, integer, integer) FROM tv_runtime");
  try {
    const { status, text, body } = await call("/api/wallet/transactions", user);
    assert.equal(status, 500);
    assert.ok(!/permission|wallet_history|tv\.|function/i.test(text), text);
    assert.equal(body.code, "INTERNAL_SERVER_ERROR");
  } finally {
    await owner.query("GRANT EXECUTE ON FUNCTION tv.wallet_history(uuid, integer, integer) TO tv_runtime");
  }
  assert.equal((await call("/api/wallet/transactions", user)).status, 200);
});

test("a user without a wallet row gets the same 404 from balance and history", async () => {
  const user = randomUUID();
  await owner.query("INSERT INTO tv.users(id, email, password_hash) VALUES ($1, $2, '$argon2id$fixture')", [user, user + "@test"]);
  await enableTwoFactor(owner, user);
  for (const path of ["/api/wallet", "/api/wallet/transactions"]) {
    const { status, body } = await call(path, user);
    assert.equal(status, 404, path);
    assert.equal(body.code, "WALLET_NOT_FOUND", path);
  }
});

test("an unknown wallet path returns the shared JSON 404", async () => {
  const user = await newUser();
  const { status, body } = await call("/api/wallet/unknown", user);
  assert.equal(status, 404);
  assert.ok(body.error);
});

// --- 11: runtime permissions ---
test("the runtime role gets exactly the two read functions and no table access", async () => {
  const api = new pg.Pool({ host: "127.0.0.1", port, database: "timeverse", user: "tv_runtime", password: process.env.TV_TEST_RUNTIME_PASSWORD, max: 1 });
  try {
    const fns = (await api.query(
      "SELECT proname FROM pg_proc WHERE pronamespace = 'tv'::regnamespace AND proname IN ('wallet_balance','wallet_history') AND has_function_privilege(oid, 'EXECUTE')",
    )).rows.map((r) => r.proname).sort();
    assert.deepEqual(fns, ["wallet_balance", "wallet_history"]);

    const meta = (await owner.query(
      `SELECT proname, prosecdef, provolatile, proconfig::text AS cfg,
              EXISTS (SELECT 1 FROM aclexplode(coalesce(proacl, acldefault('f', proowner))) a WHERE a.grantee = 0) AS public_execute
       FROM pg_proc WHERE pronamespace = 'tv'::regnamespace AND proname IN ('wallet_balance','wallet_history')`,
    )).rows;
    assert.equal(meta.length, 2);
    for (const fn of meta) {
      assert.equal(fn.prosecdef, true);
      assert.equal(fn.provolatile, "s"); // STABLE: the database refuses writes inside it
      assert.ok(fn.cfg.includes("search_path=pg_catalog, tv, pg_temp"));
      assert.equal(fn.public_execute, false);
    }

    for (const sql of ["SELECT * FROM tv.wallets", "SELECT * FROM tv.wallet_transactions", "UPDATE tv.wallets SET balance_minutes = 1"]) {
      await assert.rejects(api.query(sql), (e: { code?: string }) => e.code === "42501", sql);
    }
    for (const sql of ["SELECT tv.post(gen_random_uuid(), 1, 'REFUND', gen_random_uuid())", "SELECT tv.gate(NULL)", "SELECT tv.settle(NULL, 0)"]) {
      await assert.rejects(api.query(sql), (e: { code?: string }) => e.code === "42501", sql);
    }
    // A missing actor is refused by the functions themselves.
    await assert.rejects(api.query("SELECT tv.wallet_balance(NULL)"), (e: { message?: string }) => e.message === "unauthorized");
    await assert.rejects(api.query("SELECT * FROM tv.wallet_history(NULL, 10, 0)"), (e: { message?: string }) => e.message === "unauthorized");
    await assert.rejects(api.query("SELECT * FROM tv.wallet_history($1, 102, 0)", [randomUUID()]), (e: { message?: string }) => ["paging", "disabled"].includes(e.message ?? ""));
  } finally {
    await api.end();
  }
});

test("reading never changes a balance or the ledger", async () => {
  const user = await userWithHistory(1);
  const snapshot = async () => JSON.stringify((await owner.query(
    "SELECT w.balance_minutes, (SELECT count(*) FROM tv.wallet_transactions t WHERE t.wallet_id = w.id) AS rows FROM tv.wallets w WHERE w.user_id = $1", [user])).rows);
  const before = await snapshot();
  await Promise.all([call("/api/wallet", user), call("/api/wallet/transactions", user), call("/api/wallet/transactions?limit=1&offset=1", user)]);
  assert.equal(await snapshot(), before);
});

// --- refinements ---
test("the TypeScript transaction types match the database enum exactly", async () => {
  const { rows } = await owner.query("SELECT unnest(enum_range(NULL::tv.transaction_type))::text AS label");
  assert.deepEqual(rows.map((r) => r.label), [...TRANSACTION_TYPES]);
});

test("rows with the same timestamp keep a predictable order across pages", async () => {
  const user = await newUser();
  const sameInstant = "2026-12-01T10:00:00.000Z";
  const ids: string[] = [];
  const client = await owner.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL session_replication_role = replica"); // fixture only: skip FKs and ledger triggers
    for (let i = 0; i < 5; i++) {
      const { rows } = await client.query(
        `INSERT INTO tv.wallet_transactions(wallet_id, booking_id, operation_id, idempotency_key, type, amount_minutes, balance_after, created_at)
         SELECT id, gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 'REFUND', 1, $2, $3 FROM tv.wallets WHERE user_id = $1
         RETURNING id`,
        [user, i + 1, sameInstant],
      );
      ids.push(rows[0].id);
    }
    await client.query("COMMIT");
  } finally {
    client.release();
  }
  const expected = [...ids].sort().reverse(); // newest first, ties broken by id descending
  const collected: string[] = [];
  for (const offset of [0, 2, 4]) {
    const { body } = await call(`/api/wallet/transactions?limit=2&offset=${offset}`, user);
    collected.push(...body.transactions.map((t: { id: string }) => t.id));
  }
  assert.deepEqual(collected, expected);
  assert.deepEqual((await call("/api/wallet/transactions?limit=2&offset=0", user)).body.transactions.map((t: { id: string }) => t.id), expected.slice(0, 2));

  // The fixture rows deliberately do not move the balance (the ledger triggers were skipped), so remove them:
  // no wallet in the test database is left with a ledger that disagrees with its balance.
  const cleanup = await owner.connect();
  try {
    await cleanup.query("BEGIN");
    await cleanup.query("SET LOCAL session_replication_role = replica");
    await cleanup.query("DELETE FROM tv.wallet_transactions WHERE id = ANY($1)", [ids]);
    await cleanup.query("COMMIT");
  } finally {
    cleanup.release();
  }
});

test("the controllers fail closed when the authentication middleware is missing", async () => {
  for (const path of ["/unprotected/balance", "/unprotected/transactions"]) {
    const { status, body } = await call(path);
    assert.equal(status, 401, path);
    assert.equal(body.code, "UNAUTHORIZED", path);
  }
});
