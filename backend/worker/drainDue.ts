import { getPgCode } from "../errors/pgError.ts";
import { clearFailure, findDueIds, recordFailure, runDueItem, type ItemKind } from "./workerRepository.ts";

const BATCH_SIZE = 50;
const MAX_PER_PASS = 1000; // a long outage is caught up over a few passes instead of one endless one

export interface DrainResult {
  processed: number; // items settled in this pass
  failed: number; // items that failed in this pass (their retry is now scheduled in the database)
  reachedLimit: boolean; // stopped at MAX_PER_PASS while more items were still due
}

/**
 * Settles everything the database reports as due for `kind`, oldest first. Each item is its own
 * transaction, so a failure on one never blocks the others and the money moves atomically with the
 * status. Running it twice, or from several workers at once, is safe: the database locks the row and
 * acts only when the deadline has really passed.
 *
 * A failed item is recorded in the database with a growing delay (1, 2, 4, 8, 16, then 30 minutes).
 * Until that time the due list leaves it out, so failing items cannot fill the list and healthy items
 * always come first. Nothing is ever given up: the item comes back as soon as its delay is over.
 * Because the schedule is stored, stopping at MAX_PER_PASS or restarting the worker loses nothing.
 */
export async function drainDue(kind: ItemKind): Promise<DrainResult> {
  const seen = new Set<string>();
  let processed = 0;
  let failed = 0;

  while (seen.size < MAX_PER_PASS) {
    const batch = (await findDueIds(kind, BATCH_SIZE)).filter((id) => !seen.has(id));
    // Only items already seen are left: they stay due although they were run (nothing more to do now).
    if (batch.length === 0) return { processed, failed, reachedLimit: false };

    for (const id of batch) {
      seen.add(id);
      try {
        await runDueItem(kind, id);
        await clearFailure(kind, id);
        processed += 1;
      } catch (error) {
        failed += 1;
        const code = getPgCode(error) ?? "UNKNOWN";
        // If the record itself cannot be saved the database is unreachable: let the pass fail.
        const { failures, retryAt } = await recordFailure(kind, id, code);
        console.error(
          "Worker: " + kind + " " + id + " failed (" + code + "), failure " + failures + ", retry after " + retryAt.toISOString() +
            (failures >= 5 ? " -- needs attention, it keeps being retried" : ""),
        );
      }
    }
  }
  return { processed, failed, reachedLimit: true };
}
