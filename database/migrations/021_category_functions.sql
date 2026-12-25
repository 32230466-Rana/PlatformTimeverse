CREATE FUNCTION tv.get_categories(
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
        c.id,
        c.name,
        c.created_at,
        count(*) OVER()
    FROM tv.categories c
    WHERE normalized_search IS NULL
       OR lower(btrim(regexp_replace(c.name, '[[:space:]]+', ' ', 'g')))
          LIKE '%' || normalized_search || '%'
    ORDER BY c.name, c.id
    LIMIT page_size
    OFFSET (page_number - 1) * page_size;
END;
$$;

REVOKE ALL ON FUNCTION tv.get_categories(text, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tv.get_categories(text, integer, integer) TO tv_runtime;

CREATE FUNCTION tv.create_category(
    u uuid,
    category_name text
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
        category_name IS NOT NULL
        AND btrim(category_name) <> ''
        AND char_length(btrim(category_name)) <= 100,
        'invalid category name'
    );

    RETURN QUERY
    INSERT INTO tv.categories AS c (name)
    VALUES (btrim(regexp_replace(category_name, '[[:space:]]+', ' ', 'g')))
    ON CONFLICT (
        (lower(btrim(regexp_replace(name, '[[:space:]]+', ' ', 'g'))))
    )
    DO NOTHING
    RETURNING c.id, c.name, c.created_at;

    IF NOT FOUND THEN
        RETURN QUERY
        SELECT c.id, c.name, c.created_at
        FROM tv.categories c
        WHERE lower(btrim(regexp_replace(c.name, '[[:space:]]+', ' ', 'g'))) =
              lower(btrim(regexp_replace(category_name, '[[:space:]]+', ' ', 'g')));
    END IF;
END;
$$;

REVOKE ALL ON FUNCTION tv.create_category(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tv.create_category(uuid, text) TO tv_runtime;


