# Concurrent verification

Run tests/run.py from the database directory. It creates a disposable cluster. races.py starts two independently authenticated connections behind a thread barrier for each pair. Both calls use autocommit and a ten-second statement timeout. The winner is intentionally unspecified.

| Competing operations | Required result |
|---|---|
| Two 81-minute requests against 120 minutes | One succeeds, one insufficient balance |
| Same person as provider and consumer at the same instant | One succeeds, one conflict |
| Report and scheduler within the open window | Both calls return, hold frozen |
| Late report and overdue release | Report rejected, released once |
| Two non-overlapping 81-minute requests from a 100-minute wish | Only one reserves |

The separate retention simulation checks deletion failure and retry. The fifth SQL suite exercises the final approvals. Additional staging work: pause one transaction after locking, observe the waiting backend, terminate the first connection and verify rollback. Verify recovery after an abrupt crash and check terminal history counts. The controlled restart and repeated worker scan passed with one refund. Repeat at the exact deadline under clock skew. Race token rotation, duplicate admin decisions and final fundraising contributions. Inspect lock waits and p95 latency under realistic concurrency. These follow-up stress and restart scenarios are unexecuted.
