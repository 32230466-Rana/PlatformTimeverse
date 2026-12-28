# Proposed notification SQL interfaces

All four functions are pending. Each service query expects exactly one row
with one non-null JSONB object aliased as `result`. Use only the fields below.
Return lowercase UUIDs, UTC timestamps formatted as
`YYYY-MM-DDTHH:mm:ss.ffffffZ` and canonical nonnegative BIGINT decimal strings
for counts, including `"0"`.

## Access and errors

The backend supplies the actor from verified authentication. Reject null or
inactive actors and enforce recipient ownership on every read and update,
including for administrators. Never accept a recipient override. Restrict
runtime execution to the reviewed interfaces, with a fixed trusted search
path and no PUBLIC execution. Keep direct table access, `inbox_for` and
notification generation private.

Use P0002 for both missing and foreign notification IDs. Reserve P0001 with
the exact messages `disabled` and `invalid cursor` for the corresponding
business errors. The HTTP integration should allowlist these as 403 and 400,
map P0002 to 404, and sanitize unexpected failures. The service propagates
query failures and treats malformed results as internal errors.

## Inbox

`tv.notifications_for(actor uuid, page_limit integer, cursor text, unread_only boolean, notification_type_filter tv.notification_type)`

Return `{ notifications, nextCursor }`. Each item contains exactly
`id, type, title, message, bookingId, wishId, readAt, createdAt`.
The two reference IDs and readAt may be null. Use the existing six enum
values, nonblank text and a title of at most 150 characters. Keep recipient
IDs and deduplication keys private. Reading a page never marks items read.

- Default limit 20, permitted range 1–50. Reject invalid limits. Filter by
  actor, optional type (NULL means all) and unread status before pagination.
  Only require `read_at IS NULL` when unread_only is true.
- NULL cursor starts the first page. Parse subsequent `createdAt~id` cursors
  strictly and use `(created_at, id) < (cursor_time, cursor_id)` with
  `ORDER BY created_at DESC, id DESC`. Preserve all six fractional digits.
- Fetch limit plus one. Only when the extra row exists, return the cursor
  of the last emitted item. Otherwise return null, including on an empty
  page. Unread results are live and may shrink between requests.

## Unread count

`tv.notification_unread_count(actor uuid)` returns `{ unreadCount }`.
Count all unread rows for this recipient independently of pagination and type.

## Read operations

- `tv.mark_notification_read(actor uuid, notification uuid)` returns
  `{ id, readAt }` for the requested owned row. Atomically set the database
  timestamp only if unread. Repeated or concurrent requests must preserve
  and return the first timestamp. Never return a timestamp before creation.
- `tv.mark_all_notifications_read(actor uuid)` returns `{ updatedCount }`.
  Use one atomic update scoped to the actor's unread rows and count only
  rows changed. Preserve prior timestamps. Rows inserted after the statement
  snapshot remain unread. A repeat with no new unread rows returns zero.

Integration tests must verify ownership, disabled accounts, equal timestamps,
concurrent reads and inserts, and runtime privileges against PostgreSQL.
Event delivery and deduplication belong to trusted producers outside this API.

## Pending team decisions and integration

- M2 remains open. A 2,000-character message limit is proposed for team
  approval. The database currently uses TEXT. Until approved, messages must
  be nonblank and free of null characters, with no new length restriction.
  Coordinate producer validation, existing rows, SQL results and Zod before
  enabling a limit. A single invalid item causes the whole page to fail.
- Once develop is integrated, provide the verified req.user.id resolver and
  pass { HttpError, parseInput, mapPgError } as the third controller argument.
  Use the same HttpError class as errorMiddleware. Register express.json()
  before the router and the shared 404 and error middleware after it.
  Retire the standalone fallback when all callers use the shared utilities.
- Send no body or an empty JSON object. Unsupported body types and unparsed
  framed requests return 415. The shared JSON parser handles malformed JSON
  and request size limits.
