// Booking completion, escrow settlement and the expiry worker (Phases 2 and 3), through the real
// routes and database functions. Needs an isolated PostgreSQL 17 with every migration applied:
//   TV_TEST_PORT=5434 TV_TEST_OWNER_PASSWORD=... TV_TEST_RUNTIME_PASSWORD=... node --test tests/lifecycle.test.ts
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { after, test } from "node:test";
import pg from "pg";
import {
  balanceOf, call, closeReportWindow, COST, create, escrowOf, expectConsistent, finish, fixture, HOUR,
  ledgerFor, letRequestGoStale, newUser, owner, runtimePool, shutdown, statusOf, workerPool,
} from "./support.ts";
import { bookingStatuses } from "../booking/bookingValidation.ts";
import { processAllDue, processDueBookings } from "../worker/duePasses.ts";
import { describePass, exitCodeFor, runLockedPass, startWorkerLoop } from "../worker/workerLoop.ts";
import { verifyWorkerConnection } from "../worker/workerIdentity.ts";

after(shutdown);

/** A CONFIRMED booking whose service ended an hour ago. The first action flips it to AWAITING_COMPLETION. */
const ended = async () => {
  const b = await create({ startInMs: 5 * HOUR, accept: true });
  await finish(b.key);
  return b;
};
const confirm = (user: string, key: string) => call("POST", `/api/bookings/${key}/confirm`, user);
const noReport = (user: string, key: string) => call("POST", `/api/bookings/${key}/no-report`, user);
const stillDue = async () => (await owner.query("SELECT count(*)::int AS n FROM tv.bookings_due(200)")).rows[0].n as number;
const dueIds = async () => (await owner.query("SELECT id FROM tv.bookings_due(200)")).rows.map((r) => r.id as string);

// --- completion confirmations ---
test("both confirm, both say there is nothing to report: the provider is paid once and the history is complete", async () => {
  const { consumer, provider, key } = await ended();
  assert.equal(await balanceOf(consumer), String(120 - COST), "the hold is taken at request time");

  const first = await confirm(provider.id, key);
  assert.equal(first.status, 200);
  assert.equal(first.body.booking.status, "AWAITING_COMPLETION");
  assert.equal(first.body.completion.windowOpen, true);
  assert.ok(first.body.completion.providerConfirmedAt);
  assert.equal(first.body.completion.consumerConfirmedAt, null);
  const hoursLeft = (Date.parse(first.body.completion.reportDeadline) - Date.now()) / HOUR;
  assert.ok(hoursLeft > 22 && hoursLeft < 24, "after one confirmation the 24-hour window is unchanged: " + hoursLeft);

  assert.equal((await noReport(provider.id, key)).body?.code, "CONFIRMATION_REQUIRED", "both must confirm first");
  const second = await confirm(consumer, key);
  assert.equal(second.status, 200);
  const minutesLeft = (Date.parse(second.body.completion.reportDeadline) - Date.now()) / 60_000;
  assert.ok(minutesLeft > 9 && minutesLeft <= 10, "once both confirmed, 10 minutes remain to report: " + minutesLeft);
  assert.equal((await noReport(provider.id, key)).body.booking.status, "AWAITING_COMPLETION", "one side alone does not settle");
  assert.equal((await escrowOf(key)).status, "RESERVED");
  const done = await noReport(consumer, key);
  assert.equal(done.status, 200);
  assert.equal(done.body.booking.status, "COMPLETED");
  assert.ok(done.body.booking.completedAt);

  assert.equal(await balanceOf(provider.id), String(COST));
  assert.equal(await balanceOf(consumer), String(120 - COST));
  assert.deepEqual((await ledgerFor(key)).map((l) => [l.type, l.amount]), [["RESERVATION", -COST], ["RELEASE", COST]]);
  assert.deepEqual(await escrowOf(key).then((e) => [e.status, e.provider, e.refunded]), ["RELEASED", COST, 0]);
  await expectConsistent([consumer, provider.id], key);

  const history = (await call("GET", `/api/bookings/${key}/history`, consumer)).body.history;
  assert.deepEqual(history.map((h: { to: string }) => h.to), ["REQUESTED", "CONFIRMED", "AWAITING_COMPLETION", "COMPLETED"]);
  assert.deepEqual(history.map((h: { by: string }) => h.by), ["consumer", "provider", "system", "consumer"]); // the system opens the report window
  const escrow = (await call("GET", `/api/bookings/${key}/escrow`, consumer)).body.escrow;
  assert.deepEqual([escrow.status, escrow.amountMinutes, escrow.providerCreditMinutes, escrow.refundedMinutes, escrow.fundedBy], ["RELEASED", "15", "15", "0", "WALLET"]);
  assert.equal((await call("GET", `/api/bookings/${key}/escrow`, provider.id)).body.escrow.fundedBy, null);
});

test("completion is refused too early, twice, to strangers and to disabled accounts", async () => {
  const early = await create({ accept: true });
  for (const act of [confirm, noReport]) {
    const { status, body } = await act(early.provider.id, early.key);
    assert.equal(status, 409);
    assert.ok(["COMPLETION_WINDOW_CLOSED", "CONFIRMATION_REQUIRED"].includes(body.code), body.code);
  }
  assert.equal((await confirm(early.provider.id, early.key)).body.code, "COMPLETION_WINDOW_CLOSED");
  assert.equal(await statusOf(early.key), "CONFIRMED");

  const { consumer, provider, key } = await ended();
  assert.equal((await confirm(consumer, key)).status, 200);
  const twice = await confirm(consumer, key);
  assert.equal(twice.status, 409);
  assert.equal(twice.body.code, "ALREADY_CONFIRMED");
  const stranger = await newUser();
  for (const [method, path] of [["POST", "confirm"], ["POST", "no-report"], ["GET", "completion"], ["GET", "history"], ["GET", "escrow"]] as const) {
    const r = await call(method, `/api/bookings/${key}/${path}`, stranger);
    assert.equal(r.status, 404, path);
    assert.equal(r.body.code, "BOOKING_NOT_FOUND");
  }
  await owner.query("UPDATE tv.users SET is_active = false WHERE id = $1", [provider.id]);
  assert.equal((await confirm(provider.id, key)).status, 403);
  assert.equal((await call("GET", `/api/bookings/${key}/completion`, provider.id)).status, 403);
  assert.equal((await call("POST", `/api/bookings/${key}/confirm`)).status, 401);
  assert.equal((await call("POST", `/api/bookings/${key}/confirm`, consumer, { x: 1 })).status, 400);
  assert.equal((await call("POST", "/api/bookings/not-a-uuid/confirm", consumer)).status, 400);
});

test("after the report window closes, nothing can be confirmed any more", async () => {
  const { consumer, provider, key } = await ended();
  assert.equal((await confirm(provider.id, key)).status, 200);
  await closeReportWindow(key);
  const late = await confirm(consumer, key);
  assert.equal(late.status, 409);
  assert.equal(late.body.code, "COMPLETION_WINDOW_CLOSED");
  assert.equal((await call("GET", `/api/bookings/${key}/completion`, consumer)).body.completion.windowOpen, false);
});

// --- the worker: expiry and settlement ---
test("the worker refunds a request nobody answered, once", async () => {
  const { consumer, provider, key } = await create();
  await letRequestGoStale(key);
  assert.ok((await dueIds()).includes(key));
  const early = await create(); // not due: must stay untouched even if its id is passed directly
  await workerPool.query("SELECT tv.run_due_booking($1)", [early.key]);
  assert.equal(await statusOf(early.key), "REQUESTED");

  const first = await processDueBookings();
  assert.equal(first.failed, 0);
  assert.ok(first.processed >= 1);
  assert.equal(await statusOf(key), "EXPIRED");
  assert.equal(await balanceOf(consumer), "120");
  assert.equal(await balanceOf(provider.id), "0");
  assert.deepEqual((await ledgerFor(key)).map((l) => [l.type, l.amount]), [["RESERVATION", -COST], ["REFUND", COST]]);
  assert.equal((await escrowOf(key)).status, "REFUNDED");
  assert.ok(!(await dueIds()).includes(key));
  await processDueBookings();
  assert.equal((await ledgerFor(key)).length, 2, "a second pass settles nothing again");
  const history = (await call("GET", `/api/bookings/${key}/history`, consumer)).body.history;
  assert.deepEqual(history.map((h: { to: string; by: string }) => [h.to, h.by]), [["REQUESTED", "consumer"], ["EXPIRED", "system"]]);
  await expectConsistent([consumer, provider.id], key);
});

test("the worker opens the report window after a booking ends, then pays the provider when one side confirmed", async () => {
  const { consumer, provider, key } = await ended();
  await processDueBookings();
  assert.equal(await statusOf(key), "AWAITING_COMPLETION");
  assert.equal((await call("GET", `/api/bookings/${key}/completion`, consumer)).body.completion.windowOpen, true);
  assert.equal((await escrowOf(key)).status, "RESERVED");

  assert.equal((await confirm(consumer, key)).status, 200);
  await closeReportWindow(key);
  await processDueBookings();
  assert.equal(await statusOf(key), "COMPLETED");
  assert.equal(await balanceOf(provider.id), String(COST));
  assert.equal((await escrowOf(key)).status, "RELEASED");
  await expectConsistent([consumer, provider.id], key);
});

test("nobody confirmed and the window closed: the credits are frozen for review, not paid", async () => {
  const { consumer, provider, key } = await ended();
  await processDueBookings();
  await closeReportWindow(key);
  await processDueBookings();
  assert.equal(await statusOf(key), "UNDER_REVIEW");
  assert.equal((await escrowOf(key)).status, "FROZEN");
  assert.equal(await balanceOf(provider.id), "0");
  assert.equal(await balanceOf(consumer), String(120 - COST));
  assert.equal((await ledgerFor(key)).length, 1);
  await processDueBookings();
  assert.equal(await statusOf(key), "UNDER_REVIEW", "not processed again");
});

// --- the existing dispute workflow keeps working and settles correctly (Tarek owns reports) ---
test("a report freezes the credits and an administrator's resolution splits them exactly", async () => {
  const { consumer, provider, key } = await ended();
  const admin = await newUser(0, "ADMIN");
  await confirm(provider.id, key);
  await owner.query("SELECT tv.act($1, $2, 'report', 'did not happen')", [consumer, key]);
  assert.equal(await statusOf(key), "DISPUTED");
  assert.equal((await escrowOf(key)).status, "FROZEN");
  assert.equal((await confirm(consumer, key)).status, 409, "no confirmation once disputed");
  await processDueBookings(); // a disputed booking is never touched by the worker
  assert.equal(await statusOf(key), "DISPUTED");

  await owner.query("SELECT tv.act($1, $2, 'resolve', 'split', 5, true)", [admin, key]);
  assert.equal(await statusOf(key), "COMPLETED");
  assert.deepEqual(await escrowOf(key).then((e) => [e.status, e.provider, e.refunded]), ["SPLIT", 5, COST - 5]);
  assert.equal(await balanceOf(provider.id), "5");
  assert.equal(await balanceOf(consumer), String(120 - COST + (COST - 5)));
  assert.deepEqual((await ledgerFor(key)).map((l) => [l.type, l.amount]), [["RESERVATION", -COST], ["RELEASE", 5], ["REFUND", COST - 5]]);
  await expectConsistent([consumer, provider.id], key);
  const escrow = (await call("GET", `/api/bookings/${key}/escrow`, consumer)).body.escrow;
  assert.deepEqual([escrow.status, escrow.providerCreditMinutes, escrow.refundedMinutes], ["SPLIT", "5", "10"]);
});

// --- concurrency, duplicate settlement and atomicity ---
test("many workers and users acting at once settle each booking exactly once", async () => {
  const bookings = [];
  for (let i = 0; i < 4; i++) {
    const b = await ended();
    await processDueBookings();
    await confirm(b.provider.id, b.key);
    await confirm(b.consumer, b.key);
    bookings.push(b);
  }
  // Both sides race to say "nothing to report" while four workers also run.
  await Promise.all([
    ...bookings.flatMap((b) => [noReport(b.provider.id, b.key), noReport(b.consumer, b.key)]),
    ...bookings.flatMap((b) => [closeReportWindow(b.key)]),
    processDueBookings(), processDueBookings(), processDueBookings(), processDueBookings(),
  ]);
  await processDueBookings();
  for (const b of bookings) {
    assert.equal(await statusOf(b.key), "COMPLETED");
    assert.deepEqual((await ledgerFor(b.key)).map((l) => l.type), ["RESERVATION", "RELEASE"], "one release, no duplicates");
    assert.equal(await balanceOf(b.provider.id), String(COST));
    await expectConsistent([b.consumer, b.provider.id], b.key);
  }
});

test("the same user confirming many times at once succeeds exactly once", async () => {
  const { consumer, key } = await ended();
  const results = await Promise.all(Array.from({ length: 6 }, () => confirm(consumer, key)));
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409, 409, 409, 409, 409]);
  assert.equal((await call("GET", `/api/bookings/${key}/completion`, consumer)).body.completion.providerConfirmedAt, null);
});

test("cancelling against the worker, and cancelling a settled booking, never settle twice", async () => {
  const stale = await create();
  await letRequestGoStale(stale.key);
  const [, cancelled] = await Promise.all([processDueBookings(), call("POST", `/api/bookings/${stale.key}/cancel`, stale.consumer)]);
  assert.ok([200, 409].includes(cancelled.status));
  assert.ok(["EXPIRED", "CANCELLED"].includes(await statusOf(stale.key)));
  assert.equal(await balanceOf(stale.consumer), "120", "the full hold came back exactly once");
  assert.equal((await ledgerFor(stale.key)).filter((l) => l.type === "REFUND").length, 1);

  const done = await ended();
  await confirm(done.provider.id, done.key);
  await confirm(done.consumer, done.key);
  await noReport(done.provider.id, done.key);
  await noReport(done.consumer, done.key);
  assert.equal((await call("POST", `/api/bookings/${done.key}/cancel`, done.consumer)).status, 409);
  assert.equal((await ledgerFor(done.key)).length, 2);
});

/** Makes every waiting retry due now, as if its delay had passed (the schedule is stored in the database). */
const letRetriesFallDue = () => fixture("UPDATE tv.settlement_retries SET retry_at = clock_timestamp() - interval '1 second'", []);
const retryRow = async (key: string) =>
  (await owner.query("SELECT failures, last_error, retry_at > clock_timestamp() AS waiting FROM tv.settlement_retries WHERE item_id = $1", [key])).rows[0];

test("a settlement that fails rolls back completely, and the worker reports it without stopping", async () => {
  const bad = await ended();
  await processDueBookings();
  await confirm(bad.provider.id, bad.key);
  // Fixture: break the reservation so settle() refuses it (status neither RESERVED nor a resolved dispute).
  await fixture("UPDATE tv.credit_reservations SET status = 'FROZEN' WHERE booking_id = $1", [bad.key]);
  await closeReportWindow(bad.key);
  const good = await create();
  await letRequestGoStale(good.key);
  const errors: string[] = [];
  const original = console.error;
  console.error = (message?: unknown) => void errors.push(String(message));
  try {
    const result = await processDueBookings();
    assert.ok(result.failed >= 1 && result.processed >= 1, JSON.stringify(result));
  } finally {
    console.error = original;
  }
  assert.ok(errors.some((e) => e.includes(bad.key)));
  assert.ok(errors.every((e) => !e.includes("password")), "no data beyond the id and error code is logged");
  assert.equal(await statusOf(bad.key), "AWAITING_COMPLETION", "the status change was rolled back with the failed settlement");
  assert.equal((await ledgerFor(bad.key)).length, 1);
  assert.equal(await statusOf(good.key), "EXPIRED", "other bookings are still processed");
  const row = await retryRow(bad.key);
  assert.deepEqual([row.failures, row.waiting], [1, true], "the failure and its retry time are stored in the database");

  // Once the fault is repaired the item still waits for its scheduled retry, then it is settled normally.
  await fixture("UPDATE tv.credit_reservations SET status = 'RESERVED' WHERE booking_id = $1", [bad.key]);
  assert.equal((await processDueBookings()).processed, 0, "the failed settlement waits before it is retried");
  assert.equal(await statusOf(bad.key), "AWAITING_COMPLETION");
  await letRetriesFallDue();
  assert.equal((await processDueBookings()).failed, 0);
  assert.equal(await statusOf(bad.key), "COMPLETED");
  assert.deepEqual((await ledgerFor(bad.key)).map((l) => l.type), ["RESERVATION", "RELEASE"]);
  assert.equal(await retryRow(bad.key), undefined, "a success clears the retry record");
});

test("a backlog larger than one batch is cleared in a single pass", async () => {
  const stale = [];
  for (let i = 0; i < 60; i++) stale.push(await create());
  await fixture(
    `UPDATE tv.bookings SET created_at = now() - interval '13 hours',
            acceptance_deadline = LEAST(start_at, now() - interval '1 hour') WHERE id = ANY($1)`,
    [stale.map((b) => b.key)],
  );
  const result = await processDueBookings();
  assert.ok(result.processed >= 60, JSON.stringify(result));
  assert.equal(result.failed, 0);
  assert.deepEqual(await dueIds(), []);
  const open = await owner.query("SELECT count(*)::int AS n FROM tv.bookings WHERE id = ANY($1) AND status <> 'EXPIRED'", [stale.map((b) => b.key)]);
  assert.equal(open.rows[0].n, 0);
  assert.equal(await balanceOf(stale[0]!.consumer), "120");
});

test("the worker starts, processes, and stops cleanly", async () => {
  const { key } = await create();
  await letRequestGoStale(key);
  const stop = startWorkerLoop(50);
  const deadline = Date.now() + 5000;
  while ((await statusOf(key)) !== "EXPIRED" && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
  await stop();
  assert.equal(await statusOf(key), "EXPIRED");
});

// --- the worker's own restricted role (TV-67) ---
test("the worker role can run its eight functions and nothing else", async () => {
  const { rows } = await owner.query(
    `SELECT p.proname FROM pg_proc p WHERE p.pronamespace = 'tv'::regnamespace
       AND has_function_privilege('tv_worker', p.oid, 'EXECUTE') ORDER BY 1`);
  assert.deepEqual(rows.map((r) => r.proname), ["bookings_due", "clear_settlement_failure", "forget_settled_retries", "record_settlement_failure", "run_due_booking", "run_due_wish", "settlement_backlog", "wishes_due"]);
  const noTables = await owner.query(
    `SELECT count(*)::int AS n FROM information_schema.role_table_grants WHERE grantee = 'tv_worker'`);
  assert.equal(noTables.rows[0].n, 0, "no table privileges");
  await assert.rejects(workerPool.query("SELECT * FROM tv.wallets"), (e: { code?: string }) => e.code === "42501");
  await assert.rejects(workerPool.query("SELECT tv.cancel_booking($1, $2, NULL)", [randomUUID(), randomUUID()]), (e: { code?: string }) => e.code === "42501");
  await assert.rejects(workerPool.query("SELECT tv.donate_to_wish($1, $2, 1, $3)", [randomUUID(), randomUUID(), randomUUID()]), (e: { code?: string }) => e.code === "42501");
  await assert.rejects(workerPool.query("SELECT tv.gate($1::uuid)", [randomUUID()]), (e: { code?: string }) => e.code === "42501");
  const role = await owner.query("SELECT rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls FROM pg_roles WHERE rolname = 'tv_worker'");
  assert.deepEqual(Object.values(role.rows[0]), [false, false, false, false, false]);
});

// --- retry backoff and recovery (TV-28) ---
test("a failing item backs off 1, 2, 4, 8, 16, then 30 minutes, and the count is cleared by a success", async () => {
  const id = randomUUID();
  const minutes: number[] = [];
  for (let i = 0; i < 8; i++) {
    const { rows } = await workerPool.query("SELECT failures, (extract(epoch FROM retry_at - clock_timestamp()) / 60)::numeric(6,2)::float AS wait FROM tv.record_settlement_failure('booking', $1, '23514')", [id]);
    assert.equal(rows[0].failures, i + 1);
    minutes.push(Math.round(rows[0].wait));
  }
  assert.deepEqual(minutes, [1, 2, 4, 8, 16, 30, 30, 30], "bounded exponential backoff");
  assert.equal((await workerPool.query("SELECT stuck FROM tv.settlement_backlog()")).rows[0].stuck >= 1, true, "from the fifth failure on the item is reported");
  await workerPool.query("SELECT tv.clear_settlement_failure('booking', $1)", [id]);
  const again = await workerPool.query("SELECT failures FROM tv.record_settlement_failure('booking', $1, '23514')", [id]);
  assert.equal(again.rows[0].failures, 1, "a success starts the count again");
  await workerPool.query("SELECT tv.clear_settlement_failure('booking', $1)", [id]);
  await assert.rejects(workerPool.query("SELECT * FROM tv.record_settlement_failure('invoice', $1, 'x')", [id]), (e: { message?: string }) => e.message === "kind");
  await assert.rejects(workerPool.query("SELECT * FROM tv.record_settlement_failure('booking', $1, '')", [id]), (e: { message?: string }) => e.message === "code");
  await assert.rejects(runtimePool.query("SELECT * FROM tv.record_settlement_failure('booking', $1, 'x')", [id]), (e: { code?: string }) => e.code === "42501");
});

test("permanently failing items cannot starve healthy ones, survive a restart and are never abandoned", async () => {
  // More failing bookings than the due list can hold (200): a plain list would be full of them.
  const broken = [];
  for (let i = 0; i < 205; i++) broken.push(await create());
  for (const b of broken) await letRequestGoStale(b.key);
  await fixture("UPDATE tv.credit_reservations SET status = 'FROZEN' WHERE booking_id = ANY($1)", [broken.map((b) => b.key)]);
  const silence = console.error; console.error = () => {};
  try {
    const first = await processDueBookings();
    assert.ok(first.failed >= 205, JSON.stringify(first));
    // New healthy work arrives while all 205 are waiting for their retry.
    const fresh = await create();
    await letRequestGoStale(fresh.key);
    const second = await processDueBookings();
    assert.equal(second.failed, 0, "waiting items are left alone");
    assert.equal(await statusOf(fresh.key), "EXPIRED", "the healthy booking was settled behind 205 failing ones");
    // A worker restart does not hurt: the schedule is in the database, so nothing is tried too early.
    const fresh2 = await create();
    await letRequestGoStale(fresh2.key);
    const restarted = await processDueBookings();
    assert.equal(restarted.failed, 0, JSON.stringify(restarted));
    assert.equal(await statusOf(fresh2.key), "EXPIRED");
    // Retries come back when their time has come, and each failure raises the count.
    for (let round = 0; round < 4; round++) {
      await letRetriesFallDue();
      assert.ok((await processDueBookings()).failed >= 205);
    }
  } finally {
    console.error = silence;
  }
  assert.ok((await retryRow(broken[0]!.key)).failures >= 5);
  const backlog = await processAllDue();
  assert.ok(backlog.stuck >= 205, JSON.stringify(backlog));
  assert.equal((await owner.query("SELECT count(*)::int AS n FROM tv.bookings WHERE id = ANY($1) AND status <> 'EXPIRED'", [broken.map((b) => b.key)])).rows[0].n, 205, "unsettled, never dropped");
  // Repaired: the next pass after the retry time settles all of them.
  await fixture("UPDATE tv.credit_reservations SET status = 'RESERVED' WHERE booking_id = ANY($1)", [broken.map((b) => b.key)]);
  await letRetriesFallDue();
  const done = await processDueBookings();
  assert.equal(done.failed, 0, JSON.stringify(done));
  assert.equal((await owner.query("SELECT count(*)::int AS n FROM tv.bookings WHERE id = ANY($1) AND status <> 'EXPIRED'", [broken.map((b) => b.key)])).rows[0].n, 0);
  assert.equal((await owner.query("SELECT count(*)::int AS n FROM tv.settlement_retries WHERE item_id = ANY($1)", [broken.map((b) => b.key)])).rows[0].n, 0);
  await expectConsistent(broken.slice(0, 3).map((b) => b.consumer), broken[0]!.key);
});

test("more than 1,000 due items: the pass stops at its limit and keeps every earlier failure and retry time", { timeout: 600_000 }, async () => {
  await processDueBookings(); // start from an empty due list
  const first = [];
  for (let i = 0; i < 1010; i++) first.push(await create());
  for (let i = 0; i < first.length; i += 200) {
    await fixture(
      `UPDATE tv.bookings SET created_at = now() - interval '14 hours',
              acceptance_deadline = LEAST(start_at, now() - interval '2 hours') WHERE id = ANY($1)`,
      [first.slice(i, i + 200).map((b) => b.key)],
    );
  }
  // Four bookings failed in earlier passes (history: 3 failures, retry time already reached) and sit at the end of the queue.
  const history = first.slice(-4);
  await fixture("UPDATE tv.credit_reservations SET status = 'FROZEN' WHERE booking_id = ANY($1)", [history.map((b) => b.key)]);
  await fixture(
    `INSERT INTO tv.settlement_retries (kind, item_id, failures, last_error, retry_at)
     SELECT 'booking', unnest($1::uuid[]), 3, '23514', clock_timestamp() - interval '1 second'`,
    [history.map((b) => b.key)],
  );
  await fixture("UPDATE tv.bookings SET created_at = now() - interval '13 hours', acceptance_deadline = LEAST(start_at, now() - interval '1 hour') WHERE id = ANY($1)", [history.map((b) => b.key)]);

  const silence = console.error; console.error = () => {};
  try {
    const one = await processDueBookings();
    assert.equal(one.reachedLimit, true, JSON.stringify(one));
    assert.equal(one.processed + one.failed, 1000);
    const rows = (await owner.query("SELECT failures FROM tv.settlement_retries WHERE item_id = ANY($1) ORDER BY failures", [history.map((b) => b.key)])).rows;
    assert.deepEqual(rows.map((r) => r.failures), [3, 3, 3, 3], "history is untouched while those items have not been reached");
    const left = await stillDue();
    assert.ok(left >= 10, "the rest stays due for the next pass: " + left);
    const two = await processDueBookings();
    assert.equal(two.reachedLimit, false);
    assert.equal(two.failed, 4, "the four old failures are retried in the next pass");
  } finally {
    console.error = silence;
  }
  const after = (await owner.query("SELECT failures, retry_at > clock_timestamp() AS waiting FROM tv.settlement_retries WHERE item_id = ANY($1)", [history.map((b) => b.key)])).rows;
  assert.deepEqual(after.map((r) => [r.failures, r.waiting]), [[4, true], [4, true], [4, true], [4, true]], "counts continued from 3 and a new retry time was set");
  const settled = await owner.query("SELECT count(*)::int AS n FROM tv.bookings WHERE id = ANY($1) AND status = 'EXPIRED'", [first.map((b) => b.key)]);
  assert.equal(settled.rows[0].n, 1006);
  await fixture("UPDATE tv.credit_reservations SET status = 'RESERVED' WHERE booking_id = ANY($1)", [history.map((b) => b.key)]);
  await letRetriesFallDue();
  assert.equal((await processDueBookings()).failed, 0);
  assert.equal(await stillDue(), 0);
});

test("a pass is reported as success, partial, failed or skipped, and --once exits with a matching code", async () => {
  await processDueBookings();
  const quiet = await runLockedPass();
  assert.equal(quiet.status, "success");
  assert.equal(exitCodeFor(quiet), 0);

  const good = await create(); await letRequestGoStale(good.key);
  const bad = await create(); await letRequestGoStale(bad.key);
  await fixture("UPDATE tv.credit_reservations SET status = 'FROZEN' WHERE booking_id = $1", [bad.key]);
  const silence = console.error; console.error = () => {};
  try {
    const mixed = await runLockedPass();
    assert.equal(mixed.status, "partial");
    assert.equal(exitCodeFor(mixed), 2);
    // Only the failing item is due now: nothing could be done.
    await letRetriesFallDue();
    const failed = await runLockedPass();
    assert.equal(failed.status, "failed", "never reported as success while an item fails");
    assert.equal(exitCodeFor(failed), 1);
  } finally {
    console.error = silence;
  }
  await fixture("UPDATE tv.credit_reservations SET status = 'RESERVED' WHERE booking_id = $1", [bad.key]);
  await letRetriesFallDue();
  assert.equal((await runLockedPass()).status, "success");

  // Another worker holds the pass lock: skipped, exit code 0, nothing processed.
  const holder = await workerPool.connect();
  try {
    await holder.query("SELECT pg_advisory_lock(261741)");
    const skipped = await runLockedPass();
    assert.equal(skipped.status, "skipped");
    assert.equal(exitCodeFor(skipped), 0);
  } finally {
    await holder.query("SELECT pg_advisory_unlock(261741)");
    holder.release();
  }
});

test("an unreadable retry backlog never produces a successful pass", async () => {
  await processDueBookings();
  const silence = console.error; console.error = () => {};
  try {
    // The functions stay in place; only the right to run the backlog read is taken away for a moment.
    await owner.query("REVOKE EXECUTE ON FUNCTION tv.settlement_backlog() FROM tv_worker");
    const unreadable = await processAllDue();
    assert.equal(unreadable.status, "partial", "everything was settled, but the retry state is unknown");
    assert.equal(unreadable.backlogError, "unavailable");
    assert.equal(exitCodeFor(unreadable), 2);
    assert.match(describePass(unreadable), /retry backlog unknown/);
    // A failed settlement together with an unreadable backlog stays a failure.
    const bad = await create(); await letRequestGoStale(bad.key);
    await fixture("UPDATE tv.credit_reservations SET status = 'FROZEN' WHERE booking_id = $1", [bad.key]);
    const both = await processAllDue();
    assert.equal(both.status, "failed");
    assert.equal(exitCodeFor(both), 1);
    await fixture("UPDATE tv.credit_reservations SET status = 'RESERVED' WHERE booking_id = $1", [bad.key]);
    await letRetriesFallDue();
  } finally {
    console.error = silence;
    await owner.query("GRANT EXECUTE ON FUNCTION tv.settlement_backlog() TO tv_worker");
  }
  assert.equal((await processAllDue()).status, "success", "readable again: a clean pass is a success");
});

test("--once reports the status and exit code of the real process", async () => {
  const run = (url: string | undefined) =>
    spawnSync(process.execPath, ["worker.ts", "--once"], {
      env: { ...process.env, ...(url ? { WORKER_DATABASE_URL: url } : {}) }, encoding: "utf8", cwd: new URL("..", import.meta.url),
    });
  const ok = run(process.env.WORKER_DATABASE_URL);
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /pass success/);
  const unreachable = run(process.env.WORKER_DATABASE_URL!.replace(/:\d+\//, ":1/"));
  assert.equal(unreachable.status, 1);
  assert.match(unreachable.stderr, /pass failed/);
  const wrongLogin = run(process.env.DATABASE_URL!);
  assert.equal(wrongLogin.status, 1);
  assert.match(wrongLogin.stderr, /rejected: connected as 'tv_runtime'/);
});

test("separate worker processes share one retry schedule: a restart neither forgets nor hurries a failure", async () => {
  await processDueBookings();
  const bad = await create(); await letRequestGoStale(bad.key);
  await fixture("UPDATE tv.credit_reservations SET status = 'FROZEN' WHERE booking_id = $1", [bad.key]);
  const once = () =>
    spawnSync(process.execPath, ["worker.ts", "--once"], { env: process.env, encoding: "utf8", cwd: new URL("..", import.meta.url) });

  const first = once();
  assert.equal(first.status, 1, "the only due item failed: " + first.stdout + first.stderr);
  assert.match(first.stdout, /pass failed/);
  assert.equal((await retryRow(bad.key)).failures, 1);

  const restarted = once(); // a new process, no memory: it must not retry before the stored time
  assert.equal(restarted.status, 0, restarted.stderr);
  assert.match(restarted.stdout, /pass success.*waiting for retry 1/);
  assert.equal((await retryRow(bad.key)).failures, 1, "no extra attempt was made");

  await letRetriesFallDue();
  assert.equal(once().status, 1);
  assert.equal((await retryRow(bad.key)).failures, 2, "the count continued across processes");

  await fixture("UPDATE tv.credit_reservations SET status = 'RESERVED' WHERE booking_id = $1", [bad.key]);
  await letRetriesFallDue();
  const repaired = once();
  assert.equal(repaired.status, 0, repaired.stderr);
  assert.equal(await statusOf(bad.key), "EXPIRED");
  assert.equal(await retryRow(bad.key), undefined);
});

test("the worker refuses any login that is not the restricted tv_worker", async () => {
  await verifyWorkerConnection(workerPool); // the real worker passes
  const logins = [
    ["the API role", process.env.DATABASE_URL!],
    ["the owner (superuser)", `postgresql://tv_owner:${process.env.TV_TEST_OWNER_PASSWORD}@127.0.0.1:${process.env.TV_TEST_PORT}/timeverse`],
  ] as const;
  for (const [label, url] of logins) {
    const pool = new pg.Pool({ connectionString: url, max: 1 });
    try {
      await assert.rejects(verifyWorkerConnection(pool), /Worker database login rejected/, label);
    } finally {
      await pool.end();
    }
  }
  // tv_worker with extra rights is rejected too: each change is made in the owner's session and undone afterwards.
  const widen = [
    ["table access", "GRANT SELECT ON tv.wallets TO tv_worker", "REVOKE SELECT ON tv.wallets FROM tv_worker", /privileges on tables/],
    ["column access", "GRANT SELECT (id) ON tv.users TO tv_worker", "REVOKE SELECT (id) ON tv.users FROM tv_worker", /privileges on tables/],
    ["another function", "GRANT EXECUTE ON FUNCTION tv.gate(uuid) TO tv_worker", "REVOKE EXECUTE ON FUNCTION tv.gate(uuid) FROM tv_worker", /beyond the worker's: gate\(uuid\)/],
    ["role membership", "GRANT tv_runtime TO tv_worker", "REVOKE tv_runtime FROM tv_worker", /member of other roles/],
    ["createdb", "ALTER ROLE tv_worker CREATEDB", "ALTER ROLE tv_worker NOCREATEDB", /administrative attributes/],
    ["a missing function right", "REVOKE EXECUTE ON FUNCTION tv.settlement_backlog() FROM tv_worker", "GRANT EXECUTE ON FUNCTION tv.settlement_backlog() TO tv_worker", /missing EXECUTE on settlement_backlog/],
  ] as const;
  for (const [label, grant, undo, expected] of widen) {
    await owner.query(grant);
    const pool = new pg.Pool({ connectionString: process.env.WORKER_DATABASE_URL, max: 1 });
    try {
      await assert.rejects(verifyWorkerConnection(pool), expected, label);
    } finally {
      await pool.end();
      await owner.query(undo);
    }
  }
  await verifyWorkerConnection(workerPool);
});

test("two workers at once: one pass runs, the other skips, and nothing is processed twice", async () => {
  const items = [];
  for (let i = 0; i < 20; i++) items.push(await create());
  for (const b of items) await letRequestGoStale(b.key);
  const results = await Promise.all([runLockedPass(), runLockedPass(), runLockedPass()]);
  assert.ok(results.some((r) => r.status !== "skipped"), JSON.stringify(results));
  assert.equal(await stillDue(), 0);
  // Even without the pass lock the database makes concurrent processing safe.
  const more = [];
  for (let i = 0; i < 20; i++) more.push(await create());
  for (const b of more) await letRequestGoStale(b.key);
  await Promise.all([processDueBookings(), processDueBookings(), processDueBookings()]);
  assert.equal(await stillDue(), 0);
  const refunds = await owner.query("SELECT count(*)::int AS n FROM tv.wallet_transactions WHERE type <> 'RESERVATION' AND booking_id = ANY($1)", [[...items, ...more].map((b) => b.key)]);
  assert.equal(refunds.rows[0].n, 40, "exactly one refund row per booking");
});

test("the due lists leave out waiting items and are limited to the worker role", async () => {
  const a = await create(); const b = await create();
  await letRequestGoStale(a.key); await letRequestGoStale(b.key);
  await workerPool.query("SELECT * FROM tv.record_settlement_failure('booking', $1, '23514')", [a.key]);
  const due = (await workerPool.query("SELECT id FROM tv.bookings_due(200)")).rows.map((r) => r.id as string);
  assert.ok(!due.includes(a.key) && due.includes(b.key), "a waiting item is not listed, a healthy one is");
  await letRetriesFallDue();
  assert.ok((await workerPool.query("SELECT id FROM tv.bookings_due(200)")).rows.some((r) => r.id === a.key), "it returns when its delay is over");
  await workerPool.query("SELECT tv.clear_settlement_failure('booking', $1)", [a.key]);
  await assert.rejects(runtimePool.query("SELECT * FROM tv.bookings_due(5)"), (e: { code?: string }) => e.code === "42501");
  await assert.rejects(runtimePool.query("SELECT * FROM tv.wishes_due(5)"), (e: { code?: string }) => e.code === "42501");
  await assert.rejects(workerPool.query("SELECT * FROM tv.bookings_due(0)"), (e: { message?: string }) => e.message === "paging");
  await assert.rejects(workerPool.query("SELECT * FROM tv.bookings_due_skipping(5, NULL)"), (e: { code?: string }) => e.code === "42883", "the 028 skip-list functions are gone");
  await processDueBookings();
});

test("settled items lose their retry record", async () => {
  const { key } = await create();
  await letRequestGoStale(key);
  await workerPool.query("SELECT * FROM tv.record_settlement_failure('booking', $1, '23514')", [key]);
  await fixture("UPDATE tv.bookings SET status = 'EXPIRED' WHERE id = $1", [key]); // closed by someone else while waiting
  const forgotten = await workerPool.query("SELECT tv.forget_settled_retries() AS n");
  assert.ok(forgotten.rows[0].n >= 1);
  assert.equal(await retryRow(key), undefined);
});

// --- viewing reserved credits ---
test("reserved credits show the user's open wallet holds and fall when a hold is settled", async () => {
  const consumer = await newUser(120);
  const reserved = async () => (await call("GET", "/api/bookings/reserved-credits", consumer)).body.reserved;
  assert.deepEqual(await reserved(), { openHolds: 0, reservedMinutes: "0" });
  const a = await create({ consumer, startInMs: 3 * 24 * HOUR });
  const b = await create({ consumer, startInMs: 5 * 24 * HOUR }); // a different time: the same person cannot overlap
  assert.deepEqual(await reserved(), { openHolds: 2, reservedMinutes: String(2 * COST) });
  assert.equal((await call("POST", `/api/bookings/${a.key}/cancel`, consumer)).status, 200);
  assert.deepEqual(await reserved(), { openHolds: 1, reservedMinutes: String(COST) });
  assert.equal((await call("GET", `/api/bookings/${b.key}/escrow`, consumer)).body.escrow.status, "RESERVED");
  assert.equal((await call("GET", "/api/bookings/reserved-credits")).status, 401);
  // A provider holds nothing as a provider.
  assert.deepEqual((await call("GET", "/api/bookings/reserved-credits", b.provider.id)).body.reserved, { openHolds: 0, reservedMinutes: "0" });
});

// --- types, privileges and defaults ---
test("the TypeScript status list matches the PostgreSQL enum exactly", async () => {
  const { rows } = await owner.query("SELECT unnest(enum_range(NULL::tv.booking_status))::text AS s");
  assert.deepEqual(rows.map((r) => r.s), [...bookingStatuses]);
});

test("the API role can run only the intended functions, and PUBLIC none of them", async () => {
  const { rows } = await owner.query(
    `SELECT p.proname, p.prosecdef, p.provolatile, p.proconfig::text AS cfg,
            has_function_privilege('tv_runtime', p.oid, 'EXECUTE') AS runtime,
            has_function_privilege('tv_worker', p.oid, 'EXECUTE') AS worker,
            EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE a.grantee = 0) AS public_exec
     FROM pg_proc p WHERE p.pronamespace = 'tv'::regnamespace`,
  );
  const byName = new Map(rows.map((r) => [r.proname as string, r]));
  for (const name of ["cancel_booking", "booking_history", "booking_completion", "booking_escrow", "reserved_credits", "booking_cancellation"]) {
    const f = byName.get(name);
    assert.ok(f, name);
    assert.equal(f.runtime, true, name + " is for the API role");
    assert.equal(f.public_exec, false, name + " must not be executable by PUBLIC");
    assert.equal(f.prosecdef, true, name);
    assert.ok(f.cfg.includes("search_path=pg_catalog, tv, pg_temp") && f.cfg.includes("TimeZone=UTC"), name);
  }
  for (const name of ["booking_history", "booking_completion", "booking_escrow", "reserved_credits", "bookings_due"]) {
    assert.ok(["s"].includes(byName.get(name)!.provolatile), name + " is read-only (STABLE)");
  }
  for (const name of ["act", "settle", "book", "post", "gate", "sweep", "audit", "history"]) {
    assert.equal(byName.get(name)!.runtime, false, name + " stays private");
  }
  await assert.rejects(runtimePool.query("SELECT tv.act(NULL, gen_random_uuid(), 'tick')"), (e: { code?: string }) => e.code === "42501");
  await assert.rejects(runtimePool.query("SELECT * FROM tv.credit_reservations"), (e: { code?: string }) => e.code === "42501");
  // Settlement belongs to the worker's own role (migration 025): the API role can no longer trigger it.
  for (const name of ["bookings_due", "run_due_booking", "wishes_due", "run_due_wish"]) {
    assert.equal(byName.get(name)!.runtime, false, name + " is not for the API role");
    assert.equal(byName.get(name)!.worker, true, name + " is for the worker role");
    assert.equal(byName.get(name)!.public_exec, false, name);
  }
  await assert.rejects(runtimePool.query("SELECT tv.run_due_booking($1)", [randomUUID()]), (e: { code?: string }) => e.code === "42501");
  await assert.rejects(runtimePool.query("SELECT * FROM tv.bookings_due(10)"), (e: { code?: string }) => e.code === "42501");
  await assert.rejects(workerPool.query("SELECT tv.run_due_booking($1)", [randomUUID()]), (e: { code?: string }) => e.code === "P0002", "an unknown booking is a normal error");
  await assert.rejects(workerPool.query("SELECT * FROM tv.bookings_due(0)"), (e: { message?: string }) => e.message === "paging");
});

test("a function created later by the owner is not executable by PUBLIC (default privileges)", async () => {
  const client = await owner.connect();
  try {
    await client.query("BEGIN");
    await client.query("CREATE FUNCTION tv.privilege_probe() RETURNS int LANGUAGE sql AS 'SELECT 1'");
    const { rows } = await client.query("SELECT has_function_privilege('public', 'tv.privilege_probe()', 'EXECUTE') AS p, has_function_privilege('tv_runtime', 'tv.privilege_probe()', 'EXECUTE') AS r");
    assert.deepEqual(rows[0], { p: false, r: false });
  } finally {
    await client.query("ROLLBACK");
    client.release();
  }
});
