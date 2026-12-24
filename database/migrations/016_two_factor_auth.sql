
-- Two-factor authentication storage
CREATE TABLE tv.user_two_factor (
  user_id uuid PRIMARY KEY
    REFERENCES tv.users(id) ON DELETE CASCADE,

  -- AES-256-GCM encrypted TOTP secret
  secret_encrypted text,

  -- Enrollment is incomplete until the first code is verified
  is_enabled boolean NOT NULL DEFAULT false,

  -- Hashed, single-use recovery codes
  recovery_codes text[] NOT NULL DEFAULT '{}',

  -- Replay protection
  last_used_step bigint,

  -- Failed verification protection
  failed_attempts integer NOT NULL DEFAULT 0,
  locked_until timestamptz,

  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),

  CONSTRAINT valid_failed_attempts
    CHECK (failed_attempts >= 0),

  CONSTRAINT valid_enabled_secret
    CHECK (NOT is_enabled OR secret_encrypted IS NOT NULL)
);



-- Runtime access is only through controlled database functions.
REVOKE ALL ON TABLE tv.user_two_factor FROM PUBLIC;
REVOKE ALL ON TABLE tv.user_two_factor FROM tv_runtime;
