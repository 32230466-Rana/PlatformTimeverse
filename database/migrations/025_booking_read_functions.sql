-- Booking module: read-only functions for the API role (tv_runtime).
--
-- PROVISIONAL NUMBER. This file is 017 only so the migration runner (which needs
-- contiguous numbers) accepts it next to the unmerged TV-18 and TV-22 files.
-- Before merge, once the team agrees the order:
--   015  Jineen's 015_auth_completion.sql (+8 functions)
--   016  TV-18 runtime wrappers (+5)
--   017  TV-22 wallet_read_functions (+2)
--   018  this file, renamed 018_booking_read_functions.sql (+2)
--   backend/migrate.mjs then expects functions:49 (32 + 8 + 5 + 2 + 2).
-- Renaming is safe only while none of these files has been applied to a shared
-- database, because the runner stores a hash per file name.
--
-- Booking changes go through the TV-18 wrappers request_booking and act_on_booking.
-- Nothing here writes data. A person sees a booking only as its consumer or provider;
-- a stranger gets the same "booking" error as for a booking that does not exist.

SET search_path = tv, pg_catalog, public;

-- One page of the user's bookings, newest first. who: NULL = both roles, 'consumer', 'provider'.
-- Columns are qualified with aliases because RETURNS TABLE names act as variables here.
-- lim is capped at 101 so the API can ask for one extra row to learn whether another page exists.
-- wish_id is shown to the consumer only: the provider has no need to see the consumer's wish.
CREATE FUNCTION booking_list(u uuid, who text, st booking_status, lim integer, skip integer)
RETURNS TABLE (
    id uuid,
    service_id uuid,
    provider_id uuid,
    consumer_id uuid,
    wish_id uuid,
    start_at timestamptz,
    end_at timestamptz,
    cost_minutes bigint,
    status booking_status,
    acceptance_deadline timestamptz,
    created_at timestamptz,
    cancelled_by uuid,
    cancelled_at timestamptz,
    completed_at timestamptz,
    my_role text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
BEGIN
    PERFORM require(u IS NOT NULL, 'unauthorized');
    PERFORM require(EXISTS (SELECT FROM users AS usr WHERE usr.id = u AND usr.is_active), 'disabled');
    PERFORM require(who IS NULL OR who IN ('consumer', 'provider'), 'filter');
    PERFORM require(lim BETWEEN 1 AND 101 AND skip BETWEEN 0 AND 100000, 'paging');

    RETURN QUERY
    SELECT b.id, b.service_id, b.provider_id, b.consumer_id,
           CASE WHEN b.consumer_id = u THEN b.wish_id END,
           b.start_at, b.end_at, b.cost_minutes, b.status, b.acceptance_deadline, b.created_at,
           b.cancelled_by, b.cancelled_at, b.completed_at,
           CASE WHEN b.consumer_id = u THEN 'consumer' ELSE 'provider' END
    FROM bookings AS b
    WHERE (CASE who WHEN 'consumer' THEN b.consumer_id = u
                    WHEN 'provider' THEN b.provider_id = u
                    ELSE b.consumer_id = u OR b.provider_id = u END)
      AND (st IS NULL OR b.status = st)
    ORDER BY b.created_at DESC, b.id DESC
    LIMIT lim OFFSET skip;
END;
$$;

-- One booking, only for its consumer or provider.
CREATE FUNCTION booking_details(u uuid, k uuid)
RETURNS TABLE (
    id uuid,
    service_id uuid,
    provider_id uuid,
    consumer_id uuid,
    wish_id uuid,
    start_at timestamptz,
    end_at timestamptz,
    cost_minutes bigint,
    status booking_status,
    acceptance_deadline timestamptz,
    created_at timestamptz,
    cancelled_by uuid,
    cancelled_at timestamptz,
    completed_at timestamptz,
    my_role text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
BEGIN
    PERFORM require(u IS NOT NULL, 'unauthorized');
    PERFORM require(EXISTS (SELECT FROM users AS usr WHERE usr.id = u AND usr.is_active), 'disabled');

    RETURN QUERY
    SELECT b.id, b.service_id, b.provider_id, b.consumer_id,
           CASE WHEN b.consumer_id = u THEN b.wish_id END,
           b.start_at, b.end_at, b.cost_minutes, b.status, b.acceptance_deadline, b.created_at,
           b.cancelled_by, b.cancelled_at, b.completed_at,
           CASE WHEN b.consumer_id = u THEN 'consumer' ELSE 'provider' END
    FROM bookings AS b
    WHERE b.id = k AND (b.consumer_id = u OR b.provider_id = u);

    PERFORM require(FOUND, 'booking');
END;
$$;

REVOKE ALL ON FUNCTION booking_list(uuid, text, booking_status, integer, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION booking_details(uuid, uuid) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION booking_list(uuid, text, booking_status, integer, integer) TO tv_runtime;
GRANT EXECUTE ON FUNCTION booking_details(uuid, uuid) TO tv_runtime;
