# Proposed dispute database interfaces

These functions are pending. Each call returns one non-null JSONB object
matching the strict Zod schemas in `disputeValidation.ts`. Use lowercase UUIDs,
camelCase keys, explicit nulls and UTC timestamps with six fractional digits.
Serialize each BIGINT as canonical decimal text before building JSON. Amounts
range from "0" through "9223372036854775807". Booking cost must be positive.

The first argument is always the verified actor UUID. Recheck account activity
and resource authorization inside each function. Restrict execution to approved
interfaces and keep tables and internal financial functions private.

## Calls and result shapes

All function names and enum types below belong to the tv schema.

| Function and arguments | Result and access |
| --- | --- |
| `submit_report(uuid, uuid, report_reason, text)` | Participant submits booking ID, reason and trimmed description. Return the newly created OPEN report for this actor and booking. |
| `reports_for(uuid, report_status, integer, text)` | Return only the actor's reports as `{reports, nextCursor}`. |
| `report_details(uuid, uuid)` | Return the requested report by ID to its reporter or an authorized administrator. Another booking participant has no automatic access. |
| `dispute_queue(uuid, booking_status, integer, text)` | Admin only. Return `{disputes, nextCursor}` with one entry per DISPUTED or UNDER_REVIEW booking, including those without reports. |
| `dispute_details(uuid, uuid)` | Admin only. Return the requested queue entry with providerId, consumerId and reports from distinct participants in that booking. |
| `resolve_dispute(uuid, uuid, bigint, boolean, text)` | Admin submits booking ID, provider award, service finding and trimmed notes. Return the new resolution summary plus resolvedBy and resolutionNotes. |
| `resolution_for(uuid, uuid)` | Return only the requested booking's resolution summary to its participants or authorized administrators. Exclude internal notes and resolver identity. |

- A report contains id, bookingId, reporterId, reason, description, status,
  createdAt, updatedAt and resolvedAt. Only RESOLVED reports have a resolution timestamp.
- A queue entry contains bookingId, booking status as status, booking creation
  time as createdAt and costMinutes. Report and booking statuses are separate.
- A resolution summary contains id, bookingId, providerCreditMinutes,
  consumerRefundMinutes, serviceOccurred and createdAt.

## Report lifecycle and text

For every report, require `createdAt <= updatedAt`. RESOLVED requires
`createdAt <= resolvedAt <= updatedAt`. Every other status requires a null
resolvedAt. Preserve microsecond precision when comparing these values.

DISPUTED details require one or two reports. An automatic UNDER_REVIEW case
may have none. Only OPEN and UNDER_REVIEW reports may appear inside these
unresolved cases. Each report must belong to the booking, be created no earlier
than the booking, and have a distinct ID and a distinct participant reporter.
Never drop an inconsistent report to make the response pass validation.

Descriptions and resolution notes must be trimmed, nonblank, free of U+0000
and 1–5,000 UTF-16 code units after trimming. Match JavaScript trim semantics
and length counting when specifying database validation. PostgreSQL character
counts differ for supplementary characters. Return the stored text unchanged.
Check legacy rows for incompatibilities before rollout. The existing NOT NULL
constraints alone do not enforce this contract.

## Transaction and authorization guarantees

Reuse `act('report')` and `act('resolve')` inside their respective wrappers.
Return the exact inserted row in the same transaction using the unique
booking/reporter pair or booking ID. Do not select the latest row by time.
The current act function returns void. Keep eligibility, deadlines, escrow
freezing, settlement, evidence retention and audit effects in PostgreSQL.
Only PostgreSQL computes refunds, enforces allocation conservation and handles
wallet or wish-funded accounting. Preserve the explicit service finding
independently of the amount awarded.

### Proposed independence and access rules

Verify a non-null active actor on every call. Derive the provider and consumer
from the booking. Either may submit their own report within the allowed window
and read the public fields of their booking's resolution. Only the reporter
may read their complaint through participant access. Scope personal history
to the actor before filtering or paging.

Require a current ADMIN role for the queue, investigation, privileged reads
and resolution. Exclude the administrator's own bookings from the queue.
Reject privileged access when the administrator is either participant, while
preserving their ordinary participant rights. Recheck independence against the
locked booking in the resolution transaction before invoking act. Its existing
role check alone allows self-resolution. This policy still needs team approval
and database enforcement. Audit investigation and decision access without
including complaint text or internal notes in logs.

### Financial reconciliation

PostgreSQL must validate the award against the locked reservation and ensure
the provider allocation plus the refund allocation equals the reserved amount.
Keep report updates, booking closure, evidence scheduling, settlement, ledger
entries and success auditing atomic. Verify wish-funded allocations against
wish accounting rather than assuming a direct consumer wallet credit.

A timeout, connection loss or rejected response shape can follow a committed
transaction. Never automatically retry a write or post a compensating payment.
For a report, query the actor's history for the booking. For a resolution,
retrieve the immutable decision by booking ID and compare the visible fields
with the submitted award and service finding. An independent authorized
operator should verify the resolver, notes, reservation and ledger if the
outcome remains uncertain. Escalate mismatches before any further write.

## Pagination and errors

Both lists accept a nullable status, a limit of 1–50 and a nullable cursor.
Authorize and filter before paging. Order descending by (created_at, id) on
reports or bookings respectively. Decode `YYYY-MM-DDTHH:mm:ss.ffffffZ~UUID`
and apply a strict tuple less-than boundary. Return distinct IDs. Fetch one
extra row to detect more results. Only a full page with more results gets
the last emitted row's cursor. Otherwise return nextCursor null and an empty
array when exhausted.

The administrative queue is live. Its cursor uses booking creation time and
booking UUID, never report or resolution time. A resolved case can disappear
between requests, and a newly disputed booking may sort before the current
cursor. Restart from the first page after a decision or filter change.
Return an empty array and null cursor if no matching cases remain.

### Stable error identifiers

Proposed wrapper SQLSTATEs below require a coordinated controller update
before use. The current controller recognizes the existing signals only.
Keep machine identifiers independent of PostgreSQL message wording.

| Proposed SQLSTATE | Condition | Current signal | HTTP |
| --- | --- | --- | --- |
| TV401 | Invalid cursor | P0001 invalid cursor | 400 |
| TV403 | Disabled actor, insufficient role or conflict of interest | P0001 disabled, admin or unauthorized | 403 |
| TV404 | Missing or inaccessible private resource | P0002 or P0001 private | 404 |
| TV411 | Duplicate report | 23505 reports_booking_id_reporter_id_key | 409 |
| TV412 | Duplicate resolution | 23505 dispute_resolutions_booking_id_key | 409 |
| TV413 | Reporting unavailable | P0001 window | 409 |
| TV414 | Ineligible resolution or invalid allocation | P0001 resolution | 409 |
| TV415 | Reservation conflict | P0001 settled or no hold | 409 |

Map only recognized constraints and conditions. Conceal private resource
existence consistently. Unexpected failures, including unknown uniqueness
errors and malformed database responses, receive a generic 500. Never expose
SQL text, parameters, financial internals or exception details.
