-- Store short-lived, single-use 2FA challenges.
CREATE TABLE tv.two_factor_challenges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

  user_id uuid NOT NULL
    REFERENCES tv.users(id) ON DELETE CASCADE,

  token_hash text NOT NULL UNIQUE,

  purpose text NOT NULL
    CHECK (
      purpose IN (
        '2fa-enroll-begin',
        '2fa-enroll-confirm',
        '2fa-login'
      )
    ),

  expires_at timestamptz NOT NULL,

  consumed_at timestamptz,

  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),

  CONSTRAINT valid_challenge_hash
    CHECK (token_hash ~ '^[a-f0-9]{64}$'),

  CONSTRAINT valid_challenge_expiry
    CHECK (expires_at > created_at)
);

CREATE INDEX idx_two_factor_challenges_user_expiry
  ON tv.two_factor_challenges (user_id, expires_at);

-- Only controlled database functions may access challenges.
REVOKE ALL ON TABLE tv.two_factor_challenges FROM PUBLIC;
REVOKE ALL ON TABLE tv.two_factor_challenges FROM tv_runtime;
-- Issue a short-lived 2FA challenge.
CREATE FUNCTION tv.issue_two_factor_challenge(
  p_user_id uuid,
  p_purpose text,
  p_token_hash text,
  p_expires_at timestamptz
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
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'isolation';
  END IF;

  IF p_purpose NOT IN (
    '2fa-enroll-begin',
    '2fa-enroll-confirm',
    '2fa-login'
  ) THEN
    RETURN false;
  END IF;

  IF p_token_hash IS NULL
     OR p_token_hash !~ '^[a-f0-9]{64}$'
     OR p_expires_at <= clock_timestamp()
     OR p_expires_at > clock_timestamp() + interval '10 minutes' THEN
    RETURN false;
  END IF;

  -- Lock only this user's account.
  SELECT u.id
  INTO v_user_id
  FROM tv.users AS u
  WHERE u.id = p_user_id
    AND u.is_active
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  PERFORM set_config('tv.actor', v_user_id::text, true);

  -- Enrollment may begin only if 2FA is not enabled.
  IF p_purpose = '2fa-enroll-begin' THEN
    IF EXISTS (
      SELECT 1
      FROM tv.user_two_factor
      WHERE user_id = v_user_id
        AND is_enabled
    ) THEN
      RETURN false;
    END IF;

  -- Confirmation requires an existing pending secret.
  ELSIF p_purpose = '2fa-enroll-confirm' THEN
    IF NOT EXISTS (
      SELECT 1
      FROM tv.user_two_factor
      WHERE user_id = v_user_id
        AND secret_encrypted IS NOT NULL
        AND NOT is_enabled
    ) THEN
      RETURN false;
    END IF;

  -- Login verification requires enabled 2FA.
  ELSIF p_purpose = '2fa-login' THEN
    IF NOT EXISTS (
      SELECT 1
      FROM tv.user_two_factor
      WHERE user_id = v_user_id
        AND is_enabled
    ) THEN
      RETURN false;
    END IF;
  END IF;

  INSERT INTO tv.two_factor_challenges (
    user_id,
    token_hash,
    purpose,
    expires_at
  )
  VALUES (
    v_user_id,
    p_token_hash,
    p_purpose,
    p_expires_at
  );

  RETURN true;
END;
$$;


-- Validate and consume a challenge exactly once.
CREATE FUNCTION tv.consume_two_factor_challenge(
  p_token_hash text,
  p_purpose text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
DECLARE
  v_user_id uuid;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'isolation';
  END IF;

  IF p_token_hash IS NULL
     OR p_token_hash !~ '^[a-f0-9]{64}$'
     OR p_purpose NOT IN (
       '2fa-enroll-begin',
       '2fa-enroll-confirm',
       '2fa-login'
     ) THEN
    RETURN NULL;
  END IF;

  -- Find the owner of an unused, unexpired challenge.
  SELECT c.user_id
  INTO v_user_id
  FROM tv.two_factor_challenges AS c
  WHERE c.token_hash = p_token_hash
    AND c.purpose = p_purpose
    AND c.consumed_at IS NULL
    AND c.expires_at > clock_timestamp();

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  -- Serialize operations for this user.
  PERFORM 1
  FROM tv.users AS u
  WHERE u.id = v_user_id
    AND u.is_active
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  -- Recheck the required 2FA state before consumption.
  IF p_purpose = '2fa-enroll-begin' THEN
    IF EXISTS (
      SELECT 1
      FROM tv.user_two_factor
      WHERE user_id = v_user_id
        AND is_enabled
    ) THEN
      RETURN NULL;
    END IF;

  ELSIF p_purpose = '2fa-enroll-confirm' THEN
    IF NOT EXISTS (
      SELECT 1
      FROM tv.user_two_factor
      WHERE user_id = v_user_id
        AND secret_encrypted IS NOT NULL
        AND NOT is_enabled
    ) THEN
      RETURN NULL;
    END IF;

  ELSIF p_purpose = '2fa-login' THEN
    IF NOT EXISTS (
      SELECT 1
      FROM tv.user_two_factor
      WHERE user_id = v_user_id
        AND is_enabled
    ) THEN
      RETURN NULL;
    END IF;
  END IF;

  -- The conditional update makes consumption single-use.
  UPDATE tv.two_factor_challenges
  SET consumed_at = clock_timestamp()
  WHERE token_hash = p_token_hash
    AND purpose = p_purpose
    AND user_id = v_user_id
    AND consumed_at IS NULL
    AND expires_at > clock_timestamp();

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  PERFORM set_config('tv.actor', v_user_id::text, true);

  RETURN v_user_id;
END;
$$;


-- Restrict execution to the backend runtime role.
REVOKE ALL ON FUNCTION tv.issue_two_factor_challenge(
  uuid, text, text, timestamptz
) FROM PUBLIC;

REVOKE ALL ON FUNCTION tv.consume_two_factor_challenge(
  text, text
) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION tv.issue_two_factor_challenge(
  uuid, text, text, timestamptz
) TO tv_runtime;

GRANT EXECUTE ON FUNCTION tv.consume_two_factor_challenge(
  text, text
) TO tv_runtime;
-- Retrieve only the 2FA data required by the backend.
CREATE FUNCTION tv.get_two_factor_auth_data(
  p_user_id uuid
)
RETURNS TABLE (
  secret_encrypted text,
  is_enabled boolean,
  last_used_step bigint
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
AS $$
  SELECT
    tf.secret_encrypted,
    tf.is_enabled,
    tf.last_used_step
  FROM tv.user_two_factor AS tf
  INNER JOIN tv.users AS u
    ON u.id = tf.user_id
  WHERE u.id = p_user_id
    AND u.is_active = true;
$$;

REVOKE ALL ON FUNCTION
  tv.get_two_factor_auth_data(uuid)
FROM PUBLIC;

GRANT EXECUTE ON FUNCTION
  tv.get_two_factor_auth_data(uuid)
TO tv_runtime;