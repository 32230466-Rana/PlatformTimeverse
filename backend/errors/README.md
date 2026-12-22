# Shared error handling and validation (TV-90)

One response shape for every API error:

```json
{ "error": "Invalid request data", "code": "VALIDATION_ERROR", "details": [{ "field": "minutes", "message": "..." }] }
```

`details` only appears on 4xx. **5xx responses never contain internal text**: they are always
`{ "error": "An unexpected error occurred" | "Service temporarily unavailable", "code": "..." }`.

## Files

| File | Purpose |
|---|---|
| `errors/HttpError.ts` | `new HttpError(status, "CODE", "Message", details?)` |
| `errors/pgError.ts` | Maps PostgreSQL errors to `HttpError`; `getBusinessMessage()` reads custom `P0001` messages |
| `validation/validate.ts` | `parseInput(schema, input)` - Zod validation, typed result |
| `middleware/errorMiddleware.ts` | `notFoundMiddleware` (JSON 404) and `errorMiddleware` (the only place that writes error responses) |

## 1. Mount (already done in `server.ts`)

Both go after **every** route, in this order. If you add a router, mount it above them.

```ts
app.use(notFoundMiddleware);
app.use(errorMiddleware);
```

## 2. Write controllers without try/catch

Express 5 forwards errors from `async` handlers, so just throw:

```ts
import { parseInput } from "../validation/validate.ts";
import { HttpError } from "../errors/HttpError.ts";

const bodySchema = z.object({ serviceId: z.uuid(), minutes: z.number().int().positive() });

router.post("/bookings", authenticateToken, async (req, res) => {
  const input = parseInput(bodySchema, req.body);   // typed: { serviceId: string; minutes: number }
  const booking = await service.book(userId, input);
  if (!booking) throw new HttpError(404, "SERVICE_NOT_FOUND", "Service not found");
  res.status(201).json(booking);
});
```

Invalid input becomes `400 VALIDATION_ERROR` with `details`. Use `parseInput` for `req.body`,
`req.params` and `req.query` (validate each, or one object).

Existing controllers that catch and respond themselves keep working unchanged.

## 3. Database errors

You do nothing for these; the middleware maps them:

| SQLSTATE | Response |
|---|---|
| 23505 / 23503 / 23P01 | 409 `DUPLICATE_RESOURCE` / `REFERENCE_CONFLICT` / `RESOURCE_CONFLICT` |
| 23502 / 23514 / 22xxx (format, length, range) | 400 `MISSING_DATA` / `CONSTRAINT_VIOLATION` / `INVALID_DATA_FORMAT` |
| P0002 | 404 `NOT_FOUND` |
| 40001, 40P01, 55P03 | 503 `DATABASE_BUSY` |
| 57014 (statement timeout) | 503 `DATABASE_TIMEOUT` |
| 08xxx, 53300, 57P01, connection/pool timeouts | 503 `DATABASE_UNAVAILABLE` |
| anything else | 500 `INTERNAL_SERVER_ERROR` |

## 4. Business errors (`P0001`) belong to your module

The SQL functions raise `P0001` with a short message (`overlap`, `insufficient`, `window`, ...).
The shared code deliberately does **not** map these: their meaning depends on the module.
Unmapped ones are a safe 500. Map yours in your service layer:

```ts
import { getBusinessMessage } from "../errors/pgError.ts";

try {
  await pool.query("SELECT tv.book(...)", params);
} catch (error) {
  switch (getBusinessMessage(error)) {
    case "overlap":      throw new HttpError(409, "BOOKING_OVERLAP", "Time slot already booked");
    case "insufficient": throw new HttpError(409, "INSUFFICIENT_CREDITS", "Not enough credits");
    case "unauthorized": throw new HttpError(403, "FORBIDDEN", "Not allowed");
  }
  throw error; // everything else goes to the shared middleware
}
```

Always rethrow what you do not recognise.

## Rules

- Never put a raw database or exception message in an `HttpError` message.
- Do not write `res.status(500)` yourself; throw.
- Logs (server only) contain: method, path (no query string), status, code, SQLSTATE, constraint
  name and the `P0001` rule name. Never request data or database messages.
- Body-parser errors are handled: invalid JSON 400, over 100 kb 413, bad/unsupported encoding 400/415.

## Tests

```
cd backend
node --test tests/errorHandling.test.ts     # no database needed
npm run check                               # type check
```
