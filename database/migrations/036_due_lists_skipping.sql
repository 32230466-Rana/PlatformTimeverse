-- Worker starvation fix: due lists that can leave out items the worker already knows about.
--
-- Problem: bookings_due / wishes_due return the oldest due items first. An item that fails every time
-- stays due and stays at the front, so enough of them (about 150, with the 200-row limit) could fill the
-- whole list and keep healthy items behind them from ever being returned.
--
-- Now: the worker passes the ids it is waiting to retry (and those already handled in this pass), and the
-- list skips them. Healthy items are therefore always reachable, however many items are failing. Failed
-- items are still retried (their own backoff decides when) and are never dropped from the database's view.
--
-- bookings_due(integer) and wishes_due(integer) keep their exact signature and behavior. These are new
-- functions with the same rules plus `skip`. Same role rules as 026: only tv_worker can run them.

SET search_path = tv, pg_catalog, public;

CREATE FUNCTION bookings_due_skipping(lim integer, skip uuid[])
RETURNS TABLE (id uuid)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
BEGIN
    PERFORM require(lim BETWEEN 1 AND 200, 'paging');
    PERFORM require(coalesce(cardinality(skip), 0) <= 100000, 'skip');
    RETURN QUERY
    SELECT b.id
    FROM bookings AS b
    WHERE ((b.status = 'REQUESTED' AND clock_timestamp() >= b.acceptance_deadline)
        OR (b.status = 'CONFIRMED' AND clock_timestamp() >= b.end_at)
        OR (b.status = 'AWAITING_COMPLETION' AND clock_timestamp() >= b.report_deadline))
      AND b.id <> ALL (coalesce(skip, ARRAY[]::uuid[]))
    ORDER BY CASE b.status WHEN 'REQUESTED' THEN b.acceptance_deadline
                           WHEN 'CONFIRMED' THEN b.end_at
                           ELSE b.report_deadline END, b.id
    LIMIT lim;
END;
$$;

CREATE FUNCTION wishes_due_skipping(lim integer, skip uuid[])
RETURNS TABLE (id uuid)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
BEGIN
    PERFORM require(lim BETWEEN 1 AND 200, 'page');
    PERFORM require(coalesce(cardinality(skip), 0) <= 100000, 'skip');
    RETURN QUERY
    SELECT w.id
    FROM wish_requests AS w
    WHERE ((w.status = 'FUNDRAISING' AND w.fundraising_deadline <= clock_timestamp())
        OR (w.status IN ('FUNDED', 'IN_USE') AND (w.booking_deadline <= clock_timestamp() OR spent(w.id) >= w.target_minutes)))
      AND w.id <> ALL (coalesce(skip, ARRAY[]::uuid[]))
      AND NOT EXISTS (
          SELECT FROM bookings AS b JOIN credit_reservations AS r ON r.booking_id = b.id
          WHERE b.wish_id = w.id AND r.settled_at IS NULL)
    ORDER BY w.created_at, w.id
    LIMIT lim;
END;
$$;

REVOKE ALL ON FUNCTION bookings_due_skipping(integer, uuid[]), wishes_due_skipping(integer, uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bookings_due_skipping(integer, uuid[]), wishes_due_skipping(integer, uuid[]) TO tv_worker;
