-- Wish Tree: API wrappers, read functions and the worker's wish sweep, for the API role (tv_runtime).
--
-- The money rules stay where they already are: wish(), donate(), sweep(), spent(), book() and settle()
-- (009) are not changed. This file only
--   * replaces the three TV-18 wrappers (same names, same signatures, same EXECUTE grants) so that
--     every business failure is a short, mappable message and a resent request is safe;
--   * adds read-only functions (+2) and the two worker functions (+2). Function count: +4.
-- CREATE OR REPLACE is used instead of editing the TV-18 wrapper migration, so a database that already applied that migration keeps a
-- valid migration hash. SECURITY DEFINER and the pinned search_path/timezone are restated because
-- CREATE OR REPLACE resets them.
--
-- Rules that already exist in the database and are only surfaced here:
--   * one active wish per user (unique index active_wish) and a cooldown after a wish closes;
--   * the fundraising deadline is set by the server (30 days); it is extended once, by 30 days, by the
--     sweep when at least half of the target was raised. There is no user-chosen deadline and no
--     manual extension;
--   * a contribution may not push the total above the target (error 'overfund');
--   * when the target is reached the wish is FUNDED and has 7 days to be spent on bookings;
--   * when a wish closes, unspent minutes go back to the donors pro rata (DONATION_REFUND).

SET search_path = tv, pg_catalog, public;

-- Create a wish. gate(u) runs first: it takes the global advisory lock, so two simultaneous
-- creations by one user are decided one after the other and the second sees the first.
CREATE OR REPLACE FUNCTION create_wish(u uuid, c uuid, t text, d text, n bigint)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
BEGIN
    PERFORM require(u IS NOT NULL, 'unauthorized');
    PERFORM gate(u);
    PERFORM require(t IS NOT NULL AND btrim(t) <> '' AND char_length(btrim(t)) <= 150, 'title');
    PERFORM require(d IS NOT NULL AND btrim(d) <> '', 'description');
    PERFORM require(n IS NOT NULL AND n > 0, 'target');
    PERFORM require(EXISTS (SELECT FROM categories AS cat WHERE cat.id = c), 'category');
    PERFORM require(NOT EXISTS (
        SELECT FROM wish_requests AS wr
        WHERE wr.user_id = u AND wr.status IN ('FUNDRAISING', 'FUNDED', 'IN_USE')), 'active wish');
    RETURN wish(u, c, btrim(t), btrim(d), n);
END;
$$;

-- Contribute time credit from the caller's wallet. op (the Idempotency-Key) becomes the
-- contribution id, so a resent request returns without charging again.
--   * same donor, same wish, same amount  -> nothing happens (the first request already did it);
--   * the key used for anything else      -> error 'request id' (the other record is never revealed).
-- Ordering matters as in request_booking: gate() first, then the lookup.
CREATE OR REPLACE FUNCTION donate_to_wish(u uuid, k uuid, n bigint, op uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
DECLARE
    earlier wish_contributions;
BEGIN
    PERFORM require(u IS NOT NULL, 'unauthorized');
    PERFORM gate(u);

    SELECT * INTO earlier FROM wish_contributions WHERE id = op;
    IF FOUND THEN
        PERFORM require(earlier.donor_id = u AND earlier.wish_id = k AND earlier.amount_minutes = n, 'request id');
        RETURN;
    END IF;

    PERFORM require(n IS NOT NULL AND n > 0 AND op IS NOT NULL, 'amount');
    PERFORM donate(u, k, n, op);
END;
$$;

-- Owner cancellation. Only the owner may cancel, only while nothing has been spent, and never while a
-- booking paid by the wish still holds credit. A stranger and an unknown id get the same 'wish' error.
-- Cancelling a wish that is already closed does nothing, so a resent request is safe.
CREATE OR REPLACE FUNCTION cancel_wish(u uuid, k uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
BEGIN
    PERFORM require(u IS NOT NULL, 'unauthorized');
    PERFORM gate(u);
    PERFORM require(EXISTS (SELECT FROM wish_requests AS wr WHERE wr.id = k AND wr.user_id = u), 'wish');
    PERFORM sweep(k, u);
END;
$$;

-- One page of wishes, newest first. k: one wish (then a missing wish raises 'wish'). who: NULL = everyone's, 'mine'.
-- Any active user may see any wish (that is what a wish tree is for). Spent, consumed and refunded
-- minutes are shown to the owner only. Donors are never listed, only counted.
--   contributed = everything given; spent = held or used by the wish's bookings right now;
--   consumed / refunded = how the contributions were settled when the wish closed (0 until then).
CREATE FUNCTION wish_list(u uuid, k uuid, who text, st wish_status, cat uuid, lim integer, skip integer)
RETURNS TABLE (
    id uuid,
    category_id uuid,
    title varchar,
    description text,
    target_minutes bigint,
    status wish_status,
    fundraising_deadline timestamptz,
    extension_count smallint,
    funded_at timestamptz,
    booking_deadline timestamptz,
    completed_at timestamptz,
    closed_at timestamptz,
    created_at timestamptz,
    contributed_minutes bigint,
    contributor_count integer,
    spent_minutes bigint,
    consumed_minutes bigint,
    refunded_minutes bigint,
    is_mine boolean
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
    PERFORM require(who IS NULL OR who = 'mine', 'filter');
    PERFORM require(lim BETWEEN 1 AND 101 AND skip >= 0, 'page');

    RETURN QUERY
    SELECT w.id, w.category_id, w.title, w.description, w.target_minutes, w.status,
           w.fundraising_deadline, w.extension_count, w.funded_at, w.booking_deadline,
           w.completed_at, w.closed_at, w.created_at,
           c.total::bigint, c.donors::integer,
           CASE WHEN w.user_id = u THEN spent(w.id)::bigint END,
           CASE WHEN w.user_id = u THEN c.consumed::bigint END,
           CASE WHEN w.user_id = u THEN c.refunded::bigint END,
           w.user_id = u
    FROM wish_requests AS w
    CROSS JOIN LATERAL (
        SELECT coalesce(sum(wc.amount_minutes), 0) AS total,
               count(DISTINCT wc.donor_id) AS donors,
               coalesce(sum(wc.consumed_minutes), 0) AS consumed,
               coalesce(sum(wc.refunded_minutes), 0) AS refunded
        FROM wish_contributions AS wc WHERE wc.wish_id = w.id
    ) AS c
    WHERE (k IS NULL OR w.id = k)
      AND (who IS NULL OR w.user_id = u)
      AND (st IS NULL OR w.status = st)
      AND (cat IS NULL OR w.category_id = cat)
    ORDER BY w.created_at DESC, w.id
    LIMIT lim OFFSET skip;

    -- RETURN QUERY sets FOUND, so asking for one wish that does not exist is an error.
    PERFORM require(k IS NULL OR FOUND, 'wish');
END;
$$;

-- The caller's own contributions, newest first: all of them, those to one wish (k) or one contribution (c).
-- consumed + refunded <= amount; the rest of a contribution is still in the wish.
CREATE FUNCTION wish_my_contributions(u uuid, k uuid, c uuid, lim integer, skip integer)
RETURNS TABLE (
    id uuid,
    wish_id uuid,
    wish_title varchar,
    wish_status wish_status,
    amount_minutes bigint,
    consumed_minutes bigint,
    refunded_minutes bigint,
    created_at timestamptz,
    refunded_at timestamptz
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
    PERFORM require(lim BETWEEN 1 AND 101 AND skip >= 0, 'page');

    RETURN QUERY
    SELECT wc.id, wc.wish_id, w.title, w.status, wc.amount_minutes, wc.consumed_minutes,
           wc.refunded_minutes, wc.created_at, wc.refunded_at
    FROM wish_contributions AS wc
    JOIN wish_requests AS w ON w.id = wc.wish_id
    WHERE wc.donor_id = u AND (k IS NULL OR wc.wish_id = k) AND (c IS NULL OR wc.id = c)
    ORDER BY wc.created_at DESC, wc.id
    LIMIT lim OFFSET skip;
END;
$$;

-- Worker: wishes whose time has come (the same conditions as worker.sql), oldest first.
-- A wish with a booking that still holds credit is left out: sweep() would only return, and the
-- wish becomes due again as soon as that booking is settled.
CREATE FUNCTION wishes_due(lim integer)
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
    ORDER BY w.created_at, w.id
    LIMIT lim;
END;
$$;

-- Worker: extend, close or refund one wish. sweep(k, NULL) is the system path; it locks the wish,
-- does nothing when it is not yet due, and returns silently when the wish is already closed, so
-- running it twice changes nothing the second time.
CREATE FUNCTION run_due_wish(k uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
BEGIN
    PERFORM require(k IS NOT NULL, 'wish');
    PERFORM sweep(k, NULL);
END;
$$;

REVOKE ALL ON FUNCTION create_wish(uuid, uuid, text, text, bigint) FROM PUBLIC;
REVOKE ALL ON FUNCTION donate_to_wish(uuid, uuid, bigint, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION cancel_wish(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION wish_list(uuid, uuid, text, wish_status, uuid, integer, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION wish_my_contributions(uuid, uuid, uuid, integer, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION wishes_due(integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION run_due_wish(uuid) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION create_wish(uuid, uuid, text, text, bigint) TO tv_runtime;
GRANT EXECUTE ON FUNCTION donate_to_wish(uuid, uuid, bigint, uuid) TO tv_runtime;
GRANT EXECUTE ON FUNCTION cancel_wish(uuid, uuid) TO tv_runtime;
GRANT EXECUTE ON FUNCTION wish_list(uuid, uuid, text, wish_status, uuid, integer, integer) TO tv_runtime;
GRANT EXECUTE ON FUNCTION wish_my_contributions(uuid, uuid, uuid, integer, integer) TO tv_runtime;
GRANT EXECUTE ON FUNCTION wishes_due(integer) TO tv_runtime;
GRANT EXECUTE ON FUNCTION run_due_wish(uuid) TO tv_runtime;
