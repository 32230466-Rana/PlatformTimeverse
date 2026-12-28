-- Trust and communication: chat SQL functions, from database/drafts/chat.sql (Tarek, feature/trust-communication @ 2990ecd).
-- Unchanged except the outer BEGIN/COMMIT, which migrate.mjs supplies for every file.
-- Draft for the trusted owner. Only the seven entry points accept session actors.

-- Private helpers run with the calling wrapper's permissions.
CREATE FUNCTION tv.chat_boundary(page_limit integer, page_cursor text,
  OUT boundary_time timestamptz, OUT boundary_id uuid)
LANGUAGE plpgsql AS $$
DECLARE
  id_text text;
BEGIN
  IF page_limit IS NULL OR page_limit NOT BETWEEN 1 AND 50 THEN
    RAISE EXCEPTION 'invalid limit' USING ERRCODE = '22023';
  END IF;
  IF page_cursor IS NULL THEN
    boundary_time := 'infinity';
    RETURN;
  END IF;

  IF length(page_cursor) <> 64 OR substr(page_cursor, 28, 1) <> '~' THEN
    RAISE EXCEPTION 'invalid cursor';
  END IF;
  id_text := lower(right(page_cursor, 36));
  IF id_text NOT IN ('00000000-0000-0000-0000-000000000000', 'ffffffff-ffff-ffff-ffff-ffffffffffff')
     AND id_text !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN
    RAISE EXCEPTION 'invalid cursor';
  END IF;

  boundary_id := id_text::uuid;
  IF left(page_cursor, 27) !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{6}Z$' THEN
    RAISE EXCEPTION 'invalid cursor';
  END IF;
  boundary_time := left(page_cursor, 27)::timestamptz;
  IF to_char(boundary_time, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') <> left(page_cursor, 27) THEN
    RAISE EXCEPTION 'invalid cursor';
  END IF;
EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow THEN
  RAISE EXCEPTION 'invalid cursor';
END $$;

CREATE FUNCTION tv.chat_message_json(msg tv.messages) RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE
  whitespace CONSTANT text := U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF';
BEGIN
  -- JavaScript counts supplementary characters as two UTF-16 units.
  IF btrim(msg.content, whitespace) = '' OR length(msg.content) > 4000
     OR length(msg.content) + regexp_count(msg.content, '[\U00010000-\U0010FFFF]') > 4000 THEN
    RAISE EXCEPTION 'invalid message' USING ERRCODE = '22023';
  END IF;
  RETURN jsonb_build_object(
    'id', msg.id, 'conversationId', msg.conversation_id, 'senderId', msg.sender_id,
    'content', msg.content,
    'createdAt', to_char(msg.created_at, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'readAt', to_char(msg.read_at, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'));
END $$;

CREATE FUNCTION tv.chat_history(actor_id uuid, thread_id uuid, page_limit integer, page_cursor text)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  boundary record;
  msg tv.messages;
  items jsonb[] := ARRAY[]::jsonb[];
  next_cursor text;
BEGIN
  SELECT * INTO boundary FROM tv.chat_boundary(page_limit, page_cursor);
  -- One call per page, including empty pages, so investigations are audited once.
  FOR msg IN
    SELECT * FROM tv.chat(actor_id, thread_id, NULL, boundary.boundary_time, boundary.boundary_id)
    ORDER BY created_at DESC, id DESC LIMIT page_limit
  LOOP
    items := array_append(items, tv.chat_message_json(msg));
    -- tv.chat caps results at 50. Probe for an older row without another audit.
    IF cardinality(items) = page_limit AND EXISTS (
      SELECT FROM tv.messages WHERE conversation_id = thread_id
        AND (created_at, id) < (msg.created_at, msg.id)
    ) THEN
      next_cursor := (items[page_limit] ->> 'createdAt') || '~' || msg.id;
    END IF;
  END LOOP;
  RETURN jsonb_build_object('messages', items, 'nextCursor', next_cursor);
END $$;

CREATE FUNCTION tv.conversation_details(actor_id uuid, thread_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
DECLARE
  thread tv.conversations;
  unread_count bigint;
BEGIN
  PERFORM tv.require(actor_id IS NOT NULL, 'disabled');
  PERFORM tv.gate(actor_id);
  SELECT c.* INTO STRICT thread
  FROM tv.conversations c JOIN tv.bookings b ON b.id = c.booking_id
  WHERE c.id = thread_id AND actor_id IN (b.provider_id, b.consumer_id);

  SELECT count(*) INTO unread_count FROM tv.messages
  WHERE conversation_id = thread_id AND sender_id <> actor_id AND read_at IS NULL;

  RETURN jsonb_build_object(
    'id', thread.id, 'bookingId', thread.booking_id, 'unreadCount', unread_count,
    'createdAt', to_char(thread.created_at, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'closedAt', to_char(thread.closed_at, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'));
END $$;

CREATE FUNCTION tv.conversation_for_booking(actor_id uuid, booking uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
DECLARE
  thread_id uuid;
BEGIN
  PERFORM tv.require(actor_id IS NOT NULL, 'disabled');
  PERFORM tv.gate(actor_id);
  SELECT id INTO STRICT thread_id FROM tv.conversations WHERE booking_id = booking;
  RETURN tv.conversation_details(actor_id, thread_id);
END $$;

CREATE FUNCTION tv.conversations_for(actor_id uuid, page_limit integer, page_cursor text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
DECLARE
  boundary record;
  thread tv.conversations;
  items jsonb[] := ARRAY[]::jsonb[];
  next_cursor text;
BEGIN
  PERFORM tv.require(actor_id IS NOT NULL, 'disabled');
  PERFORM tv.gate(actor_id);
  SELECT * INTO boundary FROM tv.chat_boundary(page_limit, page_cursor);
  FOR thread IN
    SELECT c.* FROM tv.conversations c JOIN tv.bookings b ON b.id = c.booking_id
    WHERE actor_id IN (b.provider_id, b.consumer_id)
      AND (c.created_at, c.id) < (boundary.boundary_time, boundary.boundary_id)
    ORDER BY c.created_at DESC, c.id DESC LIMIT page_limit + 1
  LOOP
    IF cardinality(items) = page_limit THEN
      next_cursor := (items[page_limit] ->> 'createdAt') || '~' || (items[page_limit] ->> 'id');
      EXIT;
    END IF;
    items := array_append(items, tv.conversation_details(actor_id, thread.id));
  END LOOP;
  RETURN jsonb_build_object('conversations', items, 'nextCursor', next_cursor);
END $$;

CREATE FUNCTION tv.messages_for(actor_id uuid, thread_id uuid, page_limit integer, page_cursor text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
BEGIN
  PERFORM tv.require(actor_id IS NOT NULL, 'disabled');
  PERFORM tv.gate(actor_id);
  -- Never allow tv.chat's administrator fallback on participant routes.
  PERFORM 1 FROM tv.conversations c JOIN tv.bookings b ON b.id = c.booking_id
  WHERE c.id = thread_id AND actor_id IN (b.provider_id, b.consumer_id) FOR UPDATE;
  PERFORM tv.require(FOUND, 'private');
  RETURN tv.chat_history(actor_id, thread_id, page_limit, page_cursor);
END $$;

CREATE FUNCTION tv.dispute_messages(actor_id uuid, booking uuid, page_limit integer, page_cursor text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
DECLARE
  thread_id uuid;
BEGIN
  PERFORM tv.require(actor_id IS NOT NULL, 'disabled');
  PERFORM tv.gate(actor_id);
  PERFORM 1 FROM tv.users WHERE id = actor_id AND role = 'ADMIN';
  PERFORM tv.require(FOUND, 'admin');

  SELECT c.id INTO STRICT thread_id
  FROM tv.conversations c JOIN tv.bookings b ON b.id = c.booking_id
  WHERE b.id = booking AND b.status = 'DISPUTED'
    AND actor_id NOT IN (b.provider_id, b.consumer_id)
  FOR UPDATE;

  RETURN tv.chat_history(actor_id, thread_id, page_limit, page_cursor)
    || jsonb_build_object('bookingId', booking, 'conversationId', thread_id);
END $$;

CREATE FUNCTION tv.send_message(actor_id uuid, thread_id uuid, body text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
DECLARE
  closed_time timestamptz;
  inserted tv.messages;
BEGIN
  PERFORM tv.require(actor_id IS NOT NULL, 'disabled');
  PERFORM tv.gate(actor_id);
  -- tv.chat returns history, so use its locking and send rules with RETURNING.
  SELECT c.closed_at INTO STRICT closed_time
  FROM tv.conversations c JOIN tv.bookings b ON b.id = c.booking_id
  WHERE c.id = thread_id AND actor_id IN (b.provider_id, b.consumer_id) FOR UPDATE;
  PERFORM tv.require(closed_time IS NULL, 'closed');

  IF body IS NULL OR length(body) NOT BETWEEN 1 AND 4000 THEN
    RAISE EXCEPTION 'invalid message' USING ERRCODE = '22023';
  END IF;
  INSERT INTO tv.messages(conversation_id, sender_id, content)
  VALUES (thread_id, actor_id, body) RETURNING * INTO inserted;
  -- Any validation failure rolls back the insert.
  RETURN tv.chat_message_json(inserted);
END $$;

CREATE FUNCTION tv.mark_messages_read(actor_id uuid, thread_id uuid, through_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
DECLARE
  other_participant uuid;
  through_time timestamptz;
  updated_count bigint;
BEGIN
  PERFORM tv.require(actor_id IS NOT NULL, 'disabled');
  PERFORM tv.gate(actor_id);
  SELECT CASE WHEN actor_id = b.provider_id THEN b.consumer_id ELSE b.provider_id END
  INTO STRICT other_participant
  FROM tv.conversations c JOIN tv.bookings b ON b.id = c.booking_id
  WHERE c.id = thread_id AND actor_id IN (b.provider_id, b.consumer_id) FOR UPDATE;

  SELECT created_at INTO STRICT through_time FROM tv.messages
  WHERE conversation_id = thread_id AND id = through_id;

  UPDATE tv.messages SET read_at = clock_timestamp()
  WHERE conversation_id = thread_id AND sender_id = other_participant
    AND read_at IS NULL AND (created_at, id) <= (through_time, through_id);
  GET DIAGNOSTICS updated_count = ROW_COUNT;

  RETURN jsonb_build_object('conversationId', thread_id, 'throughMessageId', through_id,
                            'updatedCount', updated_count);
END $$;

REVOKE ALL ON FUNCTION
  tv.chat_boundary(integer, text),
  tv.chat_message_json(tv.messages),
  tv.chat_history(uuid, uuid, integer, text),
  tv.conversation_details(uuid, uuid),
  tv.conversation_for_booking(uuid, uuid),
  tv.conversations_for(uuid, integer, text),
  tv.messages_for(uuid, uuid, integer, text),
  tv.dispute_messages(uuid, uuid, integer, text),
  tv.send_message(uuid, uuid, text),
  tv.mark_messages_read(uuid, uuid, uuid)
FROM PUBLIC, tv_runtime;

GRANT EXECUTE ON FUNCTION
  tv.conversation_details(uuid, uuid),
  tv.conversation_for_booking(uuid, uuid),
  tv.conversations_for(uuid, integer, text),
  tv.messages_for(uuid, uuid, integer, text),
  tv.dispute_messages(uuid, uuid, integer, text),
  tv.send_message(uuid, uuid, text),
  tv.mark_messages_read(uuid, uuid, uuid)
TO tv_runtime;

