# Proposed audit retrieval interfaces

Both functions are pending. The service expects exactly one non-null JSONB
object per call, aliased as `result`. UUIDs are canonical lowercase strings.
Timestamps are UTC, formatted as `YYYY-MM-DDTHH:mm:ss.ffffffZ`. Require AD
years 0001–9999 for returned timestamps, date bounds and cursor timestamps.
Reject year zero before conversion. Normalize input bounds to six digits.

## Authorization and immutability

The first argument comes only from the verified administrator session. Require
a non-null, active user with the current ADMIN role on every call, including
each page. The actorUserId filter identifies an event subject and never
authorizes the caller. Use a fixed trusted search path, revoke PUBLIC execution
and allow tv_runtime to execute only the restricted retrieval interfaces for
this module. Keep audit writers, trigger helpers and direct table access private.

Preserve the existing protections against updates, deletes and truncation.
Record authorized investigations through trusted append-only auditing after
selecting the result, in the same transaction. Avoid recursive auditing and
exclude raw filters, credentials and payloads from investigation events.

## tv.audit_logs_for(admin_id uuid, filters jsonb, page_limit integer, cursor text)

Return `{ auditLogs, nextCursor }`. Each summary contains exactly
`id, actorUserId, action, entityType, entityId, requestId, outcome, createdAt`.
The actor may be null for system events. Entity and request IDs may also be
null. Action and entity type are identifier labels matching auditValidation.ts.
Omit both change objects from summaries.

Validate the JSON object independently. Reject unknown properties and combine
the following optional filters with AND before pagination.

- Exact UUID matches for actorUserId, entityId and requestId.
- Exact case-sensitive action and entityType matches. Trim filter values.
  Both exact filters and returned labels must match `^[A-Za-z][A-Za-z0-9_.-]{0,99}$`.
- Exact outcome of SUCCESS or FAILURE.
- Inclusive from and exclusive to on created_at. Require from < to if both exist.
- Trimmed search (2–100 characters) matches a case-insensitive literal substring
  of action OR entityType. Treat % and _ literally. Never search JSONB payloads.
  Reject Unicode control and format characters (including bidi controls)
  and line/paragraph separators before trimming any text filter. Use bound
  values without dynamic SQL.

An empty object means no filters. Accept limits 1–50 (service default 20).
NULL starts a page sequence. Otherwise validate the `createdAt~id` cursor and
apply a strict `(created_at, id) < (cursor_time, cursor_id)` boundary. Order by
both fields descending. Fetch one extra row and emit the final returned row's
cursor only when more rows exist. Return null at exhaustion, including empty
pages. Preserve microseconds and return each ID once.

## tv.audit_log_details(admin_id uuid, audit_log_id uuid)

Return the requested summary plus `oldValues` and `newValues`. Build a fresh
projection in SQL. Only a SUCCESS event for RECLASSIFY on services with a
non-null entityId may expose changes. Both objects must then contain exactly
`{ category: UUID }`, with distinct old and new IDs. Return two nulls for
unapproved, missing or inconsistent changes. The service rejects inconsistent
populated details. Never return raw JSONB, tokens, private content
or storage keys. The service rejects unexpected fields and mismatched IDs.

## Errors and verification

Use P0002 for unavailable records and P0001 with allowlisted messages
`disabled`, `admin`, `invalid filters` or `invalid cursor`. The HTTP layer
should map these to 404, 403 or 400 and sanitize unexpected errors. The
service propagates query failures without retrying investigation events.

Inject develop's parseInput, HttpError and mapPgError together. Audit handles
the allowlisted P0001 cases locally and delegates generic failures to the
shared mapper and Express error middleware. Until integration, the standalone
fallback handles P0002 and uses the same sanitized 503 codes for timeout,
contention and connection failures. Unexpected failures return a generic 500.
Remove the fallback when the shared utilities are always available.

Verify inactive and demoted administrators, runtime privileges, redaction,
append-only protections and pagination during concurrent inserts against
PostgreSQL once these functions exist. Mock tests cannot establish those guarantees.
