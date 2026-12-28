
-- 015_auth_completion.sql
-- Minimal authentication completion functions.

-- 1. Login details, including email verification status.
CREATE FUNCTION tv.login_user_details(m text)
RETURNS TABLE (
    id uuid,
    password_hash text,
    role tv.user_role,
    is_active boolean,
    email_verified_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
    SELECT u.id, u.password_hash, u.role, u.is_active,
           u.email_verified_at
    FROM tv.users AS u
    WHERE lower(btrim(u.email)) = lower(btrim(m))
    LIMIT 1;
$$;


-- 2. Issue an email-verification token.
-- Lock only the target user row, not the whole database.
CREATE FUNCTION tv.issue_verification_token(
    m text,
    h text,
    e timestamptz
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
DECLARE
    v_user_id uuid;
    v_email varchar(255);
BEGIN
    IF m IS NULL OR btrim(m) = ''
       OR h IS NULL OR h !~ '^[0-9a-f]{64}$'
       OR e IS NULL
       OR e <= clock_timestamp()
       OR e > clock_timestamp() + interval '15 minutes'
    THEN
        RETURN false;
    END IF;

    SELECT id, email
    INTO v_user_id, v_email
    FROM tv.users
    WHERE lower(btrim(email)) = lower(btrim(m))
      AND is_active = true
      AND email_verified_at IS NULL
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN false;
    END IF;

    UPDATE tv.account_tokens
    SET revoked_at = clock_timestamp()
    WHERE user_id = v_user_id
      AND purpose = 'VERIFY_EMAIL'
      AND used_at IS NULL
      AND revoked_at IS NULL;

    INSERT INTO tv.account_tokens (
        user_id, token_hash, purpose, target_email, expires_at
    )
    VALUES (
        v_user_id, h, 'VERIFY_EMAIL', v_email, e
    );

    RETURN true;
END;
$$;


-- 3. Issue a password-reset token.
CREATE FUNCTION tv.issue_password_reset(
    m text,
    h text,
    e timestamptz
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
DECLARE
    v_user_id uuid;
BEGIN
    IF m IS NULL OR btrim(m) = ''
       OR h IS NULL OR h !~ '^[0-9a-f]{64}$'
       OR e IS NULL
       OR e <= clock_timestamp()
       OR e > clock_timestamp() + interval '15 minutes'
    THEN
        RETURN false;
    END IF;

    SELECT id
    INTO v_user_id
    FROM tv.users
    WHERE lower(btrim(email)) = lower(btrim(m))
      AND is_active = true
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN false;
    END IF;

    UPDATE tv.account_tokens
    SET revoked_at = clock_timestamp()
    WHERE user_id = v_user_id
      AND purpose = 'RESET_PASSWORD'
      AND used_at IS NULL
      AND revoked_at IS NULL;

    INSERT INTO tv.account_tokens (
        user_id, token_hash, purpose, expires_at
    )
    VALUES (
        v_user_id, h, 'RESET_PASSWORD', e
    );

    RETURN true;
END;
$$;


-- 4. Verify an email using the existing token-consumption function.
CREATE FUNCTION tv.verify_email(h text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
BEGIN
    IF h IS NULL OR h !~ '^[0-9a-f]{64}$' THEN
        RETURN false;
    END IF;

    PERFORM tv.consume(
        h, 'VERIFY_EMAIL'::tv.token_purpose, NULL
    );

    RETURN true;
END;
$$;


-- 5. Reset a password using the existing token-consumption function.
CREATE FUNCTION tv.reset_password(h text, replacement text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
BEGIN
    IF h IS NULL OR h !~ '^[0-9a-f]{64}$'
       OR replacement IS NULL
       OR replacement NOT LIKE '$argon2id$%'
    THEN
        RETURN false;
    END IF;

    PERFORM tv.consume(
        h, 'RESET_PASSWORD'::tv.token_purpose, replacement
    );

    RETURN true;
END;
$$;


-- 6. Read the authenticated user's safe profile.
CREATE FUNCTION tv.get_auth_profile(u uuid)
RETURNS TABLE (
    id uuid,
    email varchar(255),
    role tv.user_role,
    is_active boolean,
    email_verified_at timestamptz,
    created_at timestamptz,
    first_name varchar(50),
    last_name varchar(50),
    bio text,
    profile_image text,
    location varchar(100),
    timezone varchar(100)
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
    SELECT
        usr.id, usr.email, usr.role, usr.is_active,
        usr.email_verified_at, usr.created_at,
        p.first_name, p.last_name, p.bio,
        p.profile_image, p.location, p.timezone
    FROM tv.users AS usr
    LEFT JOIN tv.user_profiles AS p
        ON p.user_id = usr.id
    WHERE usr.id = u
      AND usr.is_active = true;
$$;


-- 7. Read the password hash for the authenticated user.
CREATE FUNCTION tv.get_password_hash(u uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
    SELECT password_hash
    FROM tv.users
    WHERE id = u
      AND is_active = true;
$$;


-- 8. Change password and revoke existing sessions.
CREATE FUNCTION tv.change_password(
    u uuid,
    expected_hash text,
    new_hash text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
DECLARE
    v_current_hash text;
BEGIN
    IF expected_hash IS NULL
       OR new_hash IS NULL
       OR new_hash NOT LIKE '$argon2id$%'
    THEN
        RETURN false;
    END IF;

    -- Lock only this user's row while checking and changing the password.
    SELECT password_hash
    INTO v_current_hash
    FROM tv.users
    WHERE id = u
      AND is_active = true
    FOR UPDATE;

    IF NOT FOUND OR v_current_hash <> expected_hash THEN
        RETURN false;
    END IF;

    UPDATE tv.users
    SET password_hash = new_hash,
        updated_at = clock_timestamp()
    WHERE id = u;

    -- Reuse existing session-revocation and audit behavior.
    PERFORM tv.revoke_sessions(u, NULL);

    UPDATE tv.account_tokens
    SET revoked_at = clock_timestamp()
    WHERE user_id = u
      AND used_at IS NULL
      AND revoked_at IS NULL;

    RETURN true;
END;
$$;


-- Restrict execution to the backend runtime role.
REVOKE ALL ON FUNCTION tv.login_user_details(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION tv.issue_verification_token(text, text, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION tv.issue_password_reset(text, text, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION tv.verify_email(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION tv.reset_password(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION tv.get_auth_profile(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION tv.get_password_hash(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION tv.change_password(uuid, text, text) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION tv.login_user_details(text) TO tv_runtime;
GRANT EXECUTE ON FUNCTION tv.issue_verification_token(text, text, timestamptz) TO tv_runtime;
GRANT EXECUTE ON FUNCTION tv.issue_password_reset(text, text, timestamptz) TO tv_runtime;
GRANT EXECUTE ON FUNCTION tv.verify_email(text) TO tv_runtime;
GRANT EXECUTE ON FUNCTION tv.reset_password(text, text) TO tv_runtime;
GRANT EXECUTE ON FUNCTION tv.get_auth_profile(uuid) TO tv_runtime;
GRANT EXECUTE ON FUNCTION tv.get_password_hash(uuid) TO tv_runtime;
GRANT EXECUTE ON FUNCTION tv.change_password(uuid, text, text) TO tv_runtime;
