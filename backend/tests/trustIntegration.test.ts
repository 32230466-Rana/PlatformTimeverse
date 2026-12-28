// Cross-module checks for the trust and communication SQL (reports, disputes, reviews, messages,
// notifications, audit) against the wallet, booking and escrow modules. These go through the runtime
// role's real entry points. Needs an isolated PostgreSQL 17 with every migration applied:
//   TV_TEST_PORT=5434 TV_TEST_OWNER_PASSWORD=... TV_TEST_RUNTIME_PASSWORD=... node --test tests/trustIntegration.test.ts
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { after, test } from "node:test";
import {
  balanceOf, call, COST, create, escrowOf, expectConsistent, finish, ledgerFor, newUser, owner, runtimePool,
  shutdown, statusOf,
} from "./support.ts";

after(shutdown);

const ended = async () => {
  const b = await create({ startInMs: 5 * 3_600_000, accept: true });
  await finish(b.key);
  return b;
};
const report = (actor: string, booking: string, body = "it did not happen") =>
  runtimePool.query("SELECT tv.submit_report($1, $2, 'SERVICE_NOT_COMPLETED', $3) AS r", [actor, booking, body]);
const resolve = (actor: string, booking: string, award: number, occurred = true, notes = "split") =>
  runtimePool.query("SELECT tv.resolve_dispute($1, $2, $3, $4, $5) AS r", [actor, booking, award, occurred, notes]);

/** A booking that has been reported through submit_report: DISPUTED with a FROZEN hold. */
async function disputed() {
  const b = await ended();
  await runtimePool.query("SELECT tv.submit_report($1, $2, 'SERVICE_NOT_COMPLETED', 'it did not happen')", [b.consumer, b.key]);
  assert.equal(await statusOf(b.key), "DISPUTED");
  return b;
}

// --- reports and resolutions settle money only through act() ---
test("a report freezes the hold without moving any minutes, and an admin resolution settles it exactly once", async () => {
  const { consumer, provider, key } = await ended();
  const admin = await newUser(0, "ADMIN");
  const before = [await balanceOf(consumer), await balanceOf(provider.id)];

  await report(consumer, key);
  assert.equal(await statusOf(key), "DISPUTED");
  assert.equal((await escrowOf(key)).status, "FROZEN");
  assert.deepEqual([await balanceOf(consumer), await balanceOf(provider.id)], before, "a report moves no minutes");

  const first = await resolve(admin, key, 5);
  assert.ok(first.rows[0].r, "a summary comes back");
  assert.equal(await statusOf(key), "COMPLETED");
  assert.deepEqual(await escrowOf(key).then((e) => [e.status, e.provider, e.refunded]), ["SPLIT", 5, COST - 5]);
  assert.equal(await balanceOf(provider.id), "5");
  assert.equal(await balanceOf(consumer), String(120 - COST + (COST - 5)));
  assert.deepEqual((await ledgerFor(key)).map((l) => [l.type, l.amount]), [["RESERVATION", -COST], ["RELEASE", 5], ["REFUND", COST - 5]]);

  // A second resolution (a retry or a second admin) must not pay anyone again.
  await assert.rejects(resolve(admin, key, 5));
  await assert.rejects(resolve(await newUser(0, "ADMIN"), key, COST, false));
  assert.equal((await ledgerFor(key)).length, 3, "no further ledger rows");
  await expectConsistent([consumer, provider.id, admin], key);
});

test("only an administrator who is not a party can resolve, and the award cannot exceed the hold", async () => {
  const { consumer, provider, key } = await disputed();
  const outsider = await newUser();
  const admin = await newUser(0, "ADMIN");
  for (const who of [consumer, provider.id, outsider]) {
    await assert.rejects(resolve(who, key, 5), `${who} is not an administrator`);
  }
  await assert.rejects(resolve(admin, key, COST + 1), "award above the hold");
  await assert.rejects(resolve(admin, key, -1), "negative award");
  assert.equal(await statusOf(key), "DISPUTED", "nothing changed");
  assert.equal((await escrowOf(key)).status, "FROZEN");

  // An administrator who is also a party to the booking may not decide their own dispute.
  await owner.query("UPDATE tv.users SET role = 'ADMIN' WHERE id = $1", [provider.id]);
  await assert.rejects(resolve(provider.id, key, COST), "a party cannot resolve their own dispute");
  await owner.query("UPDATE tv.users SET role = 'USER' WHERE id = $1", [provider.id]);

  await resolve(admin, key, 0, false, "no service");
  assert.deepEqual(await escrowOf(key).then((e) => [e.provider, e.refunded]), [0, COST], "the consumer is refunded in full");
  await expectConsistent([consumer, provider.id], key);
});

test("outsiders and the wrong status cannot open a report, and a user reports a booking only once", async () => {
  const { consumer, provider, key } = await ended();
  const outsider = await newUser();
  await assert.rejects(report(outsider, key), "not a party");
  await report(provider.id, key, "the consumer was rude");
  await assert.rejects(report(provider.id, key, "again"), "one report per party");
  const early = await create({ startInMs: 3 * 24 * 3_600_000, accept: true });
  await assert.rejects(report(early.consumer, early.key), "the session has not happened yet");
  assert.equal(await statusOf(early.key), "CONFIRMED");
  await expectConsistent([consumer, provider.id, early.consumer], key);
});

// --- lock ordering: the global write lock first, row locks second (as act() does) ---
async function waitingBehindLock(run: () => Promise<unknown>, bookingId: string, blocker: string) {
  const holder = await owner.connect();
  try {
    await holder.query("BEGIN");
    await holder.query("SELECT tv.gate($1)", [blocker]); // a money path holds the global write lock
    const started = run().then(() => "done", (e: Error) => "failed: " + e.message);
    await delay(400);
    // While it waits, it must not hold the booking row: a money path under the lock needs that row.
    const probe = await owner.connect();
    try {
      await probe.query("BEGIN");
      await probe.query("SET LOCAL lock_timeout = '300ms'");
      const row = await probe.query("SELECT id FROM tv.bookings WHERE id = $1 FOR UPDATE NOWAIT", [bookingId]);
      assert.equal(row.rowCount, 1, "the booking row is free while the dispute call waits for the write lock");
    } finally {
      await probe.query("ROLLBACK");
      probe.release();
    }
    await holder.query("COMMIT");
    return await started;
  } finally {
    holder.release();
  }
}

test("submit_report waits for the global write lock before it locks the booking", async () => {
  const { consumer, key } = await ended();
  const blocker = await newUser();
  const result = await waitingBehindLock(() => report(consumer, key), key, blocker);
  assert.equal(result, "done");
  assert.equal(await statusOf(key), "DISPUTED");
});

test("resolve_dispute waits for the global write lock before it locks the booking or the hold", async () => {
  const { key } = await disputed();
  const admin = await newUser(0, "ADMIN");
  const blocker = await newUser();
  const result = await waitingBehindLock(() => resolve(admin, key, 5), key, blocker);
  assert.equal(result, "done");
  assert.equal(await statusOf(key), "COMPLETED");
});

test("concurrent resolutions of one dispute pay exactly once and never deadlock", async () => {
  const { consumer, provider, key } = await disputed();
  const admins = await Promise.all([newUser(0, "ADMIN"), newUser(0, "ADMIN"), newUser(0, "ADMIN")]);
  const results = await Promise.allSettled(admins.map((a) => resolve(a, key, 6)));
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1, "exactly one resolution wins");
  for (const r of results) {
    if (r.status === "rejected") assert.notEqual((r.reason as { code?: string }).code, "40P01", "no deadlock");
  }
  assert.equal((await ledgerFor(key)).length, 3);
  await expectConsistent([consumer, provider.id], key);
});

test("a report racing a cancel or a confirmation leaves one consistent outcome and no deadlock", async () => {
  const { consumer, provider, key } = await ended();
  const settled = await Promise.allSettled([
    report(consumer, key),
    call("POST", `/api/bookings/${key}/confirm`, provider.id),
    call("POST", `/api/bookings/${key}/no-report`, provider.id),
  ]);
  for (const r of settled) {
    if (r.status === "rejected") assert.notEqual((r.reason as { code?: string }).code, "40P01", "no deadlock");
  }
  assert.ok(["DISPUTED", "AWAITING_COMPLETION", "COMPLETED"].includes(await statusOf(key)));
  await expectConsistent([consumer, provider.id], key);
});

// --- reviews and messages respect the booking life cycle ---
test("a review needs a completed booking, a party to it, and is accepted once", async () => {
  const { consumer, provider, key } = await ended();
  const outsider = await newUser();
  const review = (who: string) => runtimePool.query("SELECT tv.submit_review($1, $2, 5, 'great') AS r", [who, key]);
  await assert.rejects(review(consumer), "not completed yet");
  await owner.query("SELECT tv.act($1, $2, 'confirm')", [consumer, key]);
  await owner.query("SELECT tv.act($1, $2, 'confirm')", [provider.id, key]);
  await owner.query("UPDATE tv.bookings SET report_deadline = now() - interval '1 minute' WHERE id = $1", [key]);
  await owner.query("SELECT tv.act(NULL, $1, 'tick')", [key]);
  assert.equal(await statusOf(key), "COMPLETED");
  await assert.rejects(review(outsider), "not a party");
  await review(consumer);
  await assert.rejects(review(consumer), "one review per party");
  await expectConsistent([consumer, provider.id], key);
});

test("messages stay between the two parties, and a dispute does not let anyone else read them", async () => {
  const { consumer, provider, key } = await ended();
  const outsider = await newUser();
  const admin = await newUser(0, "ADMIN");
  const conversation = await runtimePool.query("SELECT tv.conversation_for_booking($1, $2) AS c", [consumer, key]);
  const id = conversation.rows[0].c?.id ?? conversation.rows[0].c?.conversationId;
  assert.ok(id, "the parties have a conversation for the booking");
  await runtimePool.query("SELECT tv.send_message($1, $2, 'hello')", [consumer, id]);
  await assert.rejects(runtimePool.query("SELECT tv.send_message($1, $2, 'hi')", [outsider, id]));
  await assert.rejects(runtimePool.query("SELECT tv.messages_for($1, $2, 10, NULL)", [outsider, id]));
  await assert.rejects(runtimePool.query("SELECT tv.dispute_messages($1, $2, 10, NULL)", [consumer, key]), "not an admin");
  await assert.rejects(runtimePool.query("SELECT tv.dispute_messages($1, $2, 10, NULL)", [admin, key]), "no dispute yet");
  void provider;
});
