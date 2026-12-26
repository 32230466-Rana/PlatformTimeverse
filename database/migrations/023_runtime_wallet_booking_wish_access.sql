SET search_path = tv, pg_catalog, public;

-- TV-18: API entry points for the Wallet, Booking and Wish Tree modules.
--
-- tv_runtime has no table access and no EXECUTE on the core functions (book, act,
-- wish, donate, sweep, post, settle, gate, audit ...). It only receives the five
-- wrappers below. Each wrapper calls the existing function, so every business rule,
-- lock and ledger entry stays in PostgreSQL, and each one closes a path the core
-- function leaves open:
--   * a NULL actor selects the system path in act and sweep (and bypasses the
--     "disabled user" check in gate), so a wrapper never accepts it;
--   * act also runs 'tick' (worker), 'resolve' (administrators) and 'report'
--     (Tarek's dispute wrapper), so act_on_booking accepts only the user commands.
--
-- The database cannot tie the actor UUID to the connection: the backend must pass
-- the user id from the verified access token, never from the request body.
-- Ticks, automatic wish sweeps and settlement stay with the worker (tv_owner).

CREATE FUNCTION request_booking(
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
BEGIN
    PERFORM require(u IS NOT NULL, 'unauthorized');
    RETURN book(u, sid, p, starts, k, wid);
END;
$$;

CREATE FUNCTION act_on_booking(u uuid, k uuid, action text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
BEGIN
    PERFORM require(u IS NOT NULL, 'unauthorized');
    -- act() checks who may run each command; this list only decides which
    -- commands are reachable from the API.
    PERFORM require(action IS NOT NULL AND action IN ('accept', 'reject', 'cancel', 'confirm', 'no_report'), 'command');
    PERFORM act(u, k, action);
END;
$$;

CREATE FUNCTION create_wish(u uuid, c uuid, t text, d text, n bigint)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
BEGIN
    PERFORM require(u IS NOT NULL, 'unauthorized');
    RETURN wish(u, c, t, d, n);
END;
$$;

CREATE FUNCTION donate_to_wish(u uuid, k uuid, n bigint, op uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
BEGIN
    PERFORM require(u IS NOT NULL, 'unauthorized');
    PERFORM donate(u, k, n, op);
END;
$$;

-- Owner cancellation only. sweep(k, NULL) is the system expiry path.
CREATE FUNCTION cancel_wish(u uuid, k uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
BEGIN
    PERFORM require(u IS NOT NULL, 'unauthorized');
    PERFORM sweep(k, u);
END;
$$;

REVOKE ALL ON FUNCTION request_booking(uuid, uuid, uuid, timestamptz, uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION act_on_booking(uuid, uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION create_wish(uuid, uuid, text, text, bigint) FROM PUBLIC;
REVOKE ALL ON FUNCTION donate_to_wish(uuid, uuid, bigint, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION cancel_wish(uuid, uuid) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION request_booking(uuid, uuid, uuid, timestamptz, uuid, uuid) TO tv_runtime;
GRANT EXECUTE ON FUNCTION act_on_booking(uuid, uuid, text) TO tv_runtime;
GRANT EXECUTE ON FUNCTION create_wish(uuid, uuid, text, text, bigint) TO tv_runtime;
GRANT EXECUTE ON FUNCTION donate_to_wish(uuid, uuid, bigint, uuid) TO tv_runtime;
GRANT EXECUTE ON FUNCTION cancel_wish(uuid, uuid) TO tv_runtime;
