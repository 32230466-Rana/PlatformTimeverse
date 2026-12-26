-- Booking lifecycle and escrow: read-only functions for the API role (tv_runtime).
--
-- PROVISIONAL NUMBER (see 017 for the agreed order). Adds FOUR functions (local count 47 after 020).
-- Nothing here writes data. Every function is limited to the booking's two participants; a
-- stranger gets the same 'booking' error as for an unknown id.
--   booking_history     status timeline, with the cancellation reason (TV-31)
--   booking_completion  who confirmed completion / "no report", and the reporting window
--   booking_escrow      the credits held for one booking and how they were settled
--   reserved_credits    the user's own open holds in total (consumer side, wallet-funded only)
-- The database clock decides whether a window is open (clock_timestamp), never the client.

SET search_path = tv, pg_catalog, public;

CREATE FUNCTION booking_history(u uuid, k uuid)
RETURNS TABLE (
    old_status booking_status,
    new_status booking_status,
    changed_by_role text,
    reason text,
    created_at timestamptz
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
    PERFORM require(EXISTS (SELECT FROM bookings AS b WHERE b.id = k AND u IN (b.consumer_id, b.provider_id)), 'booking');
    RETURN QUERY
    SELECT h.old_status, h.new_status,
           CASE WHEN h.changed_by IS NULL THEN 'system'
                WHEN h.changed_by = b.consumer_id THEN 'consumer'
                WHEN h.changed_by = b.provider_id THEN 'provider'
                ELSE 'admin' END,
           h.reason, h.created_at
    FROM booking_status_history AS h
    JOIN bookings AS b ON b.id = h.booking_id
    WHERE h.booking_id = k
    ORDER BY h.created_at, h.id;
END;
$$;

CREATE FUNCTION booking_completion(u uuid, k uuid)
RETURNS TABLE (
    status booking_status,
    end_at timestamptz,
    report_deadline timestamptz,
    window_open boolean,
    provider_confirmed_at timestamptz,
    consumer_confirmed_at timestamptz,
    provider_no_report_at timestamptz,
    consumer_no_report_at timestamptz,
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
    SELECT b.status, b.end_at, b.report_deadline,
           b.status = 'AWAITING_COMPLETION' AND clock_timestamp() < b.report_deadline,
           b.provider_completed_at, b.consumer_completed_at,
           b.provider_no_report_at, b.consumer_no_report_at, b.completed_at,
           CASE WHEN b.consumer_id = u THEN 'consumer' ELSE 'provider' END
    FROM bookings AS b
    WHERE b.id = k AND u IN (b.consumer_id, b.provider_id);
    PERFORM require(FOUND, 'booking');
END;
$$;

CREATE FUNCTION booking_escrow(u uuid, k uuid)
RETURNS TABLE (
    amount bigint,
    status reservation_status,
    provider_credit bigint,
    refunded bigint,
    funded_by text,
    created_at timestamptz,
    settled_at timestamptz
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
    SELECT r.amount_minutes, r.status, r.provider_credit_minutes, r.refunded_minutes,
           -- Only the consumer learns whether a wish paid.
           CASE WHEN b.consumer_id <> u THEN NULL WHEN b.wish_id IS NULL THEN 'WALLET' ELSE 'WISH' END,
           r.created_at, r.settled_at
    FROM credit_reservations AS r
    JOIN bookings AS b ON b.id = r.booking_id
    WHERE b.id = k AND u IN (b.consumer_id, b.provider_id);
    PERFORM require(FOUND, 'booking');
END;
$$;

CREATE FUNCTION reserved_credits(u uuid)
RETURNS TABLE (open_holds integer, reserved_minutes bigint)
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
    SELECT count(*)::integer, coalesce(sum(r.amount_minutes), 0)::bigint
    FROM credit_reservations AS r
    JOIN bookings AS b ON b.id = r.booking_id
    WHERE b.consumer_id = u AND b.wish_id IS NULL AND r.settled_at IS NULL;
END;
$$;

REVOKE ALL ON FUNCTION booking_history(uuid, uuid), booking_completion(uuid, uuid), booking_escrow(uuid, uuid), reserved_credits(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION booking_history(uuid, uuid), booking_completion(uuid, uuid), booking_escrow(uuid, uuid), reserved_credits(uuid) TO tv_runtime;
