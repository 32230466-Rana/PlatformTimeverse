-- TV-67: a separate, restricted database login for the background worker.
--
-- Problem: the worker ran inside the API process with the API's own role (tv_runtime), so a bug or
-- leak in either one gave the other's rights, and the worker could not be run or stopped on its own.
--
-- Now: the worker is its own process and logs in as tv_worker. That role can
--   * connect and use the tv schema, and
--   * run exactly four functions: bookings_due, run_due_booking, wishes_due, run_due_wish.
-- It has no table access and cannot run any wallet, booking, wish, authentication or admin function.
-- The API role loses those four functions, so the API can no longer trigger settlements by itself.
--
-- The role is created NOLOGIN, because a migration must not contain a password. Enable the login
-- with `npm run db` after putting WORKER_DATABASE_URL in .env (see backend/worker/README.md); the
-- runner sets the password from that URL. Revoking from tv_runtime only removes rights that 022
-- granted. Applied migrations are not modified.

DO $$
BEGIN
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'tv_worker') THEN
        CREATE ROLE tv_worker NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;
    END IF;
END
$$;

ALTER ROLE tv_worker SET search_path = pg_catalog, tv;

GRANT USAGE ON SCHEMA tv TO tv_worker;

REVOKE ALL ON FUNCTION tv.bookings_due(integer), tv.run_due_booking(uuid), tv.wishes_due(integer), tv.run_due_wish(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION tv.bookings_due(integer), tv.run_due_booking(uuid), tv.wishes_due(integer), tv.run_due_wish(uuid) FROM tv_runtime;
GRANT EXECUTE ON FUNCTION tv.bookings_due(integer), tv.run_due_booking(uuid), tv.wishes_due(integer), tv.run_due_wish(uuid) TO tv_worker;
