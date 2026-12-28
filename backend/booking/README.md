# Booking module

Routes (all need a bearer token; the acting user always comes from the token, never the body):

| Method and path | What it does |
|---|---|
| `POST /api/bookings` | Request a booking. `Idempotency-Key` header (UUID) becomes the booking id; a retry returns the same booking. |
| `GET /api/bookings`, `GET /api/bookings/:id` | List (paged) or read your bookings. |
| `POST /:id/accept`, `POST /:id/reject` | Provider answers a request. |
| `GET /:id/cancellation` | Preview what cancelling would cost now. Writes nothing. |
| `POST /:id/cancel` | Cancel. Optional body `{ "reason": "..." }` (max 500 characters) is saved in the history. |
| `POST /:id/confirm` | Say the service took place (after it ended, inside the report window). |
| `POST /:id/no-report` | After both confirmed: nothing to report. When both say so, the provider is paid at once. |
| `GET /:id/completion` | Who confirmed, the report deadline, and whether the window is open. |
| `GET /:id/history` | Status timeline with who changed it (`consumer`, `provider`, `admin`, `system`) and the cancellation reason. |
| `GET /:id/escrow` | The credits held for the booking and how they were settled. |
| `GET /reserved-credits` | Your open wallet holds in total. |

Reporting a problem and resolving disputes belong to the Reports and Disputes module (Tarek).

## Where the rules live

All pricing, locking and money movement stay in PostgreSQL (`act`, `book`, `settle`, `post`). The API role
cannot call them; it only gets small wrappers and read functions (migrations 015-022). The backend maps
the database's short business messages to HTTP errors (`bookingService.ts`, `BUSINESS_ERRORS`).
Minutes are bigint, so they are returned as decimal strings.

## Lifecycle

`REQUESTED -> CONFIRMED -> AWAITING_COMPLETION -> COMPLETED`, with `REJECTED`, `EXPIRED`, `CANCELLED`,
`DISPUTED` and `UNDER_REVIEW` as the other outcomes. The credits are held when the booking is requested
and settled exactly once: released to the provider, refunded to the consumer, or split (cancellation
penalty, dispute resolution).

* Report window: 24 hours after the booking ends; 10 minutes after the second confirmation.
* If either side confirmed and nobody reported, the provider is paid when the window closes.
* If nobody confirmed, the booking goes `UNDER_REVIEW` and the credits stay frozen.

## Worker

The background worker is its own process with its own restricted database login (`tv_worker`, migration 025), no longer part of the API. See `backend/worker/README.md` for how to run it, the retry policy and the limits.
