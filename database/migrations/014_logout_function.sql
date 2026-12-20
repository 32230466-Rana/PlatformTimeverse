CREATE FUNCTION tv.logout_session(h text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
DECLARE
    v_user_id uuid;
    v_session_id uuid;
BEGIN
    IF h IS NULL OR h !~ '^[0-9a-f]{64}$' THEN
        RETURN false;
    END IF;

    PERFORM tv.gate(NULL);

    SELECT rt.user_id, rt.session_id
    INTO v_user_id, v_session_id
    FROM tv.refresh_tokens AS rt
    WHERE rt.token_hash = h
      AND rt.revoked_at IS NULL
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN false;
    END IF;

    PERFORM tv.revoke_sessions(v_user_id, v_session_id);

    RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION tv.logout_session(text)
FROM PUBLIC;

GRANT EXECUTE ON FUNCTION tv.logout_session(text)
TO tv_runtime;
