// The background worker (TV-28, TV-67): its own process with its own restricted database login.
//   node --env-file=../.env worker.ts          runs every minute until stopped
//   node --env-file=../.env worker.ts --once   runs one pass and exits (for a scheduler such as cron)
// Exit code of --once: 0 success or skipped, 1 failed or login rejected, 2 partially failed.
import { closeWorkerPool } from "./worker/workerDb.ts";
import { describePass, exitCodeFor, runLockedPass, startWorkerLoop } from "./worker/workerLoop.ts";

if (!process.env.WORKER_DATABASE_URL) {
  console.error("Worker: WORKER_DATABASE_URL is not set. Run `node init-worker-env.mjs` and `npm run db` (see worker/README.md).");
  process.exit(1);
}

if (process.argv.includes("--once")) {
  try {
    const outcome = await runLockedPass();
    console.log(describePass(outcome));
    process.exitCode = exitCodeFor(outcome);
  } catch (error) {
    console.error("Worker: pass failed: " + (error instanceof Error ? error.message : "unknown error"));
    process.exitCode = 1;
  } finally {
    await closeWorkerPool();
  }
} else {
  const stop = startWorkerLoop();
  console.log("Worker started (one pass every minute)");
  for (const signal of ["SIGTERM", "SIGINT"]) {
    process.once(signal, () => void stop());
  }
}
