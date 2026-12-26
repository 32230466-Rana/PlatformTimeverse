// Safe configuration of the worker login: it must be the restricted role, on the isolated test database.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

const port = Number(process.env.TV_TEST_PORT);
if (!port || port === 5433) throw new Error("Set TV_TEST_PORT to an isolated instance.");
const run = (extra: Record<string, string>) =>
  spawnSync(process.execPath, ["migrate.mjs"], {
    cwd: new URL("..", import.meta.url),
    env: {
      PATH: process.env.PATH ?? "", TV_ISOLATED_PORT: String(port), POSTGRES_PASSWORD: process.env.TV_TEST_OWNER_PASSWORD ?? "",
      DATABASE_URL: `postgresql://tv_runtime:${process.env.TV_TEST_RUNTIME_PASSWORD}@127.0.0.1:${port}/timeverse`, ...extra,
    },
    encoding: "utf8",
  });

test("the migration runner refuses a worker URL that is not the restricted role, a remote host or another database", () => {
  for (const url of [
    `postgresql://tv_runtime:x@127.0.0.1:${port}/timeverse`,
    `postgresql://tv_owner:x@127.0.0.1:${port}/timeverse`,
    `postgresql://tv_worker:x@db.example.com:${port}/timeverse`,
    `postgresql://tv_worker:x@127.0.0.1:${port}/postgres`,
    `postgresql://tv_worker:@127.0.0.1:${port}/timeverse`,
  ]) {
    const result = run({ WORKER_DATABASE_URL: url });
    assert.notEqual(result.status, 0, url);
    assert.ok(/Unexpected worker configuration|Unexpected/.test(result.stdout + result.stderr), url);
  }
});

test("the worker process refuses to start without its own database URL", () => {
  const result = spawnSync(process.execPath, ["worker.ts", "--once"], { cwd: new URL("..", import.meta.url), env: { PATH: process.env.PATH ?? "" }, encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /WORKER_DATABASE_URL is not set/);
});
