SET search_path = tv, pg_catalog, public;

-- TV-24: a resent booking request (same Idempotency-Key) returns the original booking.
--
-- Corrective migration for the TV-18 wrapper request_booking (015). It is a separate file,
-- not an edit of 015, so a database that already applied 015 keeps a valid migration hash.
-- CREATE OR REPLACE keeps the function's owner and EXECUTE grants; no function is added and no
-- signature changes. book() (009) is not touched.
--
-- Problem: book() runs its overlap check before it notices that the booking already exists,
-- so an identical resend failed with "overlap". Nothing was created or charged twice, but the
-- answer was wrong, and the same key with other details failed with a raw primary-key error.
--
-- Behaviour now:
--   * gate(u) runs FIRST. It takes the global advisory lock, so identical requests arriving
--     together wait for each other and the later ones see the first one's committed booking.
--     Do not move the lookup above gate(): that would bring the race back.
--   * Booking exists, same consumer and same details  -> return it (nothing created or charged).
--   * Booking exists, anything else (other user, other details) -> error 'request id'; the
--     existing booking is never revealed.
--   * No such booking -> book() runs exactly as before.

CREATE OR REPLACE FUNCTION request_booking(
    u uuid,
    sid uuid,
    p uuid,
    starts timestamptz,
    k uuid,
    wid uuid DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
DECLARE
    earlier bookings;
BEGIN
    PERFORM require(u IS NOT NULL, 'unauthorized');
    PERFORM gate(u);

    SELECT * INTO earlier FROM bookings WHERE id = k;
    IF FOUND THEN
        PERFORM require(
            earlier.consumer_id = u AND earlier.service_id = sid AND earlier.provider_id = p
            AND earlier.start_at = starts AND earlier.wish_id IS NOT DISTINCT FROM wid,
            'request id');
        RETURN k;
    END IF;

    RETURN book(u, sid, p, starts, k, wid);
END;
$$;

-- Same privileges as in 015 (restated so this file is self-contained; no change).
REVOKE ALL ON FUNCTION request_booking(uuid, uuid, uuid, timestamptz, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION request_booking(uuid, uuid, uuid, timestamptz, uuid, uuid) TO tv_runtime;
