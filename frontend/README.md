# TimeVerse frontend

The approved "Golden Hour" design (TimeVerse-Frontend-Design-v8), integrated with the real backend in `../backend`.
Every number on screen comes from the API; nothing is simulated.

## Run it locally

Two processes: the backend on `127.0.0.1:3100` and this Vite app on `http://localhost:5173`, which proxies `/api` to the backend
so the refresh cookie stays same-origin.

### 1. Backend

`backend/init-env.mjs` now writes every variable the backend needs (`ACCESS_TOKEN_SECRET`, `TOTP_ENCRYPTION_KEY`, `APP_BASE_URL`
included). An `.env` created before that change needs those three lines added by hand; PowerShell, from the repository root:

```powershell
node -e "const c=require('crypto');console.log('ACCESS_TOKEN_SECRET='+c.randomBytes(32).toString('hex'));console.log('TOTP_ENCRYPTION_KEY='+c.randomBytes(32).toString('base64'));console.log('APP_BASE_URL=http://localhost:5173')" | Add-Content .env
```

Then, as before:

```powershell
.\start-dev.ps1          # database, migrations (now 45), worker and API
```

Outside production (`NODE_ENV` not set to `production`) the backend prints verification and password-reset links to its console
instead of emailing them. Open the printed link in the browser; the frontend handles `/verify-email?token=…` and `/reset-password?token=…`.

### 2. Frontend

```powershell
cd frontend
npm ci
npm run dev
```

Open http://localhost:5173. `npm run build` type-checks and produces `dist/`; `npm run preview` serves that build with the same proxy.
To point at another backend: `$env:TV_API_URL="http://host:port"; npm run dev`.

## How it is wired

| Area | Files | Backend routes |
| --- | --- | --- |
| HTTP client, errors, refresh | `src/api/client.ts` | `POST /api/auth/refresh` on a 401, once, then retry |
| Typed endpoints | `src/api/endpoints.ts`, `src/api/types.ts` | every route under `/api` |
| Session | `src/session.tsx` | `GET /api/auth/me`, `POST /api/auth/logout` |
| Sign in, register, 2FA enrol/verify/recovery, verify email, reset | `src/AuthPage.tsx` | `/api/auth/*` |
| Explore, service, offer/edit, my services, availability | `src/pages/Marketplace.tsx` | `/api/services`, `/api/categories`, `/api/me/availability`, `/api/users/:id/availability`, `/api/users/:id/profile`, `/api/users/:id/reviews/summary` |
| Bookings, booking detail, cancellation preview, confirm, no-report, report, review | `src/pages/Bookings.tsx` | `/api/bookings/*`, `/api/bookings/:id/reports`, `/api/bookings/:id/reviews`, `/api/bookings/:id/resolution` |
| Wallet, ledger | `src/pages/Wallet.tsx` | `/api/wallet`, `/api/wallet/transactions`, `/api/bookings/reserved-credits` |
| Wish garden, community tree, contribute, create, cancel | `src/pages/Wishes.tsx` | `/api/wishes/*` |
| Messages, notifications, profile, skills, change password | `src/pages/Social.tsx` | `/api/conversations/*`, `/api/notifications/*`, `/api/me/profile`, `/api/skills`, `/api/me/skills/*`, `/api/auth/change-password` |
| Admin disputes, resolution, investigation, audit logs | `src/pages/Admin.tsx` | `/api/admin/disputes/*`, `/api/admin/audit-logs/*` |

- Minute amounts are bigint decimal strings end to end; `src/lib.ts` only formats them (and adds with `BigInt` where a total is shown).
- Booking and wish contributions send an `Idempotency-Key` that is reused on retry and rotated after success.
- The community tree reads the sum of every wish's `contributedMinutes` from `GET /api/wishes` and only grows after a successful
  `POST /api/wishes/:id/contributions` response. Refreshing the page re-reads the server.
- The design's own files (`style.css`, `auth.css`, `atmosphere.css`, `PageAtmosphere.tsx`, `treeGrowth.ts`, `public/assets`) are unchanged.
  Everything a real backend needed (loading, error and empty states, real forms, escrow states, admin) is in `src/integration.css`.

## Tests

- `npm run build` runs `tsc --noEmit` then Vite.
- `node --test tests/treeGrowth.test.mjs` covers the growth mapping.
- `e2e/` holds the browser scripts that were run against a disposable database (see `e2e/README.md`).

## Before anyone can be booked

A provider publishes availability windows on **My services → My availability** (`POST /api/me/availability`, migration 044).
`tv.book` refuses any session outside those windows with `409 PROVIDER_UNAVAILABLE`; the service page shows the windows and warns before sending.
