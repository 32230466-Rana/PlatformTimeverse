import pg from "pg";

/**
 * The worker's own connection pool. It logs in as tv_worker (migrations worker_role and settlement_retry_state), a role that can
 * run only the functions listed in workerIdentity.ts and has no table access. The API role tv_runtime
 * cannot run them. The pool is created on first use, so importing this file never needs the password.
 */
let workerPool: pg.Pool | undefined;

export function getWorkerPool(): pg.Pool {
  if (workerPool) return workerPool;
  const connectionString = process.env.WORKER_DATABASE_URL;
  if (!connectionString) {
    throw new Error("WORKER_DATABASE_URL is not set (see backend/worker/README.md)");
  }
  workerPool = new pg.Pool({
    connectionString,
    max: 3, // one pass runs one item at a time, plus the connection that holds the pass lock
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 3000,
    // Longer than the API's 4 s: an item may wait behind the global write lock (see database/proposals).
    statement_timeout: 15000,
    options: "-c search_path=pg_catalog,tv",
  });
  workerPool.on("error", () => console.error("Worker: idle PostgreSQL connection lost"));
  return workerPool;
}

export async function closeWorkerPool(): Promise<void> {
  const pool = workerPool;
  workerPool = undefined;
  await pool?.end();
}
