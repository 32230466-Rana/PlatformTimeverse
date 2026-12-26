// Wish Tree: create, view, contribute, cancel, wish-funded bookings, expiry and refunds, through the
// real routes, the real database functions and the real worker. Needs an isolated PostgreSQL 17 with
// every migration applied:
//   TV_TEST_PORT=5434 TV_TEST_OWNER_PASSWORD=... TV_TEST_RUNTIME_PASSWORD=... node --test tests/wish.test.ts
import assert from "node:assert/strict";
import { disabledCode } from "./twoFactorFixture.ts";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import {
  balanceOf, call, category, COST, expectConsistent, finish, fixture, newProvider, newUser, owner, runtimePool,
  shutdown, workerPool,
} from "./support.ts";
import { wishStatuses } from "../wish/wishValidation.ts";
import { processAllDue, processDueWishes } from "../worker/duePasses.ts";
import { startWorkerLoop } from "../worker/workerLoop.ts";

after(shutdown);

const key = (id: string = randomUUID()) => ({ "idempotency-key": id });
const wishBody = (extra: object = {}) => ({ categoryId: category, title: "Learn guitar", description: "Lessons for a year", targetMinutes: 60, ...extra });
const newWish = async (target = 60, extra: object = {}) => {
  const wisher = await newUser();
  const response = await call("POST", "/api/wishes", wisher, wishBody({ targetMinutes: target, ...extra }));
  assert.equal(response.status, 201, response.text);
  return { wisher, id: response.body.wish.id as string };
};
const give = (donor: string, wish: string, amount: number | string, id: string = randomUUID()) =>
  call("POST", `/api/wishes/${wish}/contributions`, donor, { amountMinutes: amount }, key(id));
const donor = () => newUser(120);
/** Sets a wallet to an exact balance through a fixture ledger row, so balance and ledger still agree. */
const setBalance = async (user: string, to: number | string) => {
  const have = BigInt((await owner.query("SELECT balance_minutes FROM tv.wallets WHERE user_id = $1", [user])).rows[0].balance_minutes);
  const diff = BigInt(to) - have;
  const sink = (await newWish(10, { title: "ledger fixture" })).id; // a throw-away wish only to own a contribution row for the ledger entry
  const id = randomUUID();
  const size = (diff < 0n ? -diff : diff).toString();
  await fixture("INSERT INTO tv.wish_contributions(id, wish_id, donor_id, amount_minutes, consumed_minutes) VALUES ($1, $2, $3, $4, $4)", [id, sink, user, size]);
  await fixture("UPDATE tv.wallets SET balance_minutes = $2 WHERE user_id = $1", [user, String(to)]);
  await fixture(
    "INSERT INTO tv.wallet_transactions(wallet_id, operation_id, idempotency_key, type, amount_minutes, balance_after, contribution_id) SELECT id, gen_random_uuid(), gen_random_uuid(), $2::tv.transaction_type, $3, $4, $5 FROM tv.wallets WHERE user_id = $1",
    [user, diff < 0n ? "DONATION_SENT" : "DONATION_REFUND", diff.toString(), String(to), id],
  );
};
const row = async (id: string) => (await owner.query("SELECT * FROM tv.wish_requests WHERE id = $1", [id])).rows[0];
const ageFundraising = (id: string) => fixture("UPDATE tv.wish_requests SET fundraising_deadline = now() - interval '1 minute' WHERE id = $1", [id]);
const ageBooking = (id: string) => fixture("UPDATE tv.wish_requests SET booking_deadline = now() - interval '1 minute' WHERE id = $1", [id]);
const total = async (users: string[]) =>
  Number((await owner.query("SELECT coalesce(sum(balance_minutes),0) AS t FROM tv.wallets WHERE user_id = ANY($1)", [users])).rows[0].t);
const ledgerTypes = async (user: string) =>
  (await owner.query("SELECT t.type, t.amount_minutes::int AS amount FROM tv.wallet_transactions t JOIN tv.wallets w ON w.id = t.wallet_id WHERE w.user_id = $1 ORDER BY t.created_at, t.id", [user])).rows as Array<{ type: string; amount: number }>;

/** Every contribution of a closed wish is fully accounted for: used + given back = given. */
async function expectAccounted(wish: string) {
  const { rows } = await owner.query("SELECT amount_minutes, consumed_minutes, refunded_minutes FROM tv.wish_contributions WHERE wish_id = $1", [wish]);
  for (const r of rows) assert.equal(Number(r.consumed_minutes) + Number(r.refunded_minutes), Number(r.amount_minutes));
}

// A wish that already holds 60 funded minutes and one booking request paid by it.
async function fundedWishWithBooking(opts: { accept?: boolean; target?: number } = {}) {
  const target = opts.target ?? 30;
  const { wisher, id } = await newWish(target);
  const d1 = await donor(); const d2 = await donor();
  assert.equal((await give(d1, id, target / 2)).status, 201);
  assert.equal((await give(d2, id, target / 2)).status, 201);
  assert.equal((await row(id)).status, "FUNDED");
  const provider = await newProvider();
  const bookingId = randomUUID();
  const made = await call("POST", "/api/bookings", wisher, {
    serviceId: provider.service, providerId: provider.id, startAt: new Date(Date.now() + 3 * 86_400_000).toISOString(), wishId: id,
  }, key(bookingId));
  assert.equal(made.status, 201, made.text);
  if (opts.accept) assert.equal((await call("POST", `/api/bookings/${bookingId}/accept`, provider.id)).status, 200);
  return { wisher, id, d1, d2, provider, bookingId };
}

// --- the status list matches the database ---
test("the wish status list matches the database enum", async () => {
  const { rows } = await owner.query("SELECT unnest(enum_range(NULL::tv.wish_status))::text AS s");
  assert.deepEqual(wishStatuses, rows.map((r) => r.s));
});

// --- create ---
test("a wish is created with a server-side deadline and starts fundraising", async () => {
  const wisher = await newUser();
  const created = await call("POST", "/api/wishes", wisher, wishBody({ title: "  Learn guitar  " }));
  assert.equal(created.status, 201);
  const w = created.body.wish;
  assert.deepEqual([w.status, w.targetMinutes, w.contributedMinutes, w.remainingMinutes, w.title, w.yours, w.extensionCount], ["FUNDRAISING", "60", "0", "60", "Learn guitar", true, 0]);
  const days = (new Date(w.fundraisingDeadline).getTime() - Date.now()) / 86_400_000;
  assert.ok(days > 29.9 && days < 30.1, "the deadline is 30 days away");
  assert.deepEqual([w.spentMinutes, w.consumedMinutes, w.refundedMinutes], ["0", "0", "0"]);
});

test("a wish is validated: no client deadline or status, sane text, positive whole target, real category", async () => {
  const wisher = await newUser();
  const bad: object[] = [
    {}, { ...wishBody(), status: "FUNDED" }, { ...wishBody(), fundraisingDeadline: "2030-01-01T00:00:00Z" }, { ...wishBody(), userId: randomUUID() },
    wishBody({ categoryId: "x" }), wishBody({ title: "" }), wishBody({ title: "   " }), wishBody({ title: "a".repeat(151) }),
    wishBody({ title: "a\u0000b" }), wishBody({ description: "" }), wishBody({ description: "a".repeat(2001) }), wishBody({ description: "x\u0000" }),
    wishBody({ targetMinutes: 0 }), wishBody({ targetMinutes: -5 }), wishBody({ targetMinutes: 1.5 }), wishBody({ targetMinutes: "abc" }),
    wishBody({ targetMinutes: "060" }), wishBody({ targetMinutes: "1e3" }), wishBody({ targetMinutes: "1".repeat(16) }), wishBody({ targetMinutes: null }),
    wishBody({ targetMinutes: true }), wishBody({ targetMinutes: [60] }), wishBody({ title: 5 }),
  ];
  for (const body of bad) {
    const r = await call("POST", "/api/wishes", wisher, body);
    assert.equal(r.status, 400, JSON.stringify(body) + " -> " + r.text);
    assert.equal(r.body.code, "VALIDATION_ERROR");
  }
  assert.equal((await owner.query("SELECT count(*) FROM tv.wish_requests WHERE user_id = $1", [wisher])).rows[0].count, "0");
  const unknown = await call("POST", "/api/wishes", wisher, wishBody({ categoryId: randomUUID() }));
  assert.deepEqual([unknown.status, unknown.body.code], [422, "CATEGORY_NOT_FOUND"]);
  assert.equal((await call("POST", "/api/wishes", undefined, wishBody())).status, 401);
  // The largest accepted target is exact.
  const max = await call("POST", "/api/wishes", wisher, wishBody({ targetMinutes: "999999999999999" }));
  assert.equal(max.status, 201);
  assert.equal(max.body.wish.targetMinutes, "999999999999999");
});

test("one active wish per user, a cooldown after it closes, and a disabled user cannot wish", async () => {
  const { wisher, id } = await newWish();
  const second = await call("POST", "/api/wishes", wisher, wishBody());
  assert.deepEqual([second.status, second.body.code], [409, "ACTIVE_WISH_EXISTS"]);

  // Several simultaneous creations by one user: exactly one wins.
  const racer = await newUser();
  const results = await Promise.all(Array.from({ length: 6 }, () => call("POST", "/api/wishes", racer, wishBody())));
  assert.deepEqual(results.map((r) => r.status).sort(), [201, 409, 409, 409, 409, 409]);

  assert.equal((await call("POST", `/api/wishes/${id}/cancel`, wisher)).status, 200);
  const again = await call("POST", "/api/wishes", wisher, wishBody());
  assert.deepEqual([again.status, again.body.code], [409, "WISH_COOLDOWN"]);

  const off = await newUser();
  await owner.query("UPDATE tv.users SET is_active = false WHERE id = $1", [off]);
  const refused = await call("POST", "/api/wishes", off, wishBody());
  assert.deepEqual([refused.status, refused.body.code], [403, await disabledCode(owner)]);
});

// --- view and list ---
test("anyone signed in can see a wish; only the owner sees spent, consumed and refunded; donors are only counted", async () => {
  const { wisher, id } = await newWish();
  const d = await donor();
  await give(d, id, 20);
  const other = await newUser();
  const asOther = (await call("GET", `/api/wishes/${id}`, other)).body.wish;
  assert.deepEqual([asOther.yours, asOther.contributedMinutes, asOther.contributorCount, asOther.remainingMinutes], [false, "20", 1, "40"]);
  for (const f of ["spentMinutes", "consumedMinutes", "refundedMinutes", "userId", "ownerId"]) assert.equal(f in asOther, false, f);
  assert.equal(JSON.stringify(asOther).includes(d), false, "the donor's id is never shown");
  const asOwner = (await call("GET", `/api/wishes/${id}`, wisher)).body.wish;
  assert.deepEqual([asOwner.yours, asOwner.spentMinutes], [true, "0"]);

  assert.equal((await call("GET", `/api/wishes/${id}`, undefined)).status, 401);
  assert.equal((await call("GET", `/api/wishes/${randomUUID()}`, other)).status, 404);
  assert.equal((await call("GET", "/api/wishes/not-a-uuid", other)).status, 400);
});

test("wishes are listed newest first with filters and strict paging", async () => {
  const a = await newWish(); const b = await newWish();
  const viewer = await newUser();
  const all = await call("GET", "/api/wishes?limit=100", viewer);
  assert.equal(all.status, 200);
  const ids = all.body.wishes.map((w: { id: string }) => w.id);
  assert.ok(ids.indexOf(b.id) < ids.indexOf(a.id), "newest first");

  const mine = await call("GET", "/api/wishes?mine=true", a.wisher);
  assert.deepEqual(mine.body.wishes.map((w: { id: string }) => w.id), [a.id]);
  assert.equal((await call("GET", "/api/wishes?mine=true", viewer)).body.wishes.length, 0);

  const paged = await call("GET", "/api/wishes?limit=1&offset=0", viewer);
  assert.deepEqual([paged.body.wishes.length, paged.body.pagination.hasMore], [1, true]);
  const cancelled = await call("GET", "/api/wishes?status=CANCELLED&limit=100", viewer);
  assert.ok(cancelled.body.wishes.every((w: { status: string }) => w.status === "CANCELLED"));
  assert.equal((await call("GET", `/api/wishes?categoryId=${randomUUID()}`, viewer)).body.wishes.length, 0);

  for (const q of ["limit=0", "limit=101", "limit=1.5", "offset=-1", "status=NOPE", "mine=yes", "categoryId=x", "extra=1", "limit=%201"]) {
    assert.equal((await call("GET", "/api/wishes?" + q, viewer)).status, 400, q);
  }
});

// --- contribute ---
test("a contribution moves minutes from the donor's wallet into the wish, once", async () => {
  const { id } = await newWish(60);
  const d = await donor();
  const made = await give(d, id, 25);
  assert.equal(made.status, 201);
  assert.deepEqual([made.body.wish.contributedMinutes, made.body.wish.remainingMinutes, made.body.wish.status], ["25", "35", "FUNDRAISING"]);
  assert.deepEqual([made.body.contribution.amountMinutes, made.body.contribution.consumedMinutes, made.body.contribution.refundedMinutes, made.body.contribution.stillInWishMinutes], ["25", "0", "0", "25"]);
  assert.equal(await balanceOf(d), "95");
  assert.deepEqual(await ledgerTypes(d), [{ type: "INITIAL_CREDIT", amount: 120 }, { type: "DONATION_SENT", amount: -25 }]);
  await expectConsistent([d]);

});

test("a contribution is validated, and the owner, strangers' limits and balance rules hold", async () => {
  const { wisher, id } = await newWish(60);
  const d = await donor();
  await setBalance(d, 10);
  const k = () => key();
  for (const body of [{}, { amountMinutes: 0 }, { amountMinutes: -1 }, { amountMinutes: 1.5 }, { amountMinutes: "x" }, { amountMinutes: "010" }, { amountMinutes: 5, donorId: randomUUID() }, { amount: 5 }]) {
    const r = await call("POST", `/api/wishes/${id}/contributions`, d, body, k());
    assert.equal(r.status, 400, JSON.stringify(body));
  }
  const badKeys: Array<Record<string, string>> = [{}, { "idempotency-key": "nope" }];
  for (const headers of badKeys) {
    assert.equal((await call("POST", `/api/wishes/${id}/contributions`, d, { amountMinutes: 5 }, headers)).status, 400);
  }
  assert.equal((await call("POST", `/api/wishes/${id}/contributions`, undefined, { amountMinutes: 5 }, k())).status, 401);

  const insufficient = await give(d, id, 11);
  assert.deepEqual([insufficient.status, insufficient.body.code], [409, "INSUFFICIENT_CREDIT"]);
  const own = await give(wisher, id, 1);
  assert.deepEqual([own.status, own.body.code], [409, "WISH_NOT_OPEN"], "you cannot fund your own wish");
  const missing = await give(d, randomUUID(), 1);
  assert.deepEqual([missing.status, missing.body.code], [404, "WISH_NOT_FOUND"]);
  assert.equal(await balanceOf(d), "10");
  assert.equal((await row(id)).status, "FUNDRAISING");
  assert.equal((await owner.query("SELECT count(*) FROM tv.wish_contributions WHERE wish_id = $1", [id])).rows[0].count, "0");

  const off = await donor(); await owner.query("UPDATE tv.users SET is_active = false WHERE id = $1", [off]);
  assert.equal((await give(off, id, 1)).status, 403);
});

test("a resent contribution is safe: one debit, one contribution, and a reused key is refused", async () => {
  const { id } = await newWish(60);
  const d = await donor(); const other = await donor();
  const k = randomUUID();
  const first = await give(d, id, 20, k);
  const again = await give(d, id, 20, k);
  assert.deepEqual([first.status, again.status], [201, 201]);
  assert.equal(again.body.contribution.id, k);
  assert.equal(await balanceOf(d), "100");
  assert.equal((await owner.query("SELECT count(*) FROM tv.wish_contributions WHERE wish_id = $1", [id])).rows[0].count, "1");

  const different = await give(d, id, 21, k);
  assert.deepEqual([different.status, different.body.code], [409, "REQUEST_ID_REUSED"]);
  const stolen = await give(other, id, 20, k);
  assert.deepEqual([stolen.status, stolen.body.code], [409, "REQUEST_ID_REUSED"], "another user cannot replay or probe the key");
  assert.equal(await balanceOf(other), "120");

  // Many identical requests arriving together still charge once.
  const burstKey = randomUUID();
  const burst = await Promise.all(Array.from({ length: 8 }, () => give(d, id, 5, burstKey)));
  assert.ok(burst.every((r) => r.status === 201));
  assert.equal(await balanceOf(d), "95");
  assert.equal((await owner.query("SELECT count(*) FROM tv.wish_contributions WHERE id = $1", [burstKey])).rows[0].count, "1");
  await expectConsistent([d, other]);
});

test("the target is enforced: no over-funding, and reaching it funds the wish", async () => {
  const { id } = await newWish(50);
  const [a, b] = [await donor(), await donor()];
  assert.equal((await give(a, id, 30)).status, 201);
  const over = await give(b, id, 21);
  assert.deepEqual([over.status, over.body.code], [409, "WISH_OVERFUNDED"]);
  assert.equal(await balanceOf(b), "120");
  const last = await give(b, id, 20);
  assert.equal(last.body.wish.status, "FUNDED");
  assert.ok(last.body.wish.fundedAt && last.body.wish.bookingDeadline);
  const days = (new Date(last.body.wish.bookingDeadline).getTime() - Date.now()) / 86_400_000;
  assert.ok(days > 6.9 && days < 7.1, "7 days to spend it");
  const late = await give(a, id, 1);
  assert.deepEqual([late.status, late.body.code], [409, "WISH_NOT_OPEN"]);
  await expectConsistent([a, b]);
});

test("simultaneous contributions never exceed the target or double-spend a wallet", async () => {
  const { id } = await newWish(50);
  const donors = await Promise.all(Array.from({ length: 12 }, () => donor()));
  const results = await Promise.all(donors.map((d) => give(d, id, 10)));
  const ok = results.filter((r) => r.status === 201).length;
  assert.equal(ok, 5, "exactly five gifts of 10 fit into 50");
  assert.ok(results.filter((r) => r.status !== 201).every((r) => [409].includes(r.status)));
  const w = await row(id);
  assert.equal(w.status, "FUNDED");
  assert.equal((await owner.query("SELECT sum(amount_minutes) AS t FROM tv.wish_contributions WHERE wish_id = $1", [id])).rows[0].t, "50");
  assert.equal(await total(donors), 12 * 120 - 50);
  await expectConsistent(donors);

});

test("one donor cannot spend the same minutes on two wishes at once", async () => {
  const a = await newWish(100); const b = await newWish(100);
  const d = await donor();
  await setBalance(d, 30);
  const results = await Promise.all([give(d, a.id, 20), give(d, b.id, 20), give(d, a.id, 20), give(d, b.id, 20)]);
  assert.equal(results.filter((r) => r.status === 201).length, 1);
  assert.equal(Number(await balanceOf(d)), 10);
});

// --- my contributions ---
test("a donor sees only their own contributions, and the owner sees none of them", async () => {
  const { wisher, id } = await newWish(100);
  const [a, b] = [await donor(), await donor()];
  await give(a, id, 10); await give(a, id, 15); await give(b, id, 5);
  const mine = await call("GET", `/api/wishes/${id}/contributions`, a);
  assert.deepEqual(mine.body.contributions.map((c: { amountMinutes: string }) => c.amountMinutes), ["15", "10"]);
  assert.ok(mine.body.contributions.every((c: { wishId: string }) => c.wishId === id));
  assert.equal((await call("GET", `/api/wishes/${id}/contributions`, wisher)).body.contributions.length, 0);
  assert.equal((await call("GET", `/api/wishes/${randomUUID()}/contributions`, a)).status, 404);
  const everywhere = await call("GET", "/api/wishes/my-contributions?limit=1", a);
  assert.deepEqual([everywhere.body.contributions.length, everywhere.body.pagination.hasMore], [1, true]);
  assert.equal((await call("GET", "/api/wishes/my-contributions?limit=0", a)).status, 400);
});

// --- cancel ---
test("cancelling a wish returns every contribution; only the owner can, and a resend is harmless", async () => {
  const { wisher, id } = await newWish(100);
  const [a, b] = [await donor(), await donor()];
  await give(a, id, 30); await give(b, id, 25);
  const before = await total([a, b, wisher]);

  const stranger = await call("POST", `/api/wishes/${id}/cancel`, a);
  assert.deepEqual([stranger.status, stranger.body.code], [404, "WISH_NOT_FOUND"]);
  assert.equal((await row(id)).status, "FUNDRAISING");

  const cancelled = await call("POST", `/api/wishes/${id}/cancel`, wisher);
  assert.equal(cancelled.status, 200);
  assert.deepEqual([cancelled.body.wish.status, cancelled.body.wish.refundedMinutes, cancelled.body.wish.consumedMinutes], ["CANCELLED", "55", "0"]);
  assert.ok(cancelled.body.wish.closedAt);
  assert.deepEqual([await balanceOf(a), await balanceOf(b)], ["120", "120"]);
  assert.equal(await total([a, b, wisher]), before + 55);
  assert.deepEqual((await ledgerTypes(a)).map((l) => l.type), ["INITIAL_CREDIT", "DONATION_SENT", "DONATION_REFUND"]);
  await expectAccounted(id); await expectConsistent([a, b, wisher]);

  assert.equal((await call("POST", `/api/wishes/${id}/cancel`, wisher)).status, 200, "a resent cancel is a no-op");
  assert.equal((await owner.query("SELECT count(*) FROM tv.wallet_transactions WHERE type = 'DONATION_REFUND' AND contribution_id IN (SELECT id FROM tv.wish_contributions WHERE wish_id = $1)", [id])).rows[0].count, "2");
  const late = await give(a, id, 1);
  assert.deepEqual([late.status, late.body.code], [409, "WISH_NOT_OPEN"]);
  assert.equal((await call("POST", `/api/wishes/${id}/cancel`, wisher, { x: 1 })).status, 400);
  assert.equal((await call("POST", `/api/wishes/${randomUUID()}/cancel`, wisher)).status, 404);
});

test("simultaneous cancel and contribute: either the gift is refunded or it never happens", async () => {
  const { wisher, id } = await newWish(100);
  const donors = await Promise.all(Array.from({ length: 5 }, () => donor()));
  await Promise.all([call("POST", `/api/wishes/${id}/cancel`, wisher), ...donors.map((d) => give(d, id, 10))]);
  assert.equal((await row(id)).status, "CANCELLED");
  assert.equal(await total(donors), 5 * 120, "nobody lost minutes");
  await expectAccounted(id); await expectConsistent([...donors, wisher]);
});

// --- wish-funded bookings ---
test("a wish pays for a booking that completes: the provider is paid from the wish and the rest goes back pro rata", async () => {
  const { wisher, id, d1, d2, provider, bookingId } = await fundedWishWithBooking({ accept: true, target: 30 });
  const before = await total([wisher, d1, d2, provider.id]);
  assert.equal((await call("GET", `/api/wishes/${id}`, wisher)).body.wish.spentMinutes, String(COST));

  // The wish is still open for bookings, so the worker leaves it alone.
  await processAllDue();
  assert.equal((await row(id)).status, "IN_USE");

  await finish(bookingId);
  await processAllDue(); // CONFIRMED -> AWAITING_COMPLETION
  for (const user of [provider.id, wisher]) assert.equal((await call("POST", `/api/bookings/${bookingId}/confirm`, user)).status, 200);
  for (const user of [provider.id, wisher]) assert.equal((await call("POST", `/api/bookings/${bookingId}/no-report`, user)).status, 200);
  assert.equal((await owner.query("SELECT status FROM tv.bookings WHERE id = $1", [bookingId])).rows[0].status, "COMPLETED");
  assert.equal(await balanceOf(provider.id), String(COST));
  assert.equal(await balanceOf(wisher), "0", "the wisher never paid from the wallet");

  // Half the wish was used. The booking deadline passes: the wish completes and gives the rest back.
  await ageBooking(id);
  const pass = await processAllDue();
  assert.deepEqual([pass.wishes.processed, pass.wishes.failed], [1, 0]);
  const closed = (await call("GET", `/api/wishes/${id}`, wisher)).body.wish;
  assert.deepEqual([closed.status, closed.consumedMinutes, closed.refundedMinutes, closed.spentMinutes], ["COMPLETED", "15", "15", "15"]);
  await expectAccounted(id);
  const [r1, r2] = [Number(await balanceOf(d1)), Number(await balanceOf(d2))];
  assert.equal(r1 + r2, 240 - 15, "donors paid for exactly what was used");
  assert.deepEqual([r1, r2].sort(), [112, 113], "the odd minute is given to one donor, never lost");
  assert.equal(await total([wisher, d1, d2, provider.id]), before + 30, "the whole 30-minute pool went back into wallets (15 to the provider, 15 refunded); nothing was created or lost");
  await expectConsistent([wisher, d1, d2, provider.id], bookingId);

  // Running the worker again changes nothing.
  const snapshot = await total([wisher, d1, d2, provider.id]);
  assert.deepEqual([(await processAllDue()).wishes.processed, 0], [0, 0]);
  assert.equal(await total([wisher, d1, d2, provider.id]), snapshot);
});

test("an unanswered wish booking expires: the credit goes back into the wish, not the wallet", async () => {
  const { wisher, id, provider, bookingId } = await fundedWishWithBooking({ target: 30 });
  assert.equal((await call("GET", `/api/wishes/${id}`, wisher)).body.wish.spentMinutes, String(COST));
  await fixture(`UPDATE tv.bookings SET created_at = now() - interval '13 hours', acceptance_deadline = LEAST(start_at, now() - interval '1 hour') WHERE id = $1`, [bookingId]);
  const pass = await processAllDue();
  assert.equal(pass.bookings.failed, 0);
  assert.equal((await owner.query("SELECT status FROM tv.bookings WHERE id = $1", [bookingId])).rows[0].status, "EXPIRED");
  assert.equal(await balanceOf(wisher), "0", "no wallet refund for a wish booking");
  assert.equal(await balanceOf(provider.id), "0");
  const w = (await call("GET", `/api/wishes/${id}`, wisher)).body.wish;
  assert.deepEqual([w.status, w.spentMinutes], ["IN_USE", "0"], "the minutes are available again");
  // The pool can pay for another booking.
  const second = await newProvider();
  const again = await call("POST", "/api/bookings", wisher, {
    serviceId: second.service, providerId: second.id, startAt: new Date(Date.now() + 3 * 86_400_000).toISOString(), wishId: id,
  }, key());
  assert.equal(again.status, 201, again.text);
});

test("a wish that is never spent expires and every donor is refunded in full", async () => {
  const { wisher, id, d1, d2 } = await fundedWishWithBooking({ target: 30 });
  await call("POST", `/api/bookings/${(await owner.query("SELECT id FROM tv.bookings WHERE wish_id = $1", [id])).rows[0].id}/reject`, (await owner.query("SELECT provider_id FROM tv.bookings WHERE wish_id = $1", [id])).rows[0].provider_id);
  assert.equal((await call("GET", `/api/wishes/${id}`, wisher)).body.wish.spentMinutes, "0");
  await ageBooking(id);
  await processAllDue();
  const w = (await call("GET", `/api/wishes/${id}`, wisher)).body.wish;
  assert.deepEqual([w.status, w.refundedMinutes, w.consumedMinutes], ["EXPIRED", "30", "0"]);
  assert.deepEqual([await balanceOf(d1), await balanceOf(d2)], ["120", "120"]);
  await expectAccounted(id); await expectConsistent([wisher, d1, d2]);
});

test("a wish with an open booking is not closed, and a provider cancelling renews the booking deadline", async () => {
  const { wisher, id, d1, d2, provider, bookingId } = await fundedWishWithBooking({ accept: true, target: 30 });
  await ageBooking(id);
  assert.deepEqual((await owner.query("SELECT id FROM tv.wishes_due(200) WHERE id = $1", [id])).rows, [], "an open escrow keeps the wish out of the worker's list");
  await processAllDue();
  assert.equal((await row(id)).status, "IN_USE");
  const cancel = await call("POST", "/api/wishes/" + id + "/cancel", wisher);
  assert.deepEqual([cancel.status, cancel.body.code], [409, "WISH_HAS_OPEN_BOOKING"]);

  const cancelled = await call("POST", `/api/bookings/${bookingId}/cancel`, provider.id, {});
  assert.equal(cancelled.status, 200, cancelled.text);
  const w = await row(id);
  assert.equal(w.status, "IN_USE");
  const days = (new Date(w.booking_deadline).getTime() - Date.now()) / 86_400_000;
  assert.ok(days > 6.9 && days < 7.1, "a provider cancellation gives the wisher 7 more days");
  assert.equal((await call("GET", `/api/wishes/${id}`, wisher)).body.wish.spentMinutes, "0");
  await expectConsistent([wisher, d1, d2, provider.id], bookingId);
});

test("a wish that has paid for a booking cannot be cancelled", async () => {
  const { wisher, id, provider, bookingId } = await fundedWishWithBooking({ accept: true, target: 30 });
  await finish(bookingId);
  await processAllDue();
  for (const user of [provider.id, wisher]) await call("POST", `/api/bookings/${bookingId}/confirm`, user);
  for (const user of [provider.id, wisher]) await call("POST", `/api/bookings/${bookingId}/no-report`, user);
  const cancel = await call("POST", `/api/wishes/${id}/cancel`, wisher);
  assert.deepEqual([cancel.status, cancel.body.code], [409, "WISH_CANNOT_BE_CANCELLED"]);
});

test("wish bookings are limited: someone else's wish, an unfunded wish and an over-budget booking are refused", async () => {
  const { id, wisher } = await newWish(30);
  const provider = await newProvider();
  const thief = await newUser(120);
  const body = { serviceId: provider.service, providerId: provider.id, startAt: new Date(Date.now() + 3 * 86_400_000).toISOString(), wishId: id };
  assert.equal((await call("POST", "/api/bookings", wisher, body, key())).body.code, "WISH_UNAVAILABLE");
  const [a, b] = [await donor(), await donor()];
  await give(a, id, 15); await give(b, id, 15);
  assert.equal((await call("POST", "/api/bookings", thief, body, key())).body.code, "WISH_UNAVAILABLE");
  assert.equal((await call("POST", "/api/bookings", wisher, body, key())).status, 201);
  const second = await newProvider();
  const next = { ...body, serviceId: second.service, providerId: second.id, startAt: new Date(Date.now() + 4 * 86_400_000).toISOString() };
  assert.equal((await call("POST", "/api/bookings", wisher, next, key())).status, 201, "the second 15 minutes still fit");
  const third = await newProvider();
  const over = { ...body, serviceId: third.service, providerId: third.id, startAt: new Date(Date.now() + 5 * 86_400_000).toISOString() };
  assert.equal((await call("POST", "/api/bookings", wisher, over, key())).body.code, "WISH_UNAVAILABLE", "a third booking would be over the wish");
});

// --- worker: extension, expiry, refunds, repeat runs and recovery ---
test("a wish at least half funded gets one 30-day extension, then expires with refunds", async () => {
  const { wisher, id } = await newWish(60);
  const [a, b] = [await donor(), await donor()];
  await give(a, id, 20); await give(b, id, 10);
  await ageFundraising(id);
  assert.deepEqual((await processDueWishes()), { processed: 1, failed: 0, reachedLimit: false });
  let w = (await call("GET", `/api/wishes/${id}`, wisher)).body.wish;
  assert.deepEqual([w.status, w.extensionCount], ["FUNDRAISING", 1]);
  assert.ok(new Date(w.fundraisingDeadline).getTime() > Date.now() + 29 * 86_400_000, "30 more days");
  assert.deepEqual([await balanceOf(a), await balanceOf(b)], ["100", "110"]);
  assert.equal((await give(await donor(), id, 5)).status, 201, "still open for gifts");

  await ageFundraising(id);
  await processDueWishes();
  w = (await call("GET", `/api/wishes/${id}`, wisher)).body.wish;
  assert.deepEqual([w.status, w.refundedMinutes, w.extensionCount], ["EXPIRED", "35", 1]);
  assert.deepEqual([await balanceOf(a), await balanceOf(b)], ["120", "120"]);
  await expectAccounted(id);
});

test("a wish under half funded expires at once and everyone is refunded", async () => {
  const { wisher, id } = await newWish(60);
  const a = await donor();
  await give(a, id, 29);
  await ageFundraising(id);
  await processDueWishes();
  const w = (await call("GET", `/api/wishes/${id}`, wisher)).body.wish;
  assert.deepEqual([w.status, w.extensionCount, w.refundedMinutes], ["EXPIRED", 0, "29"]);
  assert.equal(await balanceOf(a), "120");
  const noOne = await newWish(60);
  await ageFundraising(noOne.id);
  await processDueWishes();
  assert.equal((await row(noOne.id)).status, "EXPIRED", "an empty wish also just closes");
});

test("running the worker twice, or many times at once, refunds exactly once", async () => {
  const wishes = [];
  for (let i = 0; i < 4; i++) {
    const w = await newWish(60);
    const donors = [await donor(), await donor(), await donor()];
    for (const d of donors) await give(d, w.id, 7);
    await ageFundraising(w.id);
    wishes.push({ ...w, donors });
  }
  const results = await Promise.all([processDueWishes(), processDueWishes(), processDueWishes(), processAllDue()]);
  assert.ok(results.every((r) => ("status" in r ? r.wishes.failed === 0 : r.failed === 0)));
  await processAllDue();
  for (const w of wishes) {
    assert.equal((await row(w.id)).status, "EXPIRED");
    assert.equal(await total(w.donors), 3 * 120);
    assert.equal((await owner.query("SELECT count(*) FROM tv.wallet_transactions WHERE type = 'DONATION_REFUND' AND contribution_id IN (SELECT id FROM tv.wish_contributions WHERE wish_id = $1)", [w.id])).rows[0].count, "3");
    await expectAccounted(w.id); await expectConsistent(w.donors);
  }
  assert.deepEqual(await processDueWishes(), { processed: 0, failed: 0, reachedLimit: false });
});

test("a wish that fails to settle is logged, retried, and does not block the others; the worker recovers after a restart", async () => {
  const bad = await newWish(60); const good = await newWish(60);
  const [a, b] = [await donor(), await donor()];
  await give(a, bad.id, 10); await give(b, good.id, 10);
  await ageFundraising(bad.id); await ageFundraising(good.id);
  // Break only the first wish: a refund that would push the donor's wallet past the bigint limit fails.
  await fixture("UPDATE tv.wallets SET balance_minutes = 9223372036854775800 WHERE user_id = $1", [a]);
  const errors: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => void errors.push(args.join(" "));
  try {
    const pass = await processDueWishes();
    assert.deepEqual(pass, { processed: 1, failed: 1, reachedLimit: false });
    assert.ok(errors.some((e) => e.includes(bad.id) && e.includes("failed") && e.includes("22003")), "the failure is logged with the wish id");
  } finally {
    console.error = original;
  }
  assert.equal((await row(good.id)).status, "EXPIRED", "the healthy wish was closed whatever happened to the other one");
  assert.equal(await balanceOf(b), "120");
  assert.equal((await row(bad.id)).status, "FUNDRAISING", "the failed wish rolled back completely");
  assert.equal((await owner.query("SELECT count(*) FROM tv.wallet_transactions WHERE type = 'DONATION_REFUND' AND contribution_id IN (SELECT id FROM tv.wish_contributions WHERE wish_id = $1)", [bad.id])).rows[0].count, "0");
  // Repair the wallet. Until the delay has passed the wish waits; then the next pass completes the refund.
  await fixture("UPDATE tv.wallets SET balance_minutes = 110 WHERE user_id = $1", [a]);
  assert.equal((await processDueWishes()).processed, 0, "the failed wish waits for its retry time");
  assert.equal((await row(bad.id)).status, "FUNDRAISING");
  assert.equal((await owner.query("SELECT failures FROM tv.settlement_retries WHERE kind = 'wish' AND item_id = $1", [bad.id])).rows[0].failures, 1);
  await fixture("UPDATE tv.settlement_retries SET retry_at = clock_timestamp() - interval '1 second' WHERE item_id = $1", [bad.id]);
  assert.equal((await processDueWishes()).processed, 1);
  assert.equal((await row(bad.id)).status, "EXPIRED");
  assert.equal(await balanceOf(a), "120");
  // The retry record is gone once the wish is settled; a restarted worker only works from what is due.
  assert.equal((await owner.query("SELECT count(*)::int AS n FROM tv.settlement_retries WHERE item_id = $1", [bad.id])).rows[0].n, 0);
  assert.deepEqual(await processDueWishes(), { processed: 0, failed: 0, reachedLimit: false });
  await expectConsistent([a, b]);
});

// --- privileges ---
test("the API role can call the Wish Tree functions and nothing else about wishes", async () => {
  const { rows } = await owner.query(`
    SELECT p.proname, has_function_privilege('tv_runtime', p.oid, 'EXECUTE') AS runtime,
           has_function_privilege('public', p.oid, 'EXECUTE') AS everyone
    FROM pg_proc p WHERE p.pronamespace = 'tv'::regnamespace
      AND p.proname IN ('create_wish','create_wish_once','donate_to_wish','cancel_wish','wish_list','wish_my_contributions')`);
  assert.equal(rows.length, 6);
  for (const r of rows) assert.deepEqual([r.runtime, r.everyone], [true, false], r.proname);
  // The internal money functions are not callable by the API role, and no table is readable.
  for (const name of ["wish", "donate", "sweep", "spent", "post", "settle"]) {
    const r = await owner.query("SELECT bool_or(has_function_privilege('tv_runtime', p.oid, 'EXECUTE')) AS ok FROM pg_proc p WHERE p.pronamespace = 'tv'::regnamespace AND p.proname = $1", [name]);
    assert.equal(r.rows[0].ok, false, name);
  }
  await assert.rejects(runtimePool.query("SELECT * FROM tv.wish_requests"), (e: { code?: string }) => e.code === "42501");
  await assert.rejects(runtimePool.query("SELECT * FROM tv.wish_contributions"), (e: { code?: string }) => e.code === "42501");
  await assert.rejects(runtimePool.query("INSERT INTO tv.wish_contributions(wish_id, donor_id, amount_minutes) VALUES (gen_random_uuid(), gen_random_uuid(), 1)"), (e: { code?: string }) => e.code === "42501");
  await assert.rejects(runtimePool.query("SELECT tv.sweep(gen_random_uuid(), NULL)"), (e: { code?: string }) => e.code === "42501");
  // Missing user and bad paging are refused by the functions themselves.
  for (const sql of ["SELECT tv.create_wish(NULL, gen_random_uuid(), 't', 'd', 1)", "SELECT tv.donate_to_wish(NULL, gen_random_uuid(), 1, gen_random_uuid())", "SELECT tv.cancel_wish(NULL, gen_random_uuid())", "SELECT * FROM tv.wish_list(NULL, NULL, NULL, NULL, NULL, 1, 0)", "SELECT * FROM tv.wish_my_contributions(NULL, NULL, NULL, 1, 0)"]) {
    await assert.rejects(runtimePool.query(sql), (e: { message?: string }) => e.message === "unauthorized", sql);
  }
  await assert.rejects(runtimePool.query("SELECT * FROM tv.wishes_due(1)"), (e: { code?: string }) => e.code === "42501", "settlement is the worker's role only");
  await assert.rejects(workerPool.query("SELECT * FROM tv.wishes_due(0)"), (e: { message?: string }) => e.message === "page");
  await assert.rejects(runtimePool.query("SELECT * FROM tv.wish_list(gen_random_uuid(), NULL, 'everyone', NULL, NULL, 1, 0)"), (e: { message?: string }) => e.message === "disabled" || e.message === "filter");
});

// --- numbers beyond 2^53 ---
test("minutes up to 999999999999999 stay exact end to end", async () => {
  const wisher = await newUser();
  const big = "999999999999999";
  const created = await call("POST", "/api/wishes", wisher, wishBody({ targetMinutes: big }));
  assert.equal(created.status, 201);
  const rich = await newUser();
  await setBalance(rich, big);
  const gift = await give(rich, created.body.wish.id, big);
  assert.equal(gift.status, 201, gift.text);
  assert.deepEqual([gift.body.wish.contributedMinutes, gift.body.wish.remainingMinutes, gift.body.wish.status, gift.body.contribution.amountMinutes], [big, "0", "FUNDED", big]);
  assert.equal(await balanceOf(rich), "0");
  await expectConsistent([rich]);
});

// --- creating a wish safely twice (migration 026) ---
test("create wish: with an Idempotency-Key a resend returns the same wish; without one the old behavior is unchanged", async () => {
  const wisher = await newUser();
  const k = randomUUID();
  const first = await call("POST", "/api/wishes", wisher, wishBody(), key(k));
  assert.equal(first.status, 201, first.text);
  const again = await call("POST", "/api/wishes", wisher, wishBody({ title: "  Learn guitar  " }), key(k));
  assert.equal(again.status, 201, again.text);
  assert.equal(again.body.wish.id, first.body.wish.id);
  assert.equal((await owner.query("SELECT count(*)::int AS n FROM tv.wish_requests WHERE user_id = $1", [wisher])).rows[0].n, 1);
  // Same key, different details: refused, nothing changes.
  const other = await call("POST", "/api/wishes", wisher, wishBody({ targetMinutes: 90 }), key(k));
  assert.deepEqual([other.status, other.body.code], [409, "REQUEST_ID_REUSED"]);
  // A new key while a wish is active keeps the approved one-active-wish rule.
  const second = await call("POST", "/api/wishes", wisher, wishBody({ title: "Another" }), key());
  assert.deepEqual([second.status, second.body.code], [409, "ACTIVE_WISH_EXISTS"]);
  // No header: exactly as before (the unchanged 409 for a resend).
  const plain = await call("POST", "/api/wishes", wisher, wishBody());
  assert.deepEqual([plain.status, plain.body.code], [409, "ACTIVE_WISH_EXISTS"]);
  assert.equal((await call("POST", "/api/wishes", await newUser(), wishBody(), { "idempotency-key": "nope" })).status, 400);
});

test("create wish: a key belongs to its user, and a retry after the wish was cancelled does not create a new one", async () => {
  const [a, b] = [await newUser(), await newUser()];
  const k = randomUUID();
  const mine = await call("POST", "/api/wishes", a, wishBody(), key(k));
  assert.equal(mine.status, 201, mine.text);
  const theirs = await call("POST", "/api/wishes", b, wishBody(), key(k));
  assert.equal(theirs.status, 201, "another user may use the same key");
  assert.notEqual(theirs.body.wish.id, mine.body.wish.id);
  assert.equal((await call("POST", `/api/wishes/${mine.body.wish.id}/cancel`, a)).status, 200);
  const retry = await call("POST", "/api/wishes", a, wishBody(), key(k));
  assert.equal(retry.body.wish.id, mine.body.wish.id, "the retry returns the original wish, whatever state it is in now");
  assert.equal((await owner.query("SELECT count(*)::int AS n FROM tv.wish_requests WHERE user_id = $1", [a])).rows[0].n, 1);
});

test("create wish: simultaneous identical requests create one wish", async () => {
  const wisher = await newUser();
  const k = randomUUID();
  const results = await Promise.all(Array.from({ length: 6 }, () => call("POST", "/api/wishes", wisher, wishBody(), key(k))));
  assert.ok(results.every((r) => r.status === 201), results.map((r) => r.status).join());
  assert.equal(new Set(results.map((r) => r.body.wish.id)).size, 1);
  assert.equal((await owner.query("SELECT count(*)::int AS n FROM tv.wish_requests WHERE user_id = $1", [wisher])).rows[0].n, 1);
});

// --- indexes added after measuring (migration 027) ---
test("the measured Wish Tree list indexes exist", async () => {
  const { rows } = await owner.query("SELECT indexname FROM pg_indexes WHERE schemaname = 'tv' AND indexname IN ('wish_newest', 'donor_history') ORDER BY 1");
  assert.deepEqual(rows.map((r) => r.indexname), ["donor_history", "wish_newest"]);
});
