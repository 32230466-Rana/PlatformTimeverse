CREATE FUNCTION tv.get_skills(
    search_term text DEFAULT NULL,
    page_number integer DEFAULT 1,
    page_size integer DEFAULT 20
)
RETURNS TABLE (
    id uuid,
    name varchar(100),
    created_at timestamptz,
    total_count bigint
)
LANGUAGE plpgsql

SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
AS $$
DECLARE
    normalized_search text;
BEGIN
    PERFORM require(
        page_number >= 1
        AND page_size BETWEEN 1 AND 100,
        'invalid pagination'
    );

    normalized_search :=
        NULLIF(
            lower(btrim(regexp_replace(search_term, '[[:space:]]+', ' ', 'g'))),
            ''
        );

    RETURN QUERY
    SELECT
        s.id,
        s.name,
        s.created_at,
        count(*) OVER()
    FROM tv.skills s
    WHERE normalized_search IS NULL
       OR lower(btrim(regexp_replace(s.name, '[[:space:]]+', ' ', 'g')))
          LIKE '%' || normalized_search || '%'
    ORDER BY s.name, s.id
    LIMIT page_size
    OFFSET (page_number - 1) * page_size;
END;
$$;

REVOKE ALL ON FUNCTION tv.get_skills(text, integer, integer) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION tv.get_skills(text, integer, integer)
TO tv_runtime;
CREATE FUNCTION tv.create_skill(
    u uuid,
    skill_name text
)
RETURNS TABLE (
    id uuid,
    name varchar(100),
    created_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
AS $$
#variable_conflict use_column
BEGIN
    PERFORM gate(u);

    PERFORM require(
        skill_name IS NOT NULL
        AND btrim(skill_name) <> ''
        AND char_length(btrim(skill_name)) <= 100,
        'invalid skill name'
    );

    RETURN QUERY
    INSERT INTO tv.skills AS s (name)
    VALUES (btrim(regexp_replace(skill_name, '[[:space:]]+', ' ', 'g')))
    ON CONFLICT (
        (lower(btrim(regexp_replace(name, '[[:space:]]+', ' ', 'g'))))
    )
    DO UPDATE SET name = s.name
    RETURNING s.id, s.name, s.created_at;
END;
$$;

REVOKE ALL ON FUNCTION tv.create_skill(uuid, text) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION tv.create_skill(uuid, text)
TO tv_runtime;
CREATE FUNCTION tv.get_user_skills(u uuid)
RETURNS TABLE (
    id uuid,
    name varchar(100),
    created_at timestamptz
)
LANGUAGE plpgsql

SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
AS $$
BEGIN
    PERFORM gate(u);

    RETURN QUERY
    SELECT
        s.id,
        s.name,
        us.created_at
    FROM tv.user_skills us
    JOIN tv.skills s ON s.id = us.skill_id
    WHERE us.user_id = u
    ORDER BY s.name, s.id;
END;
$$;

REVOKE ALL ON FUNCTION tv.get_user_skills(uuid) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION tv.get_user_skills(uuid)
TO tv_runtime;
CREATE OR REPLACE FUNCTION tv.add_user_skill(
    u uuid,
    skill_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
AS $$
BEGIN
    PERFORM gate(u);

    PERFORM require(
        EXISTS (
            SELECT 1
            FROM tv.skills s
            WHERE s.id = $2
        ),
        'skill not found'
    );

    INSERT INTO tv.user_skills (user_id, skill_id)
    VALUES (u, $2)
    ON CONFLICT DO NOTHING;
END;
$$;

REVOKE ALL ON FUNCTION tv.add_user_skill(uuid, uuid) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION tv.add_user_skill(uuid, uuid)
TO tv_runtime;
CREATE FUNCTION tv.remove_user_skill(
    u uuid,
    p_skill_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
AS $$
BEGIN
    PERFORM gate(u);

    DELETE FROM tv.user_skills
    WHERE user_id = u
      AND skill_id = p_skill_id;

    PERFORM require(FOUND, 'user skill not found');
END;
$$;

REVOKE ALL ON FUNCTION tv.remove_user_skill(uuid, uuid) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION tv.remove_user_skill(uuid, uuid)
TO tv_runtime;