# Background worker (TV-28, TV-67)

One separate process settles what time has made due:

* bookings: unanswered requests expire with a full refund, finished bookings open their report window,
  closed windows are settled (`bookings_due` / `run_due_booking`);
* wishes: one 30-day extension when at least half was raised, otherwise close and refund unused minutes
  pro rata (`wishes_due` / `run_due_wish`).

All money rules stay in PostgreSQL. The worker only asks "what is due?" and runs each item as its own
transaction.

## Running it

```
node init-worker-env.mjs          # once: adds WORKER_DATABASE_URL (random password) to ../.env if missing
npm run db                        # sets the tv_worker password from that URL (the worker_role migration creates the role NOLOGIN)
node --env-file=../.env worker.ts          # every 60 s until stopped (Ctrl+C / SIGTERM stops cleanly)
node --env-file=../.env worker.ts --once   # one pass, then exit (for cron / a scheduler)
```

`start-dev.ps1` does the first three steps and stops the worker with the API.

## Restricted role, checked on every pass

`tv_worker` can run exactly eight functions (`bookings_due`, `wishes_due`, `run_due_booking`, `run_due_wish`
and the four retry-bookkeeping functions of the settlement_retry_state migration) and has no table access. The API role
(`tv_runtime`) cannot run the first four.

The URL in `.env` is not trusted. At the start of every pass `worker/workerIdentity.ts` asks PostgreSQL who the
connection really is and refuses to run (exit code 1, nothing processed) when:
* the user is not `tv_worker`, or `SET ROLE` is in use (`session_user` differs);
* the role is a superuser or has CREATEROLE, CREATEDB, REPLICATION or BYPASSRLS;
* the role is a member of any other role;
* it can run any `tv` function beyond the eight, or lacks one of them;
* it has any table or column privilege in `tv` or `tv_meta`, or owns any object.

Tests: `lifecycle.test.ts` ("the worker refuses any login that is not the restricted tv_worker") connects as
`tv_runtime` and as the superuser and widens `tv_worker` one right at a time.

## Retry policy (stored in the database)

A failed item (for example a wallet that cannot take a refund) is rolled back completely and logged with its id and
SQLSTATE only. The worker then calls `record_settlement_failure`, which stores the failure count and the next
attempt in `tv.settlement_retries` (settlement_retry_state migration): after 1, 2, 4, 8, 16, then every 30 minutes. A success
deletes the record.

* `bookings_due` and `wishes_due` leave out items whose retry time has not come. Failing items therefore cannot
  fill the list (it holds at most 200), and healthy items are always reached, however many are failing.
* Nothing is given up. An item that keeps failing comes back every 30 minutes for as long as it is due. From the
  5th failure it is logged as "needs attention" and counted in the pass summary (`needing attention`).
* Because the schedule is in the database, a worker restart, a second worker, or a pass that stops at its limit of
  1,000 items per pass loses nothing: counts and times are untouched until the item is actually tried again.
* Records of items that were settled by someone else in the meantime (a provider confirming, a donor funding the
  wish) are removed at the end of every pass (`forget_settled_retries`).

## Result of a pass and exit codes

| status | meaning | `--once` exit code |
|---|---|---|
| success | everything due was settled, or nothing was due | 0 |
| partial | some items were settled but some failed (or a step could not read its list, or the retry backlog could not be read); retries are scheduled | 2 |
| failed | nothing could be settled: every item failed, or the database could not be used, or the login was rejected | 1 |
| skipped | another worker holds the pass lock | 0 |

The log line of every pass states the status, how many items were settled and failed, how many wait for a retry and
how many need attention. A pass never reports success while an item has failed or while the retry backlog cannot be read; the log then says "retry backlog unknown".

Only one worker process runs a pass at a time (a PostgreSQL session lock, `pg_try_advisory_lock(261741)`,
released automatically if the process dies). Running two is safe, the second one skips the pass.

## Rate limiting (API, not the worker)

`middleware/rateLimit.ts` limits each signed-in user on `/api/wallet`, `/api/bookings` and `/api/wishes`:
reads 120/min, writes 30/min, creating a wish 10 per 10 minutes. Override with `RATE_LIMIT_READS_PER_MIN`,
`RATE_LIMIT_WRITES_PER_MIN`, `RATE_LIMIT_WISH_CREATE_PER_10MIN`. Over the limit: `429 RATE_LIMITED` with
`Retry-After`. Counts are kept in each API process. Expired counters are dropped as requests arrive and the table never
holds more than 50,000 users (the oldest counter is dropped first). With N instances behind a load balancer a
user can make about N times the limit and a restart resets the counts: divide the values by N or use sticky
sessions. Sharing the counters would need Redis or a database write per request (which would queue behind the global write
lock), so this was left out on purpose. See the comment at the top of `rateLimit.ts`.
Authentication routes are not covered by this limiter.
