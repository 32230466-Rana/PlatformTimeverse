import { getWorkerPool } from "./workerDb.ts";

// The only database calls the worker makes. Each "run" is one transaction on one item, so a failure
// rolls back only that item. The retry schedule lives in the database (settlement_retry_state migration): the due lists
// already leave out items that are waiting for their next attempt.

export type ItemKind = "booking" | "wish";

export interface FailureRecord {
  failures: number;
  retryAt: Date;
}

export interface Backlog {
  waiting: number;
  stuck: number;
}

export async function findDueIds(kind: ItemKind, limit: number): Promise<string[]> {
  const sql = kind === "booking" ? "SELECT id FROM tv.bookings_due($1)" : "SELECT id FROM tv.wishes_due($1)";
  const { rows } = await getWorkerPool().query<{ id: string }>(sql, [limit]);
  return rows.map((row) => row.id);
}

export async function runDueItem(kind: ItemKind, id: string): Promise<void> {
  const sql = kind === "booking" ? "SELECT tv.run_due_booking($1)" : "SELECT tv.run_due_wish($1)";
  await getWorkerPool().query(sql, [id]);
}

export async function recordFailure(kind: ItemKind, id: string, code: string): Promise<FailureRecord> {
  const { rows } = await getWorkerPool().query<{ failures: number; retry_at: Date }>(
    "SELECT failures, retry_at FROM tv.record_settlement_failure($1, $2, $3)",
    [kind, id, code],
  );
  const row = rows[0];
  if (!row) throw new Error("record_settlement_failure returned no row");
  return { failures: row.failures, retryAt: row.retry_at };
}

export async function clearFailure(kind: ItemKind, id: string): Promise<void> {
  await getWorkerPool().query("SELECT tv.clear_settlement_failure($1, $2)", [kind, id]);
}

/** Removes retry records of items that were settled by someone else while they were waiting. */
export async function forgetSettledRetries(): Promise<void> {
  await getWorkerPool().query("SELECT tv.forget_settled_retries()");
}

export async function readBacklog(): Promise<Backlog> {
  const { rows } = await getWorkerPool().query<Backlog>("SELECT waiting, stuck FROM tv.settlement_backlog()");
  const row = rows[0];
  if (!row) throw new Error("settlement_backlog returned no row");
  return row;
}
