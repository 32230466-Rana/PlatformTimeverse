-- TV-26 / TV-61: penalty preview for cancelling a booking (read-only, for the API role).
--
-- PROVISIONAL NUMBER (see 017 for the agreed final order; this file goes after the TV-24
-- corrective migration). It adds ONE function, so migrate.mjs expects functions:42 locally.
--
-- act(..., 'cancel') stays the only thing that cancels and settles. This function only
-- READS and repeats the same rules, so the amount shown matches the amount charged when the
-- moment is the same:
--   * only a REQUESTED booking before its acceptance deadline, or a CONFIRMED one, before its
--     start can be cancelled (otherwise error 'cancellation', the same as act);
--   * provider cancelling                                       -> penalty 0
--   * consumer within the grace period with enough time left    -> penalty 0
--   * otherwise the tier with the largest min_hours_before that the time left satisfies,
--     taken from the policy version saved with the booking     -> provider share = floor(cost * pct / 100)
-- The remainder is refunded. The preview is not a promise: the final amount is calculated when
-- the booking is really cancelled (is_final = false). For a booking that is already CANCELLED
-- the function returns the amounts that were actually settled (is_final = true).
--
-- Only the booking's two participants can call it for that booking; a stranger gets the same
-- 'booking' error as for an unknown id. refund_to is shown to the consumer only: the provider
-- has no need to learn whether the consumer paid from a wish.

SET search_path = tv, pg_catalog, public;

CREATE FUNCTION booking_cancellation(u uuid, k uuid)
RETURNS TABLE (
    is_final boolean,
    cost bigint,
    penalty_pct integer,
    penalty bigint,
    refund bigint,
    refund_to text,
    rule text,
    hours_left numeric,
    calculated_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
DECLARE
    b bookings;
    v cancellation_policy_versions;
    r credit_reservations;
    ts timestamptz;
    by_provider boolean;
    pct integer := 0;
    why text;
    pay bigint := 0;
BEGIN
    PERFORM require(u IS NOT NULL, 'unauthorized');
    PERFORM require(EXISTS (SELECT FROM users AS usr WHERE usr.id = u AND usr.is_active), 'disabled');

    SELECT * INTO b FROM bookings AS bk WHERE bk.id = k AND (bk.consumer_id = u OR bk.provider_id = u);
    PERFORM require(FOUND, 'booking');

    IF b.status = 'CANCELLED' THEN
        ts := b.cancelled_at;
        by_provider := b.cancelled_by = b.provider_id;
    ELSE
        ts := clock_timestamp();
        by_provider := u = b.provider_id;
        PERFORM require(
            b.status IN ('REQUESTED', 'CONFIRMED') AND ts < b.start_at
            AND (b.status <> 'REQUESTED' OR ts < b.acceptance_deadline),
            'cancellation');
    END IF;

    SELECT * INTO STRICT v FROM cancellation_policy_versions AS cv WHERE cv.id = b.cancellation_policy_version_id;

    IF by_provider THEN
        why := 'PROVIDER_CANCELLED';
    ELSIF ts <= b.created_at + make_interval(mins => v.grace_period_minutes)
          AND b.start_at - ts >= make_interval(hours => v.grace_min_hours_before) THEN
        why := 'GRACE_PERIOD';
    ELSE
        why := 'TIME_LEFT_TIER';
        SELECT cp.penalty_percentage INTO STRICT pct
        FROM cancellation_policies AS cp
        WHERE cp.version_id = v.id AND make_interval(hours => cp.min_hours_before) <= b.start_at - ts
        ORDER BY cp.min_hours_before DESC
        LIMIT 1;
    END IF;
    pay := div(b.cost_minutes::numeric * pct, 100);

    IF b.status = 'CANCELLED' THEN
        SELECT * INTO r FROM credit_reservations AS cr WHERE cr.booking_id = b.id AND cr.settled_at IS NOT NULL;
        PERFORM require(FOUND, 'cancellation');
        pay := r.provider_credit_minutes;
    END IF;

    RETURN QUERY SELECT
        b.status = 'CANCELLED',
        b.cost_minutes,
        pct,
        pay,
        b.cost_minutes - pay,
        CASE WHEN b.consumer_id = u THEN (CASE WHEN b.wish_id IS NULL THEN 'WALLET' ELSE 'WISH' END) END,
        why,
        round(extract(epoch FROM (b.start_at - ts)) / 3600, 2),
        ts;
END;
$$;

REVOKE ALL ON FUNCTION booking_cancellation(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION booking_cancellation(uuid, uuid) TO tv_runtime;
