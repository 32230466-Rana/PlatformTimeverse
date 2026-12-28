// The global write lock: every money-changing function takes pg_advisory_xact_lock(261739) through
// tv.gate(), so writes run one at a time. These tests check that claim against the real database
// instead of trusting the comments. Needs an isolated PostgreSQL 17 with every migration applied.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { newUser, owner, shutdown } from "./support.ts";

after(shutdown);

const WRITE_LOCK = 261739;
const PASS_LOCK = 261741;

async function openTransaction() {
  const client = await owner.connect();
  await client.query("BEGIN");
  return client;
}

test("every function that moves money takes the write lock, directly or through act()", async () => {
  // Volatile functions the API or the worker can run. Accounts, profiles and two-factor data are
  // other modules and never touch the wallet, reservation or contribution tables.
  const { rows } = await owner.query(
    // dispute_actor() (migration 042) takes tv.gate() before anything else, and the report and resolution
    // entry points call it first; the assertion after this query checks that claim against its source.
    `SELECT p.proname, p.prosrc ~ '(gate|dispute_actor)\\(' AS gates, p.prosrc ~* 'wallet|reservation|contribution|escrow' AS touches_money
       FROM pg_proc p
      WHERE p.pronamespace = 'tv'::regnamespace AND p.provolatile = 'v'
        AND (has_function_privilege('tv_runtime', p.oid, 'EXECUTE') OR has_function_privilege('tv_worker', p.oid, 'EXECUTE'))
      ORDER BY 1`,
  );
  const moneyWithoutGate = rows.filter((r) => r.touches_money && !r.gates).map((r) => r.proname as string);
  assert.deepEqual(moneyWithoutGate, [], "a function that touches money must call gate()");
  assert.ok(rows.some((r) => r.gates), "the catalog query found the gated functions");
  const actor = await owner.query(
    "SELECT prosrc FROM pg_proc WHERE pronamespace = 'tv'::regnamespace AND proname = 'dispute_actor'");
  assert.equal(actor.rowCount, 1);
  assert.match(actor.rows[0].prosrc as string, /PERFORM tv\.gate\(actor_id\)/, "dispute_actor takes the write lock");
  // ... and it does so before it reads anything, so the callers take no row lock ahead of the global lock.
  assert.ok(!/FROM/.test((actor.rows[0].prosrc as string).split("tv.gate")[0] ?? ""), "no query before the gate");

  // Wrappers and system entry points that delegate: they must reach gate() through act() or sweep().
  const delegates = await owner.query(
    "SELECT proname FROM pg_proc WHERE pronamespace = 'tv'::regnamespace AND proname IN ('act', 'sweep') AND prosrc ~ 'gate\\(' ORDER BY 1");
  assert.deepEqual(delegates.rows.map((r) => r.proname), ["act", "sweep"]);
  const wrappers = await owner.query(
    `SELECT proname FROM pg_proc WHERE pronamespace = 'tv'::regnamespace
        AND proname IN ('act_on_booking', 'cancel_booking', 'run_due_booking', 'run_due_wish')
        AND prosrc ~ '(act|sweep)\\(' ORDER BY 1`);
  assert.deepEqual(wrappers.rows.map((r) => r.proname), ["act_on_booking", "cancel_booking", "run_due_booking", "run_due_wish"]);
  // The retry bookkeeping only touches tv.settlement_retries.
  const bookkeeping = rows.filter((r) => r.proname.endsWith("_settlement_failure") || r.proname === "forget_settled_retries");
  assert.ok(bookkeeping.every((r) => !r.touches_money));
});

test("while one transaction holds the lock a second writer waits, and gets it after commit or rollback", async () => {
  const [first, second] = [await newUser(), await newUser()];
  const a = await openTransaction();
  const b = await openTransaction();
  try {
    await a.query("SELECT tv.gate($1)", [first]);
    const held = await owner.query(
      "SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND objid = $1 AND granted", [WRITE_LOCK]);
    assert.equal(held.rows[0].n, 1, "exactly one session holds the write lock");

    await b.query("SET LOCAL lock_timeout = '300ms'");
    await assert.rejects(b.query("SELECT tv.gate($1)", [second]), (e: { code?: string }) => e.code === "55P03", "the second writer waits");
    await b.query("ROLLBACK");

    await a.query("COMMIT");
    await b.query("BEGIN");
    await b.query("SELECT tv.gate($1)", [second]); // free again after the commit
    await b.query("ROLLBACK");

    await a.query("BEGIN");
    await a.query("SELECT tv.gate($1)", [first]);
    await a.query("ROLLBACK"); // a failed transaction releases the lock as well
    await b.query("BEGIN");
    await b.query("SET LOCAL lock_timeout = '300ms'");
    await b.query("SELECT tv.gate($1)", [second]);
  } finally {
    await a.query("ROLLBACK").catch(() => {});
    await b.query("ROLLBACK").catch(() => {});
    a.release();
    b.release();
  }
});

test("the lock can be taken again inside one transaction, and only under READ COMMITTED", async () => {
  const user = await newUser();
  const client = await openTransaction();
  try {
    await client.query("SELECT tv.gate($1)", [user]);
    await client.query("SELECT tv.gate($1)", [user]);
    await client.query("SELECT tv.gate(NULL)"); // the system path (worker) inside the same transaction
    await client.query("ROLLBACK");
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
    await assert.rejects(client.query("SELECT tv.gate($1)", [user]), (e: { message?: string }) => e.message === "isolation");
  } finally {
    await client.query("ROLLBACK").catch(() => {});
    client.release();
  }
});

test("the worker's pass lock is a different lock and never blocks writers", async () => {
  assert.notEqual(WRITE_LOCK, PASS_LOCK);
  const user = await newUser();
  const holder = await owner.connect();
  const writer = await openTransaction();
  try {
    await holder.query("SELECT pg_advisory_lock($1)", [PASS_LOCK]);
    await writer.query("SET LOCAL lock_timeout = '300ms'");
    await writer.query("SELECT tv.gate($1)", [user]);
    const other = await owner.query("SELECT pg_try_advisory_lock($1) AS got", [PASS_LOCK]);
    assert.equal(other.rows[0].got, false, "a second worker is told to skip");
  } finally {
    await writer.query("ROLLBACK").catch(() => {});
    writer.release();
    await holder.query("SELECT pg_advisory_unlock_all()");
    holder.release();
  }
});
