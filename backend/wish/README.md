# Wish Tree API

Routes (all need a bearer token), mounted at `/api/wishes`:

| Route | What it does |
|---|---|
| `POST /` | Create a wish `{categoryId, title, description, targetMinutes}`. The server sets the 30-day deadline. |
| `GET /` | List wishes (`mine`, `status`, `categoryId`, `limit`, `offset`). |
| `GET /:id` | One wish. Spent/consumed/refunded minutes are shown to the owner only. |
| `POST /:id/contributions` | Give minutes `{amountMinutes}`. Needs an `Idempotency-Key` UUID header; a resend is safe. |
| `GET /:id/contributions` | The caller's own contributions to this wish. |
| `GET /my-contributions` | All of the caller's contributions. |
| `POST /:id/cancel` | Owner only, only while nothing has been used; refunds every donor. |

Wish-funded bookings use `POST /api/bookings` with `wishId`.

All money rules stay in the database (`wish`, `donate`, `sweep`, `spent`, `book`, `settle`);
migration `024_wish_tree_api.sql` only adds safe wrappers and reads. Minutes are strings in JSON.
The background worker (`worker.ts`, see `worker/README.md`) also sweeps due wishes: one automatic 30-day
extension when at least half was raised, otherwise close and refund unused minutes pro rata.

Creating a wish accepts an optional `Idempotency-Key` header (UUID). With it, a resend returns the wish that key created (201, same body); the same key with different details is `409 REQUEST_ID_REUSED`. Without it nothing changes (a second create is `409 ACTIVE_WISH_EXISTS`).
