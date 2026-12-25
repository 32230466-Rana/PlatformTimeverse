-- ============================================================
-- 019_profile_functions.sql
-- Secure user profile read and update functions.
-- ============================================================

-- 1. Read a public user profile.
CREATE OR REPLACE FUNCTION tv.get_public_profile(u uuid)
RETURNS TABLE (
    user_id uuid,
    first_name varchar(50),
    last_name varchar(50),
    bio text,
    profile_image text,
    location varchar(100),
    timezone varchar(100),
    updated_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
    SELECT
        p.user_id,
        p.first_name,
        p.last_name,
        p.bio,
        p.profile_image,
        p.location,
        p.timezone,
        p.updated_at
    FROM tv.user_profiles p
    JOIN tv.users u1 ON u1.id = p.user_id
    WHERE p.user_id = u
      AND u1.is_active = true;
$$;


-- 2. Update the authenticated user's profile.
CREATE OR REPLACE FUNCTION tv.update_user_profile(
    u uuid,
    data jsonb
)
RETURNS TABLE (
    user_id uuid,
    first_name varchar(50),
    last_name varchar(50),
    bio text,
    profile_image text,
    location varchar(100),
    timezone varchar(100),
    updated_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
BEGIN
    IF u IS NULL
       OR data IS NULL
       OR jsonb_typeof(data) <> 'object'
       OR data = '{}'::jsonb
    THEN
        RAISE EXCEPTION 'Invalid profile update';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM jsonb_object_keys(data) AS k
        WHERE k NOT IN (
            'firstName',
            'lastName',
            'bio',
            'profileImage',
            'location',
            'timezone'
        )
    ) THEN
        RAISE EXCEPTION 'Invalid profile fields';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM jsonb_each(data) AS item
        WHERE jsonb_typeof(item.value) NOT IN ('string', 'null')
    ) THEN
        RAISE EXCEPTION 'Invalid profile field value';
    END IF;

    IF (data ? 'firstName')
       AND (
           data->>'firstName' IS NULL
           OR length(btrim(data->>'firstName')) NOT BETWEEN 1 AND 50
       )
    THEN
        RAISE EXCEPTION 'Invalid first name';
    END IF;

    IF (data ? 'lastName')
       AND (
           data->>'lastName' IS NULL
           OR length(btrim(data->>'lastName')) NOT BETWEEN 1 AND 50
       )
    THEN
        RAISE EXCEPTION 'Invalid last name';
    END IF;

    IF (data ? 'location')
       AND data->>'location' IS NOT NULL
       AND length(btrim(data->>'location')) > 100
    THEN
        RAISE EXCEPTION 'Invalid location';
    END IF;

    IF (data ? 'timezone')
       AND (
           data->>'timezone' IS NULL
           OR length(btrim(data->>'timezone')) NOT BETWEEN 1 AND 100
       )
    THEN
        RAISE EXCEPTION 'Invalid timezone';
    END IF;

    RETURN QUERY
    UPDATE tv.user_profiles p
    SET
        first_name = CASE
            WHEN data ? 'firstName' THEN btrim(data->>'firstName')
            ELSE p.first_name
        END,
        last_name = CASE
            WHEN data ? 'lastName' THEN btrim(data->>'lastName')
            ELSE p.last_name
        END,
        bio = CASE
            WHEN data ? 'bio' THEN data->>'bio'
            ELSE p.bio
        END,
        profile_image = CASE
            WHEN data ? 'profileImage' THEN data->>'profileImage'
            ELSE p.profile_image
        END,
        location = CASE
            WHEN data ? 'location' THEN data->>'location'
            ELSE p.location
        END,
        timezone = CASE
            WHEN data ? 'timezone' THEN btrim(data->>'timezone')
            ELSE p.timezone
        END,
        updated_at = clock_timestamp()
    WHERE p.user_id = u
      AND EXISTS (
          SELECT 1
          FROM tv.users usr
          WHERE usr.id = u
            AND usr.is_active = true
      )
    RETURNING
        p.user_id,
        p.first_name,
        p.last_name,
        p.bio,
        p.profile_image,
        p.location,
        p.timezone,
        p.updated_at;
END;
$$;


-- 3. Restrict function execution.
REVOKE ALL ON FUNCTION tv.get_public_profile(uuid) FROM PUBLIC;

REVOKE ALL ON FUNCTION tv.update_user_profile(uuid, jsonb) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION tv.get_public_profile(uuid) TO tv_runtime;

GRANT EXECUTE ON FUNCTION tv.update_user_profile(uuid, jsonb) TO tv_runtime;