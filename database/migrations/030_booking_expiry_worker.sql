-- Automatic expiry and settlement of bookings (the worker's database side).
--
-- PROVISIONAL NUMBER (see 017). Adds TWO functions (local count 49 after 021).
--
-- act(NULL, k, 'tick') already does the time-driven work, all in one transaction with the
-- escrow settlement:
--   REQUESTED past its acceptance deadline        -> EXPIRED, full refund
--   CONFIRMED past its end                        -> AWAITING_COMPLETION (report window opens)
--   AWAITING_COMPLETION past its report deadline  -> COMPLETED + provider is paid, if either side
--                                                    confirmed; otherwise UNDER_REVIEW + credits frozen
-- tv_runtime may not call act, so these two wrappers expose ONLY that. They take no user id,
-- and a booking that is not due is left untouched, so calling them early or twice changes
-- nothing. The backend worker runs one booking per call (one transaction each), so the global
-- advisory lock taken by gate() is held only briefly and one bad booking cannot block the rest.

SET search_path = tv, pg_catalog, public;

CREATE FUNCTION bookings_due(lim integer)
RETURNS TABLE (id uuid)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
BEGIN
    PERFORM require(lim BETWEEN 1 AND 200, 'paging');
    RETURN QUERY
    SELECT b.id
    FROM bookings AS b
    WHERE (b.status = 'REQUESTED' AND clock_timestamp() >= b.acceptance_deadline)
       OR (b.status = 'CONFIRMED' AND clock_timestamp() >= b.end_at)
       OR (b.status = 'AWAITING_COMPLETION' AND clock_timestamp() >= b.report_deadline)
    ORDER BY CASE b.status WHEN 'REQUESTED' THEN b.acceptance_deadline
                           WHEN 'CONFIRMED' THEN b.end_at
                           ELSE b.report_deadline END, b.id
    LIMIT lim;
END;
$$;

CREATE FUNCTION run_due_booking(k uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
BEGIN
    PERFORM act(NULL, k, 'tick');
END;
$$;

REVOKE ALL ON FUNCTION bookings_due(integer), run_due_booking(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bookings_due(integer), run_due_booking(uuid) TO tv_runtime;
