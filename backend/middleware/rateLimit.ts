import type { NextFunction, Request, RequestHandler, Response } from "express";
import { HttpError } from "../errors/HttpError.ts";
import type { AuthRequest } from "./authMiddleware.ts";

/**
 * A small in-memory limiter for the wallet, booking and wish endpoints. It counts requests per
 * signed-in user in a fixed window and answers 429 RATE_LIMITED with a Retry-After header once the
 * limit is used up.
 *
 * Place it AFTER authenticateToken: unauthenticated requests are already rejected, so the table
 * can only hold users with a valid token.
 *
 * Memory: every counter lives for one window. Counters are created in time order and never move, so
 * the Map is always ordered by expiry and the oldest ones are at the front. Each request first drops
 * expired counters from the front and stops at the first live one, which costs almost nothing. As a
 * last resort the table never holds more than MAX_TRACKED_USERS entries: beyond that the oldest
 * counter is dropped, which gives that user a fresh window (the limiter fails open, never out of memory).
 *
 * Several API instances: the counts live in this process, so with N instances behind a load balancer
 * a user may reach up to N times the limit, and a restart resets the counts. Alternatives considered:
 *  - a database counter: every request would become a write, and writes in this system queue behind
 *    the global write lock (database/proposals/global-lock-migration.md), so the limiter itself would
 *    slow the API it protects;
 *  - Redis: a new service to run for a limit that only has to stop loops and runaway clients.
 * So the project keeps this limiter. With more than one instance, divide the RATE_LIMIT_* values by
 * the number of instances or route each user to one instance (sticky sessions).
 *
 * A fixed window allows up to twice the limit around a window boundary. The limiter limits request
 * volume only: money safety never depends on it.
 */
export interface RateLimitOptions {
  name: string; // keeps separate counters for separate limiters
  windowMs: number;
  max: number;
  now?: () => number; // for tests
}

interface Counter {
  count: number;
  resetAt: number;
}

export const MAX_TRACKED_USERS = 50_000;

export type RateLimiter = RequestHandler & { trackedUsers: () => number };

export function createRateLimiter({ name, windowMs, max, now = Date.now }: RateLimitOptions): RateLimiter {
  const counters = new Map<string, Counter>();

  const limiter: RequestHandler = (req: Request, res: Response, next: NextFunction) => {
    const userId = (req as AuthRequest).user?.id;
    if (!userId) return next(new HttpError(401, "UNAUTHORIZED", "Authentication required"));

    const time = now();
    for (const [key, counter] of counters) {
      if (counter.resetAt > time) break; // everything after this one expires later
      counters.delete(key);
    }

    let counter = counters.get(userId);
    if (!counter) {
      if (counters.size >= MAX_TRACKED_USERS) {
        const oldest = counters.keys().next().value;
        if (oldest !== undefined) counters.delete(oldest);
      }
      counter = { count: 0, resetAt: time + windowMs };
      counters.set(userId, counter);
    }
    counter.count += 1;

    res.setHeader("RateLimit-Limit", String(max));
    res.setHeader("RateLimit-Remaining", String(Math.max(0, max - counter.count)));
    if (counter.count > max) {
      res.setHeader("Retry-After", String(Math.max(1, Math.ceil((counter.resetAt - time) / 1000))));
      return next(new HttpError(429, "RATE_LIMITED", "Too many requests, try again later (" + name + ")"));
    }
    next();
  };
  return Object.assign(limiter, { trackedUsers: () => counters.size });
}

function limitFromEnv(variable: string, fallback: number): number {
  const value = Number(process.env[variable]);
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

// Defaults are per user: generous for normal use, tight enough to stop loops and scripts.
const readsPerMinute = limitFromEnv("RATE_LIMIT_READS_PER_MIN", 120);
const writesPerMinute = limitFromEnv("RATE_LIMIT_WRITES_PER_MIN", 30);
const wishCreatesPerTenMinutes = limitFromEnv("RATE_LIMIT_WISH_CREATE_PER_10MIN", 10);

const reads = createRateLimiter({ name: "reads", windowMs: 60_000, max: readsPerMinute });
const writes = createRateLimiter({ name: "writes", windowMs: 60_000, max: writesPerMinute });

/** For a whole router: GET and HEAD count as reads, everything else as writes. */
export const limitByMethod: RequestHandler = (req, res, next) =>
  req.method === "GET" || req.method === "HEAD" ? reads(req, res, next) : writes(req, res, next);

/** An extra, stricter limit for creating wishes (a user may only have one active wish anyway). */
export const limitWishCreation = createRateLimiter({ name: "wish-create", windowMs: 600_000, max: wishCreatesPerTenMinutes });
