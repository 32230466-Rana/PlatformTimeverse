-- Safe retries for creating a wish.
--
-- Problem: a client that resends POST /api/wishes (timeout, double click) got 409 "active wish" for
-- its own wish. Nothing was duplicated (the unique index active_wish prevents that), but the client
-- could not tell "my first request worked" from "someone else's wish exists".
--
-- Now: an optional request key. With a key, a resend returns the wish the key already created. Without
-- one, nothing changes: create_wish (025/016) and its rules stay exactly as they were, and old
-- clients keep working.
--   * the key is stored on the wish (request_key) and is unique per user, so one user's key can never
--     reveal or collide with another user's wish;
--   * same key with different details -> error 'request id';
--   * gate(u) runs first (global lock), so two simultaneous requests with one key cannot both create.
--
-- Cost: one nullable column and one partial unique index on wish_requests; one new function.
-- No existing function, grant or trigger is changed.

SET search_path = tv, pg_catalog, public;

ALTER TABLE wish_requests ADD COLUMN request_key uuid;
CREATE UNIQUE INDEX wish_request_key ON wish_requests (user_id, request_key) WHERE request_key IS NOT NULL;

CREATE FUNCTION create_wish_once(u uuid, c uuid, t text, d text, n bigint, k uuid)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
DECLARE
    earlier wish_requests;
    made uuid;
BEGIN
    PERFORM require(u IS NOT NULL, 'unauthorized');
    PERFORM gate(u);

    IF k IS NOT NULL THEN
        SELECT * INTO earlier FROM wish_requests AS wr WHERE wr.user_id = u AND wr.request_key = k;
        IF FOUND THEN
            PERFORM require(
                coalesce(earlier.category_id = c AND earlier.title = btrim(t)
                         AND earlier.description = btrim(d) AND earlier.target_minutes = n, false),
                'request id');
            RETURN earlier.id;
        END IF;
    END IF;

    made := create_wish(u, c, t, d, n);
    IF k IS NOT NULL THEN
        UPDATE wish_requests SET request_key = k WHERE id = made;
    END IF;
    RETURN made;
END;
$$;

REVOKE ALL ON FUNCTION create_wish_once(uuid, uuid, text, text, bigint, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION create_wish_once(uuid, uuid, text, text, bigint, uuid) TO tv_runtime;
