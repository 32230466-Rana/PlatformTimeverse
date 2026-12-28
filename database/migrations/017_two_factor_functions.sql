
-- ============================================================
-- 1. Enforce mandatory 2FA during refresh-token rotation
-- ============================================================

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

  -- Require completed 2FA enrollment.
  IF NOT EXISTS (
    SELECT 1
    FROM tv.user_two_factor AS tf
    WHERE tf.user_id = v_user_id
      AND tf.is_enabled = true
  ) THEN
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

REVOKE ALL ON FUNCTION
  tv.refresh_session(text, text, timestamptz)
FROM PUBLIC;

GRANT EXECUTE ON FUNCTION
  tv.refresh_session(text, text, timestamptz)
TO tv_runtime;


-- ============================================================
-- 2. Begin 2FA enrollment
-- ============================================================

CREATE FUNCTION tv.begin_two_factor_enrollment(
  u uuid,
  encrypted_secret text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
DECLARE
  v_saved_user_id uuid;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'isolation';
  END IF;

  -- Lock only this user's account.
  PERFORM 1
  FROM tv.users
  WHERE id = u
    AND is_active
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'disabled';
  END IF;

  PERFORM set_config('tv.actor', u::text, true);

  IF encrypted_secret IS NULL
     OR length(encrypted_secret) = 0
     OR length(encrypted_secret) > 512 THEN
    RAISE EXCEPTION 'Invalid encrypted secret';
  END IF;

  INSERT INTO tv.user_two_factor (
    user_id,
    secret_encrypted,
    is_enabled,
    recovery_codes,
    last_used_step,
    failed_attempts,
    locked_until
  )
  VALUES (
    u,
    encrypted_secret,
    false,
    '{}',
    NULL,
    0,
    NULL
  )
  ON CONFLICT (user_id)
  DO UPDATE SET
    secret_encrypted = EXCLUDED.secret_encrypted,
    is_enabled = false,
    recovery_codes = '{}',
    last_used_step = NULL,
    failed_attempts = 0,
    locked_until = NULL,
    updated_at = clock_timestamp()
  WHERE tv.user_two_factor.is_enabled = false
  RETURNING user_id INTO v_saved_user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Two-factor authentication is already enabled';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION
  tv.begin_two_factor_enrollment(uuid, text)
FROM PUBLIC;

GRANT EXECUTE ON FUNCTION
  tv.begin_two_factor_enrollment(uuid, text)
TO tv_runtime;


-- ============================================================
-- 3. Confirm enrollment and activate mandatory 2FA
-- ============================================================

CREATE FUNCTION tv.confirm_two_factor_enrollment(
  u uuid,
  verified_step bigint,
  recovery_code_hashes text[]
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
DECLARE
  v_factor tv.user_two_factor;
  v_current_step bigint;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'isolation';
  END IF;

  -- Lock only this user's account.
  PERFORM 1
  FROM tv.users
  WHERE id = u
    AND is_active
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'disabled';
  END IF;

  PERFORM set_config('tv.actor', u::text, true);

  -- Lock this user's 2FA record.
  SELECT *
  INTO v_factor
  FROM tv.user_two_factor
  WHERE user_id = u
  FOR UPDATE;

  IF NOT FOUND
     OR v_factor.is_enabled
     OR v_factor.secret_encrypted IS NULL THEN
    RETURN false;
  END IF;

  -- Enforce temporary lockout.
  IF v_factor.locked_until IS NOT NULL
     AND v_factor.locked_until > clock_timestamp() THEN
    RETURN false;
  END IF;

  -- Invalid TOTP: record failed attempt.
  IF verified_step IS NULL THEN
    UPDATE tv.user_two_factor
    SET failed_attempts = failed_attempts + 1,
        locked_until = CASE
          WHEN failed_attempts + 1 >= 5
          THEN clock_timestamp() + interval '15 minutes'
          ELSE locked_until
        END,
        updated_at = clock_timestamp()
    WHERE user_id = u;

    RETURN false;
  END IF;

  v_current_step :=
    floor(extract(epoch FROM clock_timestamp()) / 30)::bigint;

  -- Accept only a recent, unused time step.
  IF verified_step < v_current_step - 1
     OR verified_step > v_current_step + 1
     OR (
       v_factor.last_used_step IS NOT NULL
       AND verified_step <= v_factor.last_used_step
     ) THEN

    UPDATE tv.user_two_factor
    SET failed_attempts = failed_attempts + 1,
        locked_until = CASE
          WHEN failed_attempts + 1 >= 5
          THEN clock_timestamp() + interval '15 minutes'
          ELSE locked_until
        END,
        updated_at = clock_timestamp()
    WHERE user_id = u;

    RETURN false;
  END IF;

  -- Require exactly ten unique SHA-256 recovery-code hashes.
  IF recovery_code_hashes IS NULL
     OR cardinality(recovery_code_hashes) <> 10
     OR EXISTS (
       SELECT 1
       FROM unnest(recovery_code_hashes) AS c(code_hash)
       WHERE c.code_hash IS NULL
          OR c.code_hash !~ '^[0-9a-f]{64}$'
     )
     OR (
       SELECT count(DISTINCT c.code_hash)
       FROM unnest(recovery_code_hashes) AS c(code_hash)
     ) <> 10 THEN
    RAISE EXCEPTION 'Invalid recovery codes';
  END IF;

  -- Enable 2FA and store only recovery-code hashes.
  UPDATE tv.user_two_factor
  SET is_enabled = true,
      recovery_codes = recovery_code_hashes,
      last_used_step = verified_step,
      failed_attempts = 0,
      locked_until = NULL,
      updated_at = clock_timestamp()
  WHERE user_id = u;

  -- Revoke sessions created before 2FA activation.
  UPDATE tv.refresh_tokens
  SET revoked_at = clock_timestamp()
  WHERE user_id = u
    AND revoked_at IS NULL;

  PERFORM tv.audit(u, 'REVOKE', 'users', u);

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION
  tv.confirm_two_factor_enrollment(uuid, bigint, text[])
FROM PUBLIC;

GRANT EXECUTE ON FUNCTION
  tv.confirm_two_factor_enrollment(uuid, bigint, text[])
TO tv_runtime;


-- ============================================================
-- 4. Verify TOTP during login
-- ============================================================

CREATE FUNCTION tv.verify_two_factor_login(
  u uuid,
  verified_step bigint
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
DECLARE
  v_factor tv.user_two_factor;
  v_current_step bigint;
BEGIN
  -- Require READ COMMITTED isolation.
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'isolation';
  END IF;

  -- Lock only this user's account.
  PERFORM 1
  FROM tv.users
  WHERE id = u
    AND is_active
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  PERFORM set_config('tv.actor', u::text, true);

  -- Lock this user's 2FA record.
  SELECT *
  INTO v_factor
  FROM tv.user_two_factor
  WHERE user_id = u
  FOR UPDATE;

  IF NOT FOUND OR NOT v_factor.is_enabled THEN
    RETURN false;
  END IF;

  -- Enforce temporary lockout.
  IF v_factor.locked_until IS NOT NULL
     AND v_factor.locked_until > clock_timestamp() THEN
    RETURN false;
  END IF;

  v_current_step :=
    floor(extract(epoch FROM clock_timestamp()) / 30)::bigint;

  -- Reject missing, expired, future, or previously used steps.
  IF verified_step IS NULL
     OR verified_step < v_current_step - 1
     OR verified_step > v_current_step + 1
     OR (
       v_factor.last_used_step IS NOT NULL
       AND verified_step <= v_factor.last_used_step
     ) THEN

    UPDATE tv.user_two_factor
    SET failed_attempts = failed_attempts + 1,
        locked_until = CASE
          WHEN failed_attempts + 1 >= 5
          THEN clock_timestamp() + interval '15 minutes'
          ELSE locked_until
        END,
        updated_at = clock_timestamp()
    WHERE user_id = u;

    RETURN false;
  END IF;

  -- Accept this step and prevent it from being reused.
  UPDATE tv.user_two_factor
  SET last_used_step = verified_step,
      failed_attempts = 0,
      locked_until = NULL,
      updated_at = clock_timestamp()
  WHERE user_id = u;

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION
  tv.verify_two_factor_login(uuid, bigint)
FROM PUBLIC;

GRANT EXECUTE ON FUNCTION
  tv.verify_two_factor_login(uuid, bigint)
TO tv_runtime;


-- ============================================================
-- 5. Consume a single-use recovery code during login
-- ============================================================

CREATE FUNCTION tv.consume_two_factor_recovery_code(
  u uuid,
  code_hash text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
DECLARE
  v_factor tv.user_two_factor;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'isolation';
  END IF;

  -- Lock only this user's account.
  PERFORM 1
  FROM tv.users
  WHERE id = u
    AND is_active
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  PERFORM set_config('tv.actor', u::text, true);

  -- Lock this user's 2FA record.
  SELECT *
  INTO v_factor
  FROM tv.user_two_factor
  WHERE user_id = u
  FOR UPDATE;

  IF NOT FOUND OR NOT v_factor.is_enabled THEN
    RETURN false;
  END IF;

  -- Enforce temporary lockout.
  IF v_factor.locked_until IS NOT NULL
     AND v_factor.locked_until > clock_timestamp() THEN
    RETURN false;
  END IF;

  -- Reject malformed or previously consumed codes.
  IF code_hash IS NULL
     OR code_hash !~ '^[0-9a-f]{64}$'
     OR NOT (code_hash = ANY(v_factor.recovery_codes)) THEN

    UPDATE tv.user_two_factor
    SET failed_attempts = failed_attempts + 1,
        locked_until = CASE
          WHEN failed_attempts + 1 >= 5
          THEN clock_timestamp() + interval '15 minutes'
          ELSE locked_until
        END,
        updated_at = clock_timestamp()
    WHERE user_id = u;

    RETURN false;
  END IF;

  -- Consume the recovery code permanently.
  UPDATE tv.user_two_factor
  SET recovery_codes = array_remove(recovery_codes, code_hash),
      failed_attempts = 0,
      locked_until = NULL,
      updated_at = clock_timestamp()
  WHERE user_id = u;

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION
  tv.consume_two_factor_recovery_code(uuid, text)
FROM PUBLIC;

GRANT EXECUTE ON FUNCTION
  tv.consume_two_factor_recovery_code(uuid, text)
TO tv_runtime;
