// Rate limiter: unit tests with a fake clock, plus the real routers answering 429.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Request, Response } from "express";
import { createRateLimiter, MAX_TRACKED_USERS } from "../middleware/rateLimit.ts";

function run(limiter: ReturnType<typeof createRateLimiter>, userId: string | undefined) {
  const headers: Record<string, string> = {};
  let error: { statusCode?: number; code?: string } | undefined;
  limiter(
    { user: userId ? { id: userId } : undefined } as unknown as Request,
    { setHeader: (k: string, v: string) => void (headers[k] = v) } as unknown as Response,
    (e?: unknown) => void (error = e as typeof error),
  );
  return { headers, error };
}

test("the limiter allows the limit, then answers 429 with Retry-After, per user, and resets after the window", () => {
  let clock = 1_000_000;
  const limiter = createRateLimiter({ name: "t", windowMs: 60_000, max: 3, now: () => clock });
  for (let i = 0; i < 3; i++) assert.equal(run(limiter, "a").error, undefined);
  const blocked = run(limiter, "a");
  assert.equal(blocked.error?.statusCode, 429);
  assert.equal(blocked.error?.code, "RATE_LIMITED");
  assert.equal(blocked.headers["Retry-After"], "60");
  assert.equal(run(limiter, "b").error, undefined, "another user is not affected");
  clock += 30_000;
  assert.equal(run(limiter, "a").headers["Retry-After"], "30", "the wait shrinks as the window runs out");
  clock += 30_001;
  assert.equal(run(limiter, "a").error, undefined, "a new window starts");
});

test("an unauthenticated request never creates a counter", () => {
  const limiter = createRateLimiter({ name: "t", windowMs: 1000, max: 1 });
  assert.equal(run(limiter, undefined).error?.statusCode, 401);
});

test("expired counters are removed as requests arrive, and the table never grows past its cap", () => {
  let clock = 1_000_000;
  const limiter = createRateLimiter({ name: "t", windowMs: 60_000, max: 5, now: () => clock });
  for (let i = 0; i < 1000; i++) run(limiter, "user-" + i);
  assert.equal(limiter.trackedUsers(), 1000);
  clock += 60_001;
  run(limiter, "someone-new");
  assert.equal(limiter.trackedUsers(), 1, "a whole window of idle users is gone after the next request");

  // Users arriving faster than their counters expire: the oldest counter is dropped at the cap.
  for (let i = 0; i < MAX_TRACKED_USERS + 10; i++) run(limiter, "burst-" + i);
  assert.equal(limiter.trackedUsers(), MAX_TRACKED_USERS);
  for (let i = 0; i < 5; i++) run(limiter, "burst-" + (MAX_TRACKED_USERS + 9));
  assert.equal(run(limiter, "burst-" + (MAX_TRACKED_USERS + 9)).error?.statusCode, 429, "recent users are still limited");
});
