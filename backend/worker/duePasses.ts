import { drainDue, type DrainResult } from "./drainDue.ts";
import { forgetSettledRetries, readBacklog } from "./workerRepository.ts";

/**
 * How a pass ended:
 *  - success: everything due was settled (or nothing was due).
 *  - partial: some items were settled, but some failed or a step could not run. They are scheduled for retry.
 *  - failed: nothing could be done: every item failed, or the database could not be used at all.
 *  - skipped: another worker was already running a pass (set by workerLoop, never by this file).
 */
export type PassStatus = "success" | "partial" | "failed" | "skipped";

export interface StepResult extends DrainResult {
  error?: string; // set when the step itself could not run (for example the due list could not be read)
}

export interface PassResult {
  status: PassStatus;
  bookings: StepResult;
  wishes: StepResult;
  waiting: number; // items backing off right now
  stuck: number; // items that have failed 5 times or more; still retried, but need a person
  backlogError?: string; // set when the retry backlog could not be read: waiting and stuck are then unknown
}

const NOT_RUN: StepResult = { processed: 0, failed: 0, reachedLimit: false };

/** Expires unanswered requests, opens the report window after a booking ends and settles finished ones. */
export const processDueBookings = (): Promise<DrainResult> => drainDue("booking");

/**
 * Extends, closes or refunds wishes whose time has come (TV-28). The database decides what each wish
 * needs: one 30-day extension when at least half of the target was raised, otherwise closing and
 * returning unused minutes to the donors pro rata. A closed wish is skipped, so repeating is safe.
 */
export const processDueWishes = (): Promise<DrainResult> => drainDue("wish");

/**
 * One full pass: bookings first (their settlement frees a wish's last open escrow), then wishes.
 * Looking up what is due can itself fail (database down); that must not skip the other step.
 */
export async function processAllDue(): Promise<PassResult> {
  const bookings = await runStep("bookings", processDueBookings);
  const wishes = await runStep("wishes", processDueWishes);

  let waiting = 0;
  let stuck = 0;
  let backlogError: string | undefined;
  try {
    await forgetSettledRetries();
    ({ waiting, stuck } = await readBacklog());
  } catch {
    // The settlements above are done, but the retry state is unknown, so the pass cannot claim success.
    console.error("Worker: could not read the retry backlog");
    backlogError = "unavailable";
  }
  return { status: judge(bookings, wishes, backlogError !== undefined), bookings, wishes, waiting, stuck, backlogError };
}

async function runStep(label: string, step: () => Promise<DrainResult>): Promise<StepResult> {
  try {
    return await step();
  } catch {
    console.error("Worker: could not process " + label);
    return { ...NOT_RUN, error: "unavailable" };
  }
}

function judge(bookings: StepResult, wishes: StepResult, backlogUnknown: boolean): PassStatus {
  const steps = [bookings, wishes];
  const settled = steps.reduce((sum, step) => sum + step.processed, 0);
  const trouble = steps.some((step) => step.failed > 0 || step.error !== undefined);
  if (trouble) return settled > 0 ? "partial" : "failed";
  // Nothing failed, but the retry state could not be checked: not a clean success.
  return backlogUnknown ? "partial" : "success";
}
