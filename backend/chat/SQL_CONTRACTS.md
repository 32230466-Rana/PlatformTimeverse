# Chat database contracts (proposed)

The seven restricted functions called by `chatService.ts` are pending. Each must
return one non-null JSONB object matching its strict schema in `chatValidation.ts`.
Use canonical lowercase UUIDs and UTC timestamps with six fractional digits.
The first argument is the verified session actor. Check account activity and
authorization in PostgreSQL on every call, including subsequent pages.

## Participant access

- `conversations_for`, `conversation_details` and `conversation_for_booking`
  restrict results to the booking's provider or consumer. Include closed
  conversations and count only unread incoming messages.
- `messages_for` requires participation, including for administrators using
  this endpoint. Closed threads retain history. Reading never sets receipts.
- `send_message` requires an open thread and participant sender. Reuse the
  existing chat rules. Return the exact inserted row with unchanged normalized
  content. Selecting the latest history row cannot establish insertion identity.
  The API trims input and accepts 1–4,000 UTF-16 code units, excluding U+0000.
  PostgreSQL character counts can differ for supplementary characters. Agree
  equivalent validation and check existing data before rollout. The current
  table lacks a maximum and the API rejects oversized history rows.
- `mark_messages_read` must verify membership and locate the boundary message
  within the requested conversation before updating anything. Atomically stamp
  only unread incoming rows through that (created_at, id) tuple inclusive using
  server time. Preserve existing timestamps. Return conversationId,
  throughMessageId and updatedCount. Replaying may update zero rows.

## Investigation and auditing

`dispute_messages` requires an active ADMIN who is neither participant and a
DISPUTED booking. Check the state and fetch the unique conversation through
its booking relationship in the same transaction. Audit every successful page
as INVESTIGATE with the actor and conversation, including empty pages. Fail
the operation if auditing fails. Never send messages or change read receipts.

Return bookingId, conversationId, messages and nextCursor even on empty pages.
The API checks bookingId against the request and every message against
conversationId. Only SQL can establish the relationship between those IDs.

## Pagination

Order by (created_at, id) descending. A null cursor starts the first page.
Use a strict less-than tuple comparison with the supplied boundary. Return
unique resource IDs, with a limit of 1–50 (API default 20). Determine whether
another row exists before issuing a cursor, including at limit 50 where the
existing tv.chat cap prevents a single 51-row fetch. Encode the last returned
row as `YYYY-MM-DDTHH:mm:ss.ffffffZ~UUID`. Otherwise return null. An exhausted
page has an empty array. Never use a cursor as proof of access.

## Error mapping

| PostgreSQL signal | HTTP |
| --- | --- |
| P0001 invalid cursor | 400 |
| P0001 disabled, unauthorized or admin | 403 |
| P0001 private or P0002 missing resource | 404 |
| P0001 closed | 409 |
| Unexpected errors, timeouts, connection failures or invalid responses | 500 |

Use the same 404 for missing and inaccessible private resources, including
cross-thread receipt boundaries. Keep database details out of HTTP responses.
Avoid automatic retries of sends after ambiguous failures until deduplication
is available.
