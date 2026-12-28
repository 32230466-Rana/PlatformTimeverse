
CREATE FUNCTION tv.create_session(
    u uuid,
    s uuid,
    h text,
    e timestamptz
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
BEGIN
    IF u IS NULL
       OR s IS NULL
       OR h IS NULL
       OR h !~ '^[0-9a-f]{64}$'
       OR e IS NULL
       OR e <= clock_timestamp()
    THEN
        RAISE EXCEPTION 'Invalid session data'
            USING ERRCODE = '22023';
    END IF;

    -- Make sure the account exists and is active.
    PERFORM gate(u);

    -- Save the refresh token hash.
    INSERT INTO tv.refresh_tokens (
        user_id,
        session_id,
        token_hash,
        expires_at
    )
    VALUES (u, s, h, e);

    -- Record the successful login.
    PERFORM tv.audit(u, 'LOGIN', 'users', u);
END;
$$;

REVOKE ALL ON FUNCTION tv.create_session(uuid, uuid, text, timestamptz)
FROM PUBLIC;

GRANT EXECUTE ON FUNCTION tv.create_session(uuid, uuid, text, timestamptz)
TO tv_runtime;
