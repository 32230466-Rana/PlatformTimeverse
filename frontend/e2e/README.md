# Browser end-to-end scripts

These drove the integrated frontend against a **disposable** database during integration. They write data, so never point
them at the shared development database.

Order:

1. Start the backend with its console redirected to `backend.log` (the scripts read verification links from it) and the frontend on 5173.
2. `node seed.mjs` — four accounts through the real register → verify → 2FA enrolment flow (`users.json`).
3. Make one of them an admin (SQL as the database owner; there is no API for roles):
   `UPDATE tv.users SET role='ADMIN' WHERE email='admin@example.com';`
   Providers publish availability from the UI (My services → My availability) or `POST /api/me/availability`; the older
   scripts below predate that route and insert slots directly.
4. `node catalog.mjs` — categories, five services, one wish (`catalog.json`).
5. `python3 ui.py` — sign in, explore, book, wallet, donate to a wish (tree grows), provider accepts, chat, cancellation preview, admin pages, session survives reload.
6. `node dispute.mjs` prints a booking id; `python3 ui2.py <id>` — wrong 2FA code then retry, report after the session, admin reads the conversation and resolves, consumer sees the refund, mobile layouts.

The Python scripts use Playwright with a local Chrome (`executable_path`); adjust for your machine.
