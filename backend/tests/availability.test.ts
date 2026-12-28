// Provider availability through the real routes (migration 044): publish, list, withdraw, and the
// effect on booking. Same isolated-database setup as lifecycle.test.ts.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { HOUR, call, category, newUser, owner, shutdown, COST } from "./support.ts";

after(shutdown);

const iso = (ms: number) => new Date(Date.now() + ms).toISOString();

async function providerWithService() {
  const id = await newUser();
  const service = randomUUID();
  await owner.query(
    "INSERT INTO tv.services(id, provider_id, category_id, title, description, duration_minutes, cost_minutes) VALUES ($1,$2,$3,'lesson','demo',30,$4)",
    [service, id, category, COST],
  );
  return { id, service };
}

test("a provider publishes a slot, anyone can read it, and the provider can withdraw it", async () => {
  const p = await providerWithService();
  const empty = await call("GET", "/api/me/availability", p.id);
  assert.equal(empty.status, 200);
  assert.deepEqual(empty.body.slots, []);

  const created = await call("POST", "/api/me/availability", p.id, { startAt: iso(HOUR), endAt: iso(5 * HOUR) });
  assert.equal(created.status, 201, created.text);
  assert.equal(created.body.slot.providerId, p.id);
  assert.match(created.body.slot.startAt, /Z$/);

  const pub = await call("GET", `/api/users/${p.id}/availability`);
  assert.equal(pub.status, 200);
  assert.equal(pub.body.slots.length, 1);
  assert.equal(pub.body.slots[0].id, created.body.slot.id);

  const gone = await call("DELETE", `/api/me/availability/${created.body.slot.id}`, p.id);
  assert.equal(gone.status, 204);
  assert.deepEqual((await call("GET", "/api/me/availability", p.id)).body.slots, []);
});

test("the database refuses bad ranges, past slots and overlaps with clear codes", async () => {
  const p = await providerWithService();
  const backwards = await call("POST", "/api/me/availability", p.id, { startAt: iso(5 * HOUR), endAt: iso(HOUR) });
  assert.equal(backwards.status, 400); // zod catches it before the database
  const past = await call("POST", "/api/me/availability", p.id, { startAt: iso(-5 * HOUR), endAt: iso(-HOUR) });
  assert.equal(past.status, 422);
  assert.equal(past.body.code, "SLOT_IN_PAST");
  assert.equal((await call("POST", "/api/me/availability", p.id, { startAt: iso(HOUR), endAt: iso(5 * HOUR) })).status, 201);
  const overlap = await call("POST", "/api/me/availability", p.id, { startAt: iso(4 * HOUR), endAt: iso(8 * HOUR) });
  assert.equal(overlap.status, 409);
  assert.equal(overlap.body.code, "SLOT_OVERLAP");
  // Touching slots are fine: [1h,5h) then [5h,9h).
  assert.equal((await call("POST", "/api/me/availability", p.id, { startAt: iso(5 * HOUR), endAt: iso(9 * HOUR) })).status, 201);
});

test("a booking is accepted only inside a published slot, and a slot in use cannot be withdrawn", async () => {
  const p = await providerWithService();
  const consumer = await newUser(120);
  const book = (startInMs: number) =>
    call("POST", "/api/bookings", consumer, { serviceId: p.service, providerId: p.id, startAt: iso(startInMs) }, { "idempotency-key": randomUUID() });

  const refused = await book(2 * HOUR);
  assert.equal(refused.status, 409);
  assert.equal(refused.body.code, "PROVIDER_UNAVAILABLE");

  const slot = await call("POST", "/api/me/availability", p.id, { startAt: iso(HOUR), endAt: iso(5 * HOUR) });
  assert.equal(slot.status, 201);
  const booked = await book(2 * HOUR);
  assert.equal(booked.status, 201, booked.text);

  const inUse = await call("DELETE", `/api/me/availability/${slot.body.slot.id}`, p.id);
  assert.equal(inUse.status, 409);
  assert.equal(inUse.body.code, "SLOT_IN_USE");

  const other = await newUser();
  assert.equal((await call("DELETE", `/api/me/availability/${slot.body.slot.id}`, other)).status, 404, "another member cannot touch it");
  assert.equal((await call("DELETE", `/api/me/availability/${randomUUID()}`, p.id)).status, 404);
  assert.equal((await call("GET", "/api/me/availability")).status, 401);
});
