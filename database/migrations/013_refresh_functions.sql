CREATE OR REPLACE FUNCTION tv.refresh_session(
  h text,
  new_hash text,
  e timestamptz
)
RETURNS TABLE (
  user_id uuid,
  role tv.user_role
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
DECLARE
  v_user_id uuid;
  v_role tv.user_role;
  v_rotated boolean;
BEGIN
  IF h !~ '^[0-9a-f]{64}$'
     OR new_hash !~ '^[0-9a-f]{64}$'
     OR e <= clock_timestamp() THEN
    RETURN;
  END IF;

  PERFORM tv.gate(NULL);

  SELECT rt.user_id
  INTO v_user_id
  FROM tv.refresh_tokens AS rt
  WHERE rt.token_hash = h
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  v_rotated := tv.rotate(h, new_hash, e);

  IF NOT v_rotated THEN
    RETURN;
  END IF;

  SELECT u.role
  INTO v_role
  FROM tv.users AS u
  WHERE u.id = v_user_id
    AND u.is_active;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  RETURN QUERY SELECT v_user_id, v_role;
END;
$$;

REVOKE ALL ON FUNCTION tv.refresh_session(text, text, timestamptz)
FROM PUBLIC;

GRANT EXECUTE ON FUNCTION tv.refresh_session(text, text, timestamptz)
TO tv_runtime;