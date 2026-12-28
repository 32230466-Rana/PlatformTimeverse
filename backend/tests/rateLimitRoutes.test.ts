// The limiter reads its limits from the environment when it loads, so this runs in its own file.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { RequestHandler } from "express";
import type { AuthRequest } from "../middleware/authMiddleware.ts";

process.env.ACCESS_TOKEN_SECRET = "rate-test-secret";
process.env.RATE_LIMIT_READS_PER_MIN = "4";
process.env.RATE_LIMIT_WRITES_PER_MIN = "2";

test("the router limits writes and reads separately per user and answers the documented 429 body", async () => {
  const { default: express } = await import("express");
  const { default: jwt } = await import("jsonwebtoken");
  const { limitByMethod } = await import("../middleware/rateLimit.ts");
  const { errorMiddleware } = await import("../middleware/errorMiddleware.ts");
  const app = express();
  // The limiter only needs to know who is calling, so the token is read here instead of going through the
  // account checks of the real authentication middleware (which need a database).
  const identify: RequestHandler = (req, res, next) => {
    const header = req.headers.authorization;
    if (!header) return void res.status(401).json({ error: "Access token required" });
    const claims = jwt.verify(header.slice(7), "rate-test-secret", { algorithms: ["HS256"] });
    (req as AuthRequest).user = { id: String(typeof claims === "string" ? claims : claims.sub), role: "USER" };
    next();
  };
  app.use(identify, limitByMethod);
  app.get("/x", (_req, res) => void res.json({ ok: true }));
  app.post("/x", (_req, res) => void res.status(201).json({ ok: true }));
  app.use(errorMiddleware);
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/x`;
  const token = (id: string) => "Bearer " + jwt.sign({ role: "USER" }, "rate-test-secret", { subject: id, algorithm: "HS256" });
  try {
    const post = (id: string) => fetch(url, { method: "POST", headers: { authorization: token(id) } });
    assert.deepEqual([(await post("u1")).status, (await post("u1")).status], [201, 201]);
    const blocked = await post("u1");
    assert.equal(blocked.status, 429);
    assert.ok(Number(blocked.headers.get("retry-after")) >= 1);
    assert.deepEqual(await blocked.json(), { error: "Too many requests, try again later (writes)", code: "RATE_LIMITED" });
    assert.equal((await fetch(url, { headers: { authorization: token("u1") } })).status, 200, "reads have their own allowance");
    assert.equal((await post("u2")).status, 201, "other users are unaffected");
    assert.equal((await fetch(url)).status, 401, "unauthenticated requests are rejected before any counting");
  } finally {
    server.close();
  }
});
