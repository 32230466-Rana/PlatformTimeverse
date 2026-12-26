-- Durable retry state for the background worker (TV-28, TV-67).
--
-- Problem: the worker kept "which items failed, how often, and when to retry" in its own memory.
-- That was lost on restart (and for items it did not reach in a pass), and the only way to keep a
-- failing item out of the due list was to send a growing list of ids from the worker (the due_lists_skipping migration).
--
-- Now the database owns that state. A failed settlement is recorded here with an exponential
-- delay: 1, 2, 4, 8, 16 minutes, then every 30 minutes. bookings_due and wishes_due leave out items
-- whose retry time has not come, so:
--   * failing items never fill the list and healthy items are always returned,
--   * a restarted or second worker sees the same schedule,
--   * nothing is ever given up: when the time comes the item is returned again, for as long as it is due.
-- The record only holds the item id, the failure count, the SQLSTATE code and the schedule. It does
-- not change any money rule. Only tv_worker can use these functions.

SET search_path = tv, pg_catalog, public;

CREATE TABLE settlement_retries (
    kind            text        NOT NULL CHECK (kind IN ('booking', 'wish')),
    item_id         uuid        NOT NULL,
    failures        integer     NOT NULL CHECK (failures > 0),
    last_error      text        NOT NULL CHECK (char_length(last_error) BETWEEN 1 AND 16),
    first_failed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    retry_at        timestamptz NOT NULL,
    PRIMARY KEY (kind, item_id)
);

-- The skip-list functions of the due_lists_skipping migration are replaced by the retry schedule.
DROP FUNCTION bookings_due_skipping(integer, uuid[]);
DROP FUNCTION wishes_due_skipping(integer, uuid[]);

-- Same signature, same rules as before, minus items that are waiting for their retry.
CREATE OR REPLACE FUNCTION bookings_due(lim integer)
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
    WHERE ((b.status = 'REQUESTED' AND clock_timestamp() >= b.acceptance_deadline)
        OR (b.status = 'CONFIRMED' AND clock_timestamp() >= b.end_at)
        OR (b.status = 'AWAITING_COMPLETION' AND clock_timestamp() >= b.report_deadline))
      AND NOT EXISTS (
          SELECT FROM settlement_retries AS r
          WHERE r.kind = 'booking' AND r.item_id = b.id AND r.retry_at > clock_timestamp())
    ORDER BY CASE b.status WHEN 'REQUESTED' THEN b.acceptance_deadline
                           WHEN 'CONFIRMED' THEN b.end_at
                           ELSE b.report_deadline END, b.id
    LIMIT lim;
END;
$$;

CREATE OR REPLACE FUNCTION wishes_due(lim integer)
RETURNS TABLE (id uuid)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
BEGIN
    PERFORM require(lim BETWEEN 1 AND 200, 'page');
    RETURN QUERY
    SELECT w.id
    FROM wish_requests AS w
    WHERE ((w.status = 'FUNDRAISING' AND w.fundraising_deadline <= clock_timestamp())
        OR (w.status IN ('FUNDED', 'IN_USE') AND (w.booking_deadline <= clock_timestamp() OR spent(w.id) >= w.target_minutes)))
      AND NOT EXISTS (
          SELECT FROM bookings AS b JOIN credit_reservations AS r ON r.booking_id = b.id
          WHERE b.wish_id = w.id AND r.settled_at IS NULL)
      AND NOT EXISTS (
          SELECT FROM settlement_retries AS r
          WHERE r.kind = 'wish' AND r.item_id = w.id AND r.retry_at > clock_timestamp())
    ORDER BY w.created_at, w.id
    LIMIT lim;
END;
$$;

-- Records one failed attempt and returns the new count and when the item will be tried again.
CREATE FUNCTION record_settlement_failure(k text, item uuid, code text)
RETURNS TABLE (failures integer, retry_at timestamptz)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
BEGIN
    PERFORM require(k IN ('booking', 'wish'), 'kind');
    PERFORM require(code IS NOT NULL AND char_length(code) BETWEEN 1 AND 16, 'code');
    RETURN QUERY
    INSERT INTO settlement_retries AS s (kind, item_id, failures, last_error, retry_at)
    VALUES (k, item, 1, code, clock_timestamp() + interval '1 minute')
    ON CONFLICT (kind, item_id) DO UPDATE
        SET failures   = s.failures + 1,
            last_error = EXCLUDED.last_error,
            -- 1, 2, 4, 8, 16 minutes, then every 30 minutes
            retry_at   = clock_timestamp() + least(interval '30 minutes',
                                                   interval '1 minute' * (1 << least(s.failures, 10)))
    RETURNING s.failures, s.retry_at;
END;
$$;

CREATE FUNCTION clear_settlement_failure(k text, item uuid)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
    DELETE FROM settlement_retries WHERE kind = k AND item_id = item;
$$;

-- Drops records of items that are no longer waiting for the worker (settled or closed some other way,
-- for example a provider confirming or a donor funding the wish while it was backing off).
CREATE FUNCTION forget_settled_retries()
RETURNS integer
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
    WITH gone AS (
        DELETE FROM settlement_retries AS r
        WHERE (r.kind = 'booking' AND NOT EXISTS (
                  SELECT FROM bookings AS b
                  WHERE b.id = r.item_id AND b.status IN ('REQUESTED', 'CONFIRMED', 'AWAITING_COMPLETION')))
           OR (r.kind = 'wish' AND NOT EXISTS (
                  SELECT FROM wish_requests AS w
                  WHERE w.id = r.item_id AND w.status IN ('FUNDRAISING', 'FUNDED', 'IN_USE')))
        RETURNING 1)
    SELECT count(*)::integer FROM gone;
$$;

-- waiting: items backing off now. stuck: items that have failed 5 times or more in a row.
CREATE FUNCTION settlement_backlog()
RETURNS TABLE (waiting integer, stuck integer)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
    SELECT (count(*) FILTER (WHERE retry_at > clock_timestamp()))::integer,
           (count(*) FILTER (WHERE failures >= 5))::integer
    FROM settlement_retries;
$$;

REVOKE ALL ON FUNCTION record_settlement_failure(text, uuid, text), clear_settlement_failure(text, uuid),
                       forget_settled_retries(), settlement_backlog() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION record_settlement_failure(text, uuid, text), clear_settlement_failure(text, uuid),
                          forget_settled_retries(), settlement_backlog() TO tv_worker;
