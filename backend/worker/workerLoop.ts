import { closeWorkerPool, getWorkerPool } from "./workerDb.ts";
import { verifyWorkerConnection } from "./workerIdentity.ts";
import { processAllDue, type PassResult } from "./duePasses.ts";

const INTERVAL_MS = 60_000;
// Session-level advisory lock held while a pass runs, so only one worker process works at a time.
// This number is different from the database's global write lock (261739) and never blocks it.
const PASS_LOCK = 261741;

export type PassOutcome = PassResult | { status: "skipped" };

/**
 * One pass, if no other worker process is running one. The lock lives on a dedicated connection, so
 * it is released automatically if this process or that connection dies. The database stays correct
 * even without it (items are locked and re-checked), so the lock only avoids duplicate work.
 * The connection's identity is checked first: a worker that is not the restricted tv_worker never runs.
 * Throws when the connection is rejected or the database cannot be reached at all.
 */
export async function runLockedPass(): Promise<PassOutcome> {
  const lockConnection = await getWorkerPool().connect();
  try {
    await verifyWorkerConnection(lockConnection);
    const { rows } = await lockConnection.query<{ locked: boolean }>("SELECT pg_try_advisory_lock($1) AS locked", [PASS_LOCK]);
    if (!rows[0]?.locked) return { status: "skipped" };
    try {
      return await processAllDue();
    } finally {
      await lockConnection.query("SELECT pg_advisory_unlock($1)", [PASS_LOCK]);
    }
  } finally {
    lockConnection.release();
  }
}

export function describePass(outcome: PassOutcome): string {
  if (outcome.status === "skipped") return "Worker: pass skipped (another worker is running)";
  const { bookings, wishes, waiting, stuck, backlogError } = outcome;
  const backlog = backlogError ? "retry backlog unknown" : "waiting for retry " + waiting + ", needing attention " + stuck;
  return (
    "Worker: pass " + outcome.status + " -- settled " + (bookings.processed + wishes.processed) +
    ", failed " + (bookings.failed + wishes.failed) + ", " + backlog +
    (bookings.reachedLimit || wishes.reachedLimit ? ", more items are due (limit per pass reached)" : "")
  );
}

/** Exit code for --once: 0 success or skipped, 2 partial (some items failed, retries are scheduled), 1 failed. */
export function exitCodeFor(outcome: PassOutcome): number {
  if (outcome.status === "failed") return 1;
  return outcome.status === "partial" ? 2 : 0;
}

/** Starts the periodic pass. The returned function stops it, waits for a pass in progress and closes the pool. */
export function startWorkerLoop(intervalMs: number = INTERVAL_MS): () => Promise<void> {
  let current: Promise<unknown> = Promise.resolve();
  let running = false;

  const tick = () => {
    if (running) return; // never overlap two passes of this process
    running = true;
    current = runLockedPass()
      .then((outcome) => console.log(describePass(outcome)))
      .catch((error: unknown) => console.error("Worker: pass failed: " + (error instanceof Error ? error.message : "unknown error")))
      .finally(() => {
        running = false;
      });
  };

  tick();
  const timer = setInterval(tick, intervalMs);
  return async () => {
    clearInterval(timer);
    await current;
    await closeWorkerPool();
  };
}
