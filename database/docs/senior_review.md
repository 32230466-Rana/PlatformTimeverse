# Architecture review and validation · 17 December 2026

## PostgreSQL 17.6 results

A newly initialized disposable cluster accepted all ten migrations and the separate diagram DDL. Catalog counts exclude extension objects and test helpers. The schema has 26 tables, 205 columns, 26 primary keys, 42 foreign keys, 15 UNIQUE constraints, 41 checks, one GiST exclusion, 76 indexes including backing indexes, 28 functions and 31 user triggers. Eight additional unique indexes include normalized keys and conditional financial guards.

Five SQL suites and five two-connection races passed. No final suite failed. The race runner received one insufficient-funds rejection, one cross-role overlap rejection and one restricted-pool rejection. Reporting froze funds before the deadline. A late report failed while the eligible release succeeded. These are single runs with synchronized starts, not a load test. The SQL suites contain expected exceptions and postcondition checks. Successful execution does not establish exhaustive branch coverage.

Not executed: ungraceful crash recovery, scheduler deployment, external evidence deletion, backend login and authorization integration, production-scale plans, or interactive DrawDB import of this 26-table design. The runner stopped and restarted PostgreSQL with an unanswered request, ran worker.sql twice and verified EXPIRED, one refund and wallet reconciliation. Windows initdb reported restricted-token diagnostics in the sandbox but completed successfully. The final test process exited zero. The registration role test verifies the absence of an admin argument. A deployment-specific privilege test with real service roles remains required.

## Design findings

The shared profile key and unique wallet and reservation keys enforce at most one dependent. Only the entry functions guarantee creation together. Conversation and resolution participation is optional. User skills is a composite junction. The composite service reference already establishes service existence. A redundant service-only FK was omitted in this baseline. Wishes precede bookings and contributions precede ledger references. Audit targets intentionally lack FKs.

Booking price and policy isolate past agreements. The reservation copies cost from the locked offer in the same function. Wallet balances cache signed movements. Detect drift by comparing each balance with the sum of its ledger rows. At platform level, initial grants must equal available balances plus open personal holds plus contributions in open wishes less provider payouts from those wishes. Do not add restricted holds a second time. Reconcile closed wishes against donor consumption and refunds.

## Enforcement boundary

All sensitive writes must use the reviewed entry functions. Owner SQL can bypass cross-table checks and must be separately controlled. The transaction advisory lock serializes all gated operations, including sensitive reads. This is conservative and limits throughput. Profile before replacing it with sorted resource locks. Each request must run in a short READ COMMITTED transaction. Retry serialization failures or deadlocks using the same identifiers. Never wait for network I/O while holding locks.

The diagram uses varchar(40) for enums, omits generated defaults, checks, expression and partial indexes, exclusions, routines, permissions and seeds. See the dictionary for enum labels. The drawing is unsuitable for deployment. Calendar conflict checks require the booking function. The availability exclusion alone cannot protect a participant across two roles.

## Final approval validation

Five SQL suites, five two-session races, one simulated storage lifecycle and one controlled restart with repeat worker execution passed. Zero failed in the final run. The added suite checks both deadline branches, inactive-user refund, frozen pool closure, category protection, access control, rate limiting, evidence scheduling, thread closure, and independent review findings. The mock verifies early exclusion, rollback on failed deletion and one successful retry. Real storage and external abuse screening remain integration work.

Additional functions are category_guard, reclassify, disable_user, category_activity and evidence_open. Additional triggers are category_lock and open_only.

## Routine inventory

- Access and credentials — gate, require, register_user, consume, rotate, revoke_sessions.
- Money and scheduling — post, spent, donate, wish, sweep, book, act, settle.
- Access-controlled reads and feedback — chat, evidence_key, inbox_for, review.
- Internal audit and triggers — audit, stamp, deny, seal, history. Triggers maintain update times, reject edits and truncation on protected records, lock snapshots and ownership, seal published terms and append state changes.

Before deployment, configure operational limits, provision least-privilege wrappers, test the scheduler and audit failure delivery, and validate backups and recovery. No production-readiness claim is made.
