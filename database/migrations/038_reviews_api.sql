-- Trust and communication: reviews SQL functions, from database/drafts/reviews.sql (Tarek, feature/trust-communication @ 2990ecd).
-- Unchanged except the outer BEGIN/COMMIT, which migrate.mjs supplies for every file.
-- Draft only. Apply as the trusted schema owner after tv_runtime exists.
-- The backend supplies actor_id from verified authentication on every call.
-- Pending visibility approval, received reviews and summaries are self-only.

CREATE FUNCTION tv.submit_review(
  actor_id uuid, requested_booking_id uuid, stars integer, body text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
DECLARE
  reviewee_id_value uuid;
  created_review jsonb;
  comment_length integer;
BEGIN
  PERFORM tv.require(actor_id IS NOT NULL, 'unauthorized');
  PERFORM tv.require(stars BETWEEN 1 AND 5, 'invalid rating');

  IF body IS NOT NULL THEN
    -- Reject oversized comments before running the regex.
    PERFORM tv.require(char_length(body) <= 2000, 'invalid comment');

    -- Supplementary characters count as two UTF-16 units in Zod.
    comment_length := char_length(
      regexp_replace(body, '[^\u0001-\uFFFF]', 'xx', 'g')
    );
    PERFORM tv.require(comment_length <= 2000, 'invalid comment');
  END IF;

  -- Select the other booking participant.
  SELECT CASE
    WHEN actor_id = provider_id THEN consumer_id
    ELSE provider_id
  END
  INTO reviewee_id_value
  FROM tv.bookings
  WHERE id = requested_booking_id;

  -- review checks the active actor, participation and service completion.
  PERFORM tv.review(actor_id, requested_booking_id, reviewee_id_value, stars, body);

  SELECT jsonb_build_object(
    'id', r.id,
    'reviewerId', r.reviewer_id,
    'revieweeId', r.reviewee_id,
    'rating', r.rating,
    'comment', r.comment,
    'createdAt', to_char(r.created_at, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
  )
  INTO STRICT created_review
  FROM tv.reviews AS r
  WHERE r.booking_id = requested_booking_id
    AND r.reviewer_id = actor_id;

  RETURN created_review;
END;
$$;

CREATE FUNCTION tv.reviews_for_user(
  actor_id uuid, target_id uuid, page_limit integer, page_cursor text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
DECLARE
  nil_uuid CONSTANT text := '00000000-0000-0000-0000-000000000000';
  max_uuid CONSTANT text := 'ffffffff-ffff-ffff-ffff-ffffffffffff';
  uuid_pattern CONSTANT text :=
    '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$';

  cursor_time_text text;
  cursor_id_text text;
  cursor_created_at timestamptz;
  cursor_review_id uuid;
  review_row record;
  reviews_json jsonb := '[]'::jsonb;
  last_review jsonb;
  next_cursor text;
BEGIN
  PERFORM tv.require(actor_id IS NOT NULL, 'unauthorized');
  PERFORM tv.gate(actor_id);
  -- Only the account owner can read this profile's reviews.
  PERFORM tv.require(actor_id = target_id, 'unauthorized');
  PERFORM tv.require(page_limit BETWEEN 1 AND 50, 'invalid limit');

  IF page_cursor IS NOT NULL THEN
    BEGIN
      -- 27-character UTC timestamp, separator, then a 36-character UUID.
      IF length(page_cursor) <> 64 THEN
        RAISE EXCEPTION 'invalid cursor';
      END IF;
      IF substr(page_cursor, 28, 1) <> '~' THEN
        RAISE EXCEPTION 'invalid cursor';
      END IF;

      cursor_time_text := left(page_cursor, 27);
      cursor_id_text := right(page_cursor, 36);

      -- Reject times PostgreSQL normalizes, such as 24:00.
      cursor_created_at := cursor_time_text::timestamptz;
      IF to_char(cursor_created_at, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') <> cursor_time_text THEN
        RAISE EXCEPTION 'invalid cursor';
      END IF;

      -- Zod also accepts the nil and max UUIDs.
      IF cursor_id_text NOT IN (nil_uuid, max_uuid) THEN
        IF cursor_id_text !~* uuid_pattern THEN
          RAISE EXCEPTION 'invalid cursor';
        END IF;
      END IF;
      cursor_review_id := cursor_id_text::uuid;
    EXCEPTION
      WHEN data_exception THEN
        RAISE EXCEPTION 'invalid cursor';
    END;
  END IF;

  -- Only an extra row proves that another page exists.
  FOR review_row IN
    SELECT jsonb_build_object(
      'id', r.id,
      'reviewerId', r.reviewer_id,
      'revieweeId', r.reviewee_id,
      'rating', r.rating,
      'comment', r.comment,
      'createdAt', to_char(r.created_at, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
    ) AS item
    FROM tv.reviews AS r
    WHERE r.reviewee_id = target_id
      AND (
        page_cursor IS NULL
        OR (r.created_at, r.id) < (cursor_created_at, cursor_review_id)
      )
    ORDER BY r.created_at DESC, r.id DESC
    LIMIT page_limit + 1
  LOOP
    IF jsonb_array_length(reviews_json) = page_limit THEN
      last_review := reviews_json -> -1;
      next_cursor := (last_review ->> 'createdAt') || '~' || (last_review ->> 'id');
      EXIT;
    END IF;
    reviews_json := reviews_json || review_row.item;
  END LOOP;

  RETURN jsonb_build_object('reviews', reviews_json, 'nextCursor', next_cursor);
END;
$$;

CREATE FUNCTION tv.reviews_by_user(
  actor_id uuid, page_limit integer, page_cursor text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
DECLARE
  nil_uuid CONSTANT text := '00000000-0000-0000-0000-000000000000';
  max_uuid CONSTANT text := 'ffffffff-ffff-ffff-ffff-ffffffffffff';
  uuid_pattern CONSTANT text :=
    '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$';

  cursor_time_text text;
  cursor_id_text text;
  cursor_created_at timestamptz;
  cursor_review_id uuid;
  review_row record;
  reviews_json jsonb := '[]'::jsonb;
  last_review jsonb;
  next_cursor text;
BEGIN
  PERFORM tv.require(actor_id IS NOT NULL, 'unauthorized');
  PERFORM tv.gate(actor_id);
  PERFORM tv.require(page_limit BETWEEN 1 AND 50, 'invalid limit');

  IF page_cursor IS NOT NULL THEN
    BEGIN
      -- 27-character UTC timestamp, separator, then a 36-character UUID.
      IF length(page_cursor) <> 64 THEN
        RAISE EXCEPTION 'invalid cursor';
      END IF;
      IF substr(page_cursor, 28, 1) <> '~' THEN
        RAISE EXCEPTION 'invalid cursor';
      END IF;

      cursor_time_text := left(page_cursor, 27);
      cursor_id_text := right(page_cursor, 36);

      -- Reject times PostgreSQL normalizes, such as 24:00.
      cursor_created_at := cursor_time_text::timestamptz;
      IF to_char(cursor_created_at, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') <> cursor_time_text THEN
        RAISE EXCEPTION 'invalid cursor';
      END IF;

      -- Zod also accepts the nil and max UUIDs.
      IF cursor_id_text NOT IN (nil_uuid, max_uuid) THEN
        IF cursor_id_text !~* uuid_pattern THEN
          RAISE EXCEPTION 'invalid cursor';
        END IF;
      END IF;
      cursor_review_id := cursor_id_text::uuid;
    EXCEPTION
      WHEN data_exception THEN
        RAISE EXCEPTION 'invalid cursor';
    END;
  END IF;

  -- Only an extra row proves that another page exists.
  FOR review_row IN
    SELECT jsonb_build_object(
      'id', r.id,
      'reviewerId', r.reviewer_id,
      'revieweeId', r.reviewee_id,
      'rating', r.rating,
      'comment', r.comment,
      'createdAt', to_char(r.created_at, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
    ) AS item
    FROM tv.reviews AS r
    WHERE r.reviewer_id = actor_id
      AND (
        page_cursor IS NULL
        OR (r.created_at, r.id) < (cursor_created_at, cursor_review_id)
      )
    ORDER BY r.created_at DESC, r.id DESC
    LIMIT page_limit + 1
  LOOP
    IF jsonb_array_length(reviews_json) = page_limit THEN
      last_review := reviews_json -> -1;
      next_cursor := (last_review ->> 'createdAt') || '~' || (last_review ->> 'id');
      EXIT;
    END IF;
    reviews_json := reviews_json || review_row.item;
  END LOOP;

  RETURN jsonb_build_object('reviews', reviews_json, 'nextCursor', next_cursor);
END;
$$;

CREATE FUNCTION tv.review_summary(actor_id uuid, target_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
BEGIN
  PERFORM tv.require(actor_id IS NOT NULL, 'unauthorized');
  PERFORM tv.gate(actor_id);
  -- Only the account owner can read this profile's reviews.
  PERFORM tv.require(actor_id = target_id, 'unauthorized');

  -- An unrated profile has a null average and zero reviews.
  RETURN (
    SELECT jsonb_build_object(
      'averageRating', AVG(rating),
      'reviewCount', COUNT(*)
    )
    FROM tv.reviews
    WHERE reviewee_id = target_id
  );
END;
$$;

REVOKE ALL ON FUNCTION
  tv.submit_review(uuid, uuid, integer, text),
  tv.reviews_for_user(uuid, uuid, integer, text),
  tv.reviews_by_user(uuid, integer, text),
  tv.review_summary(uuid, uuid)
FROM PUBLIC;

GRANT EXECUTE ON FUNCTION
  tv.submit_review(uuid, uuid, integer, text),
  tv.reviews_for_user(uuid, uuid, integer, text),
  tv.reviews_by_user(uuid, integer, text),
  tv.review_summary(uuid, uuid)
TO tv_runtime;

