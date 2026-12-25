CREATE OR REPLACE FUNCTION tv.get_services(
    p_category_id uuid DEFAULT NULL,
    p_provider_id uuid DEFAULT NULL,
    p_search text DEFAULT NULL,
    p_min_cost bigint DEFAULT NULL,
    p_max_cost bigint DEFAULT NULL,
    p_page integer DEFAULT 1,
    p_limit integer DEFAULT 20
)
RETURNS TABLE (
    id uuid,
    provider_id uuid,
    category_id uuid,
    category_name varchar,
    title varchar,
    description text,
    duration_minutes integer,
    cost_minutes bigint,
    created_at timestamptz,
    total_count bigint
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET TimeZone = 'UTC'
AS $$
BEGIN
    PERFORM require(p_page >= 1, 'invalid page');
    PERFORM require(p_limit BETWEEN 1 AND 100, 'invalid limit');
    PERFORM require(p_min_cost IS NULL OR p_min_cost > 0, 'invalid minimum cost');
    PERFORM require(p_max_cost IS NULL OR p_max_cost > 0, 'invalid maximum cost');
    PERFORM require(
        p_min_cost IS NULL OR p_max_cost IS NULL OR p_min_cost <= p_max_cost,
        'invalid cost range'
    );

    RETURN QUERY
    SELECT
        s.id,
        s.provider_id,
        s.category_id,
        c.name,
        s.title,
        s.description,
        s.duration_minutes,
        s.cost_minutes,
        s.created_at,
        COUNT(*) OVER() AS total_count
    FROM tv.services s
    JOIN tv.categories c ON c.id = s.category_id
    WHERE s.is_active = true
      AND (p_category_id IS NULL OR s.category_id = p_category_id)
      AND (p_provider_id IS NULL OR s.provider_id = p_provider_id)
      AND (
          p_search IS NULL
          OR btrim(p_search) = ''
          OR s.title ILIKE '%' || btrim(p_search) || '%'
          OR s.description ILIKE '%' || btrim(p_search) || '%'
      )
      AND (p_min_cost IS NULL OR s.cost_minutes >= p_min_cost)
      AND (p_max_cost IS NULL OR s.cost_minutes <= p_max_cost)
    ORDER BY s.created_at DESC, s.id
    LIMIT p_limit
    OFFSET (p_page - 1) * p_limit;
END;
$$;

REVOKE ALL ON FUNCTION tv.get_services(uuid, uuid, text, bigint, bigint, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tv.get_services(uuid, uuid, text, bigint, bigint, integer, integer) TO tv_runtime;
-- =====================================================
-- 2. GET SERVICE DETAILS
-- Returns service information and the provider's
-- safe public profile.
-- =====================================================

CREATE OR REPLACE FUNCTION tv.get_service(
    p_service_id uuid
)
RETURNS TABLE (
    id uuid,
    provider_id uuid,
    category_id uuid,
    category_name varchar,
    title varchar,
    description text,
    duration_minutes integer,
    cost_minutes bigint,
    created_at timestamptz,
    updated_at timestamptz,
    provider_first_name varchar,
    provider_last_name varchar,
    provider_bio text,
    provider_image text,
    provider_location varchar,
    provider_timezone varchar
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET TimeZone = 'UTC'
AS $$
    SELECT
        s.id,
        s.provider_id,
        s.category_id,
        c.name,
        s.title,
        s.description,
        s.duration_minutes,
        s.cost_minutes,
        s.created_at,
        s.updated_at,

        p.first_name,
        p.last_name,
        p.bio,
        p.profile_image,
        p.location,
        p.timezone

    FROM tv.services AS s

    JOIN tv.categories AS c
        ON c.id = s.category_id

    JOIN tv.users AS u
        ON u.id = s.provider_id
       AND u.is_active = true

    LEFT JOIN tv.user_profiles AS p
        ON p.user_id = s.provider_id

    WHERE s.id = p_service_id
      AND s.is_active = true;
$$;

-- Restrict execution to the application runtime role.
REVOKE ALL
ON FUNCTION tv.get_service(uuid)
FROM PUBLIC;

GRANT EXECUTE
ON FUNCTION tv.get_service(uuid)
TO tv_runtime;

-- =====================================================
-- 3. CREATE SERVICE
-- Creates a service owned by the authenticated user.
-- =====================================================

CREATE OR REPLACE FUNCTION tv.create_service(
    p_user_id uuid,
    p_category_id uuid,
    p_title text,
    p_description text,
    p_duration_minutes integer,
    p_cost_minutes bigint
)
RETURNS TABLE (
    id uuid,
    provider_id uuid,
    category_id uuid,
    title varchar,
    description text,
    duration_minutes integer,
    cost_minutes bigint,
    is_active boolean,
    created_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET TimeZone = 'UTC'
AS $$
BEGIN
    -- Verify the authenticated user.
    PERFORM tv.gate(p_user_id);

    -- Validate the service title.
    PERFORM require(
        p_title IS NOT NULL
        AND btrim(p_title) <> ''
        AND length(btrim(p_title)) <= 150,
        'invalid title'
    );

    -- Validate the description.
    PERFORM require(
        p_description IS NOT NULL
        AND btrim(p_description) <> '',
        'invalid description'
    );

    -- Validate the duration.
    PERFORM require(
        p_duration_minutes IS NOT NULL
        AND p_duration_minutes > 0
        AND p_duration_minutes % 30 = 0,
        'invalid duration'
    );

    -- Validate the time-based cost.
    PERFORM require(
        p_cost_minutes IS NOT NULL
        AND p_cost_minutes > 0,
        'invalid cost'
    );

    -- Verify that the category exists.
    PERFORM require(
        EXISTS (
            SELECT 1
            FROM tv.categories
            WHERE categories.id = p_category_id
        ),
        'category not found'
    );

    -- Create the service.
    RETURN QUERY
    INSERT INTO tv.services (
        provider_id,
        category_id,
        title,
        description,
        duration_minutes,
        cost_minutes
    )
    VALUES (
        p_user_id,
        p_category_id,
        btrim(p_title),
        btrim(p_description),
        p_duration_minutes,
        p_cost_minutes
    )
    RETURNING
        services.id,
        services.provider_id,
        services.category_id,
        services.title,
        services.description,
        services.duration_minutes,
        services.cost_minutes,
        services.is_active,
        services.created_at;
END;
$$;

-- Restrict execution to the application runtime role.
REVOKE ALL
ON FUNCTION tv.create_service(uuid, uuid, text, text, integer, bigint)
FROM PUBLIC;

GRANT EXECUTE
ON FUNCTION tv.create_service(uuid, uuid, text, text, integer, bigint)
TO tv_runtime;

-- =====================================================
-- 4. UPDATE SERVICE
-- Allows the service owner to update selected fields.
-- =====================================================

CREATE OR REPLACE FUNCTION tv.update_service(
    p_user_id uuid,
    p_service_id uuid,
    p_changes jsonb
)
RETURNS TABLE (
    id uuid,
    provider_id uuid,
    category_id uuid,
    title varchar,
    description text,
    duration_minutes integer,
    cost_minutes bigint,
    is_active boolean,
    updated_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET TimeZone = 'UTC'
AS $$
DECLARE
    v_service tv.services%ROWTYPE;
BEGIN
    -- Verify the authenticated user.
    PERFORM tv.gate(p_user_id);

    -- Validate the update object.
    PERFORM require(
        p_changes IS NOT NULL
        AND jsonb_typeof(p_changes) = 'object'
        AND p_changes <> '{}'::jsonb,
        'invalid update'
    );

    -- Reject fields that cannot be updated.
    PERFORM require(
        p_changes - ARRAY[
            'title',
            'description',
            'category_id',
            'duration_minutes',
            'cost_minutes'
        ]::text[] = '{}'::jsonb,
        'invalid update fields'
    );

    -- Find the service and verify ownership.
    SELECT s.*
    INTO v_service
    FROM tv.services AS s
    WHERE s.id = p_service_id
      AND s.provider_id = p_user_id
    FOR UPDATE;

    PERFORM require(
        FOUND,
        'service not found or not owned'
    );

    -- Validate title when provided.
    IF p_changes ? 'title' THEN
        PERFORM require(
            jsonb_typeof(p_changes->'title') = 'string'
            AND btrim(p_changes->>'title') <> ''
            AND length(btrim(p_changes->>'title')) <= 150,
            'invalid title'
        );
    END IF;

    -- Validate description when provided.
    IF p_changes ? 'description' THEN
        PERFORM require(
            jsonb_typeof(p_changes->'description') = 'string'
            AND btrim(p_changes->>'description') <> '',
            'invalid description'
        );
    END IF;

    -- Validate category when provided.
    IF p_changes ? 'category_id' THEN
        PERFORM require(
            jsonb_typeof(p_changes->'category_id') = 'string'
            AND EXISTS (
                SELECT 1
                FROM tv.categories AS c
                WHERE c.id = CASE
                    WHEN p_changes->>'category_id' ~*
                        '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                    THEN (p_changes->>'category_id')::uuid
                    ELSE NULL
                END
            ),
            'category not found'
        );
    END IF;

    -- Validate duration when provided.
    IF p_changes ? 'duration_minutes' THEN
        PERFORM require(
            jsonb_typeof(p_changes->'duration_minutes') = 'number'
            AND p_changes->>'duration_minutes' ~ '^[0-9]+$'
            AND (p_changes->>'duration_minutes')::numeric BETWEEN 1 AND 2147483647
            AND (p_changes->>'duration_minutes')::integer % 30 = 0,
            'invalid duration'
        );
    END IF;

    -- Validate cost when provided.
    IF p_changes ? 'cost_minutes' THEN
        PERFORM require(
            jsonb_typeof(p_changes->'cost_minutes') = 'number'
            AND p_changes->>'cost_minutes' ~ '^[0-9]+$'
            AND (p_changes->>'cost_minutes')::numeric BETWEEN 1 AND 9223372036854775807,
            'invalid cost'
        );
    END IF;

    -- Apply only the supplied changes.
    RETURN QUERY
    UPDATE tv.services AS s
    SET
        title = CASE
            WHEN p_changes ? 'title'
            THEN btrim(p_changes->>'title')
            ELSE s.title
        END,

        description = CASE
            WHEN p_changes ? 'description'
            THEN btrim(p_changes->>'description')
            ELSE s.description
        END,

        category_id = CASE
            WHEN p_changes ? 'category_id'
            THEN (p_changes->>'category_id')::uuid
            ELSE s.category_id
        END,

        duration_minutes = CASE
            WHEN p_changes ? 'duration_minutes'
            THEN (p_changes->>'duration_minutes')::integer
            ELSE s.duration_minutes
        END,

        cost_minutes = CASE
            WHEN p_changes ? 'cost_minutes'
            THEN (p_changes->>'cost_minutes')::bigint
            ELSE s.cost_minutes
        END

    WHERE s.id = p_service_id
      AND s.provider_id = p_user_id

    RETURNING
        s.id,
        s.provider_id,
        s.category_id,
        s.title,
        s.description,
        s.duration_minutes,
        s.cost_minutes,
        s.is_active,
        s.updated_at;
END;
$$;

-- Restrict execution to the application runtime role.
REVOKE ALL
ON FUNCTION tv.update_service(uuid, uuid, jsonb)
FROM PUBLIC;

GRANT EXECUTE
ON FUNCTION tv.update_service(uuid, uuid, jsonb)
TO tv_runtime;

-- =====================================================
-- 5. SET SERVICE STATUS
-- Allows the service owner to activate or deactivate
-- their service without deleting booking history.
-- =====================================================

CREATE OR REPLACE FUNCTION tv.set_service_status(
    p_user_id uuid,
    p_service_id uuid,
    p_is_active boolean
)
RETURNS TABLE (
    id uuid,
    provider_id uuid,
    is_active boolean,
    updated_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET TimeZone = 'UTC'
AS $$
BEGIN
    -- Verify the authenticated user.
    PERFORM tv.gate(p_user_id);

    -- Validate the requested status.
    PERFORM require(
        p_is_active IS NOT NULL,
        'invalid service status'
    );

    -- Update only a service owned by this user.
    RETURN QUERY
    UPDATE tv.services AS s
    SET is_active = p_is_active
    WHERE s.id = p_service_id
      AND s.provider_id = p_user_id
    RETURNING
        s.id,
        s.provider_id,
        s.is_active,
        s.updated_at;

    -- Reject missing services and services owned by others.
    PERFORM require(
        FOUND,
        'service not found or not owned'
    );
END;
$$;

-- Restrict execution to the application runtime role.
REVOKE ALL
ON FUNCTION tv.set_service_status(uuid, uuid, boolean)
FROM PUBLIC;

GRANT EXECUTE
ON FUNCTION tv.set_service_status(uuid, uuid, boolean)
TO tv_runtime;