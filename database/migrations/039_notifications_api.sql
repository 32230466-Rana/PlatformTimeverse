-- Trust and communication: notifications SQL functions, from database/drafts/notifications.sql (Tarek, feature/trust-communication @ 2990ecd).
-- Unchanged except the outer BEGIN/COMMIT, which migrate.mjs supplies for every file.
-- Draft only. Apply as the trusted schema owner after tv_runtime exists.
-- The verified session supplies actor_id. Administrators also see only their own inbox.

CREATE FUNCTION tv.notifications_for(
  actor_id uuid,
  page_limit integer DEFAULT 20,
  page_cursor text DEFAULT NULL,
  unread_only boolean DEFAULT false,
  notification_type_filter tv.notification_type DEFAULT NULL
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
  cursor_notification_id uuid;
  -- JavaScript whitespace, including nonbreaking spaces and the byte order mark.
  whitespace CONSTANT text := U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF';
  notification_row record;
  items jsonb[] := ARRAY[]::jsonb[];
  last_item jsonb;
  next_cursor text;
BEGIN
  PERFORM tv.require(actor_id IS NOT NULL, 'disabled');
  PERFORM tv.gate(actor_id);
  IF page_limit IS NULL OR page_limit NOT BETWEEN 1 AND 50 THEN
    RAISE EXCEPTION 'invalid limit' USING ERRCODE = '22023';
  END IF;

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
      cursor_notification_id := cursor_id_text::uuid;
    EXCEPTION
      WHEN data_exception THEN
        RAISE EXCEPTION 'invalid cursor';
    END;
  END IF;

  -- Filter before looking ahead. The private inbox_for function returns all rows.
  FOR notification_row IN
    SELECT n.id, n.type, n.title, n.message, n.booking_id, n.wish_id, n.read_at, n.created_at
    FROM tv.notifications AS n
    WHERE n.user_id = actor_id
      AND (unread_only IS NOT TRUE OR n.read_at IS NULL)
      AND (notification_type_filter IS NULL OR n.type = notification_type_filter)
      AND (
        page_cursor IS NULL
        OR (n.created_at, n.id) < (cursor_created_at, cursor_notification_id)
      )
    ORDER BY n.created_at DESC, n.id DESC
    LIMIT page_limit + 1
  LOOP
    IF cardinality(items) = page_limit THEN
      last_item := items[page_limit];
      next_cursor := (last_item ->> 'createdAt') || '~' || (last_item ->> 'id');
      EXIT;
    END IF;

    -- Reject malformed stored content rather than dropping or rewriting it.
    IF btrim(notification_row.title, whitespace) = '' OR btrim(notification_row.message, whitespace) = '' THEN
      RAISE EXCEPTION 'invalid notification text' USING ERRCODE = '22000';
    END IF;
    -- Zod measures the title in UTF-16 code units.
    IF char_length(regexp_replace(notification_row.title, '[^\u0001-\uFFFF]', 'xx', 'g')) > 150 THEN
      RAISE EXCEPTION 'invalid notification title' USING ERRCODE = '22000';
    END IF;
    IF notification_row.read_at < notification_row.created_at THEN
      RAISE EXCEPTION 'invalid read timestamp' USING ERRCODE = '22000';
    END IF;

    items := array_append(items, jsonb_build_object(
      'id', notification_row.id,
      'type', notification_row.type,
      'title', notification_row.title,
      'message', notification_row.message,
      'bookingId', notification_row.booking_id,
      'wishId', notification_row.wish_id,
      'readAt', to_char(notification_row.read_at, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      'createdAt', to_char(notification_row.created_at, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
    ));
  END LOOP;

  RETURN jsonb_build_object('notifications', items, 'nextCursor', next_cursor);
END;
$$;

CREATE FUNCTION tv.notification_unread_count(actor_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
DECLARE
  unread_count bigint;
BEGIN
  PERFORM tv.require(actor_id IS NOT NULL, 'disabled');
  PERFORM tv.gate(actor_id);

  SELECT count(*) INTO unread_count
  FROM tv.notifications
  WHERE user_id = actor_id AND read_at IS NULL;

  RETURN jsonb_build_object('unreadCount', unread_count::text);
END;
$$;

CREATE FUNCTION tv.mark_notification_read(actor_id uuid, notification_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
DECLARE
  first_read_at timestamptz;
  created_time timestamptz;
BEGIN
  PERFORM tv.require(actor_id IS NOT NULL, 'disabled');
  PERFORM tv.gate(actor_id);

  -- Lock the owned row before deciding whether it needs a timestamp.
  SELECT n.read_at, n.created_at INTO first_read_at, created_time
  FROM tv.notifications AS n
  WHERE n.id = notification_id AND n.user_id = actor_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'notification not found' USING ERRCODE = 'P0002';
  END IF;
  IF first_read_at < created_time THEN
    RAISE EXCEPTION 'invalid read timestamp' USING ERRCODE = '22000';
  END IF;

  IF first_read_at IS NULL THEN
    UPDATE tv.notifications
    SET read_at = greatest(clock_timestamp(), created_at)
    WHERE id = notification_id AND user_id = actor_id AND read_at IS NULL
    RETURNING read_at INTO STRICT first_read_at;
  END IF;

  RETURN jsonb_build_object(
    'id', notification_id,
    'readAt', to_char(first_read_at, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
  );
END;
$$;

CREATE FUNCTION tv.mark_all_notifications_read(actor_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
DECLARE
  updated_count bigint;
BEGIN
  PERFORM tv.require(actor_id IS NOT NULL, 'disabled');
  PERFORM tv.gate(actor_id);

  -- One statement updates only unread rows visible to its snapshot.
  UPDATE tv.notifications
  SET read_at = greatest(clock_timestamp(), created_at)
  WHERE user_id = actor_id AND read_at IS NULL;

  GET DIAGNOSTICS updated_count = ROW_COUNT;
  RETURN jsonb_build_object('updatedCount', updated_count::text);
END;
$$;

REVOKE ALL ON FUNCTION
  tv.notifications_for(uuid, integer, text, boolean, tv.notification_type),
  tv.notification_unread_count(uuid),
  tv.mark_notification_read(uuid, uuid),
  tv.mark_all_notifications_read(uuid)
FROM PUBLIC;

GRANT EXECUTE ON FUNCTION
  tv.notifications_for(uuid, integer, text, boolean, tv.notification_type),
  tv.notification_unread_count(uuid),
  tv.mark_notification_read(uuid, uuid),
  tv.mark_all_notifications_read(uuid)
TO tv_runtime;

