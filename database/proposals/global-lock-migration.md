# The global write lock: verification, limits and a future migration (documentation only, the lock is unchanged)

## What it is
Every write function starts with `gate(u)`, which takes `pg_advisory_xact_lock(261739)` before touching
anything. All writes in the system are therefore executed one at a time, in order. This is deliberate:
it makes the money rules (wallet balances, escrow, wish pools, one active wish per user) trivially free of
races and deadlocks, and it is why the tests can state exact balances.

## What was verified (`backend/tests/globalLock.test.ts`, run against a real PostgreSQL 17)
* Every volatile function that `tv_runtime` or `tv_worker` can run takes the lock through `gate()`, either directly
  or through `act()` / `sweep()`. The only ones that do not are the retry bookkeeping functions of the settlement_retry_state migration,
  which touch only `tv.settlement_retries`, never money.
* While one transaction holds lock 261739 a second writer waits (it fails with `lock_timeout` 55P03 in the test),
  and gets the lock after the first one commits or rolls back. A crashed transaction cannot leave it held, because
  it is a transaction-level lock.
* The lock is re-entrant inside one transaction (`gate()` can be called more than once) and `gate()` refuses
  anything but READ COMMITTED, so a snapshot can never be older than the lock.
* The worker's own pass lock (261741) is a separate key and does not block writers.
* Behaviour under load is covered by the concurrency tests: the simultaneous booking and confirmation tests in
  `lifecycle.test.ts`, the concurrent contribution tests in `wish.test.ts`, and the money audit (`wishaudit.sql`).
* Correctness guarantee: with one lock for all writers, deadlocks between functions are impossible and every
  function sees the committed result of the one before it. What it does not give: protection from a function that
  forgets to call `gate()`. The catalog test above fails if a new writing function is added without it.

## Limit
Measured on a two-core scratch PostgreSQL 17 (trivial transactions: `gate()` plus one row update, 1, 4 and 16 concurrent
sessions): about 2,400 / 2,500 / 2,400 transactions per second. The rate does not rise with concurrency, which is the
lock at work. Real booking and wish transactions do much more work, hence the estimate below.
Throughput of all writes is bounded by 1 / (average transaction time). With transactions of about 2-10 ms
that is roughly 100-500 writes per second for the whole platform, however many API servers or CPUs exist,
and a slow transaction (the worker settling an item, a 4 s statement timeout) delays every writer behind
it. Reads are not affected. For a student platform this is far above the expected load; it is a ceiling,
not a present problem. The worker's statement timeout (15 s) and one item per transaction keep any single
holder short.

## Future migration (staged, do not start without approval)
1. **Measure first**: log time spent waiting for lock 261739 (`pg_locks`, `pg_stat_activity`) under a load test.
   Only continue if p95 write latency is dominated by the wait.
2. **Per-user locks, ordered**: replace the global key by `pg_advisory_xact_lock(hashtextextended(user_id))`
   for the users a function touches, always taken in ascending order (booking: consumer and provider;
   donation: donor and wisher) to avoid deadlocks. Functions that only touch one wallet can then run in parallel.
3. **Per-object locks for shared pools**: wish pool and booking rows use `SELECT ... FOR UPDATE` on the row
   (already the case for the worker's items); keep the one-active-wish unique index as the final guard.
4. **Keep the global lock for the rare cross-cutting operations** (sweeps, admin corrections) behind a different key.
5. **Roll out per function**, one migration each, with the existing concurrency tests (the 6-way simultaneous
   requests, the money conservation audit and the 57-scenario script) run against each step, plus a lock-order test.
6. **Rollback**: each step is a `CREATE OR REPLACE FUNCTION` of `gate`, so the previous migration's body can be restored.
Risks: lost-update and deadlock bugs that the global lock currently makes impossible; this is why step 1 decides
whether the work is worth doing.
