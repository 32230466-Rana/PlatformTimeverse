SET search_path = tv, pg_catalog, public;

CREATE FUNCTION login_user(m text)
RETURNS TABLE (
    id uuid,
    password_hash text,
   role tv.user_role,
    is_active boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
BEGIN
    PERFORM gate(NULL);

    RETURN QUERY
    SELECT u.id, u.password_hash, u.role, u.is_active
    FROM tv.users u
    WHERE lower(btrim(u.email)) = lower(btrim(m))
    LIMIT 1;
END;
$$;

REVOKE ALL ON FUNCTION login_user(text) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION login_user(text) TO tv_runtime;