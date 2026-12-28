// Run: node --test tests/errorHandling.test.ts   (no database needed)
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import type { AddressInfo } from "node:net";
import express from "express";
import { z } from "zod";
import { HttpError } from "../errors/HttpError.ts";
import { getBusinessMessage } from "../errors/pgError.ts";
import { errorMiddleware, notFoundMiddleware } from "../middleware/errorMiddleware.ts";
import { parseInput } from "../validation/validate.ts";

const SECRET = "SECRET_VALUE_123";

/** A pg-like error. Real pg errors carry the user's data in message/detail. */
function pgError(code: string, message = `leaks ${SECRET}`) {
  return Object.assign(new Error(message), {
    code,
    detail: `Key (email)=(${SECRET}) already exists.`,
    constraint: "users_email_key",
  });
}

const bookSchema = z.object({ serviceId: z.uuid(), minutes: z.number().int().positive() });

// A module maps its own business errors; the shared middleware never does.
function bookingBusinessError(error: unknown): HttpError | undefined {
  if (getBusinessMessage(error) === "overlap") {
    return new HttpError(409, "BOOKING_OVERLAP", "Time slot already booked");
  }
  return undefined;
}

const app = express();
app.use(express.json({ limit: "1kb" }));
app.post("/book", async (req, res) => {
  const input = parseInput(bookSchema, req.body);
  res.json({ minutes: input.minutes }); // `input` is typed from the schema
});
app.get("/http-error", async () => {
  throw new HttpError(403, "FORBIDDEN", "Not allowed");
});
app.get("/http-500", async () => {
  throw new HttpError(500, "BAD", `internal ${SECRET}`, [{ field: "x", message: SECRET }]);
});
app.get("/pg/:code", async (req) => {
  throw pgError(req.params.code);
});
app.get("/plain-error", async () => {
  throw new Error(`boom ${SECRET}`);
});
app.get("/thrown-string", async () => {
  throw `just a string ${SECRET}`;
});
app.get("/p0001/:message", async (req) => {
  const error = pgError("P0001", req.params.message);
  throw bookingBusinessError(error) ?? error;
});
app.use(notFoundMiddleware);
app.use(errorMiddleware);

const server = app.listen(0, "127.0.0.1");
await new Promise((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

async function call(path: string, init?: RequestInit) {
  const response = await fetch(base + path, init);
  const text = await response.text();
  return { status: response.status, type: response.headers.get("content-type"), text, body: JSON.parse(text) };
}

const json = (body: string, extra: Record<string, string> = {}) => ({
  method: "POST",
  headers: { "content-type": "application/json", ...extra },
  body,
});

test("unknown route returns JSON 404", async () => {
  const r = await call("/nope");
  assert.equal(r.status, 404);
  assert.match(r.type ?? "", /application\/json/);
  assert.deepEqual(r.body, { error: "Route not found", code: "NOT_FOUND" });
});

test("invalid JSON -> 400, oversized -> 413, unsupported encoding -> 415", async () => {
  assert.deepEqual((await call("/book", json("{bad"))).body.code, "INVALID_JSON");
  const big = await call("/book", json(JSON.stringify({ x: "a".repeat(2000) })));
  assert.equal(big.status, 413);
  assert.equal(big.body.code, "PAYLOAD_TOO_LARGE");
  const enc = await call("/book", json("{}", { "content-encoding": "foo" }));
  assert.equal(enc.status, 415);
  assert.equal(enc.body.code, "UNSUPPORTED_MEDIA_TYPE");
  const corrupt = await call("/book", json("{}", { "content-encoding": "gzip" }));
  assert.equal(corrupt.status, 400);
  assert.equal(corrupt.body.code, "BAD_REQUEST");
});

test("validation errors return field details and keep type inference", async () => {
  const bad = await call("/book", json(JSON.stringify({ serviceId: "x", minutes: -1 })));
  assert.equal(bad.status, 400);
  assert.equal(bad.body.code, "VALIDATION_ERROR");
  assert.deepEqual(bad.body.details.map((d: { field: string }) => d.field).sort(), ["minutes", "serviceId"]);
  const missing = await call("/book", { method: "POST" });
  assert.equal(missing.body.details[0].field, "input");
  const ok = await call("/book", json(JSON.stringify({ serviceId: crypto.randomUUID(), minutes: 30 })));
  assert.equal(ok.status, 200);
  const typed: { serviceId: string; minutes: number } = parseInput(bookSchema, {
    serviceId: crypto.randomUUID(),
    minutes: 5,
  });
  assert.equal(typed.minutes, 5);
});

test("async errors reach the middleware (Express 5, no wrapper)", async () => {
  const r = await call("/http-error");
  assert.equal(r.status, 403);
  assert.deepEqual(r.body, { error: "Not allowed", code: "FORBIDDEN" });
});

test("PostgreSQL errors map to safe responses", async () => {
  const cases: Array<[string, number, string]> = [
    ["23505", 409, "DUPLICATE_RESOURCE"],
    ["23503", 409, "REFERENCE_CONFLICT"],
    ["23P01", 409, "RESOURCE_CONFLICT"],
    ["23502", 400, "MISSING_DATA"],
    ["23514", 400, "CONSTRAINT_VIOLATION"],
    ["22P02", 400, "INVALID_DATA_FORMAT"],
    ["P0002", 404, "NOT_FOUND"],
    ["40001", 503, "DATABASE_BUSY"],
    ["40P01", 503, "DATABASE_BUSY"],
    ["55P03", 503, "DATABASE_BUSY"],
    ["57014", 503, "DATABASE_TIMEOUT"],
    ["53300", 503, "DATABASE_UNAVAILABLE"],
    ["08006", 503, "DATABASE_UNAVAILABLE"],
  ];
  mock.method(console, "error", () => {});
  for (const [pg, status, code] of cases) {
    const r = await call(`/pg/${pg}`);
    assert.equal(r.status, status, pg);
    assert.equal(r.body.code, code, pg);
    assert.ok(!r.text.includes(SECRET) && !r.text.includes("users_email_key"), pg);
  }
  mock.restoreAll();
});

test("custom P0001 errors: modules map them, unknown ones are a safe 500", async () => {
  mock.method(console, "error", () => {});
  const known = await call("/p0001/overlap");
  assert.equal(known.status, 409);
  assert.equal(known.body.code, "BOOKING_OVERLAP");
  const unknown = await call("/p0001/immutable%20wallets");
  assert.equal(unknown.status, 500);
  assert.deepEqual(unknown.body, { error: "An unexpected error occurred", code: "INTERNAL_SERVER_ERROR" });
  mock.restoreAll();
});

test("5xx responses never expose messages or details", async () => {
  mock.method(console, "error", () => {});
  for (const path of ["/http-500", "/plain-error", "/thrown-string"]) {
    const r = await call(path);
    assert.equal(r.status, 500, path);
    assert.ok(!r.text.includes(SECRET), path);
    assert.equal(r.body.details, undefined, path);
  }
  mock.restoreAll();
});

test("logs are useful but contain no request data or pg messages", async () => {
  const logged: unknown[] = [];
  mock.method(console, "error", (...args: unknown[]) => void logged.push(args));
  await call("/pg/57014?token=" + SECRET);
  await call("/plain-error");
  const text = JSON.stringify(logged);
  assert.ok(!text.includes(SECRET));
  assert.match(text, /57014/);
  assert.match(text, /\/pg\/57014/);
  assert.ok(!text.includes("token="));
  mock.restoreAll();
});

test("headersSent hands the error to Express", () => {
  const error = new Error("late");
  const next = mock.fn();
  errorMiddleware(error, {} as never, { headersSent: true } as never, next);
  assert.deepEqual(next.mock.calls[0]?.arguments, [error]);
});

test("HttpError rejects invalid status codes", () => {
  assert.throws(() => new HttpError(200, "X", "x"), RangeError);
});

test.after(() => server.close());
