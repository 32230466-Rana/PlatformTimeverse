-- Trust and communication: audit SQL functions, from database/drafts/audit.sql (Tarek, feature/trust-communication @ 2990ecd).
-- Unchanged except the outer BEGIN/COMMIT, which migrate.mjs supplies for every file.
-- Draft only. The backend supplies admin_id from the verified session.
-- Apply as the trusted schema owner after tv_runtime exists.

CREATE FUNCTION tv.audit_logs_for(
  admin_id uuid, filters jsonb, page_limit integer, page_cursor text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
DECLARE
  timestamp_format CONSTANT text := 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"';
  label_pattern CONSTANT text := '^[A-Za-z][A-Za-z0-9_.-]{0,99}$';
  uuid_pattern CONSTANT text :=
    '^([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$';
  -- Unicode controls, format characters and line/paragraph separators, before trimming.
  forbidden_text CONSTANT text :=
    '[\u0001-\u001F\u007F-\u009F\u00AD\u0600-\u0605\u061C\u06DD\u070F\u0890-\u0891\u08E2\u180E'
    || '\u200B-\u200F\u2028-\u202E\u2060-\u2064\u2066-\u206F\uFEFF\uFFF9-\uFFFB'
    || '\U000110BD\U000110CD\U00013430-\U0001343F\U0001BCA0-\U0001BCA3\U0001D173-\U0001D17A'
    || '\U000E0001\U000E0020-\U000E007F]';
  spaces CONSTANT text := U&'\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\202F\205F\3000';
  filter_name text;
  filter_value jsonb;
  value_text text;
  subject_id uuid;
  entity_filter uuid;
  request_filter uuid;
  action_filter text;
  type_filter text;
  outcome_filter tv.audit_outcome;
  search_text text;
  start_time timestamptz;
  end_time timestamptz;
  cursor_time timestamptz;
  cursor_id uuid;
  entry record;
  logs jsonb := '[]';
  last_log jsonb;
  next_cursor text;
BEGIN
  PERFORM tv.require(admin_id IS NOT NULL, 'admin');
  PERFORM tv.gate(admin_id);
  PERFORM tv.require(EXISTS (
    SELECT FROM tv.users WHERE id = admin_id AND role = 'ADMIN'
  ), 'admin');

  PERFORM tv.require(page_limit BETWEEN 1 AND 50, 'invalid filters');
  PERFORM tv.require(jsonb_typeof(filters) = 'object', 'invalid filters');

  FOR filter_name, filter_value IN SELECT * FROM jsonb_each(filters)
  LOOP
    PERFORM tv.require(jsonb_typeof(filter_value) = 'string', 'invalid filters');
    value_text := filters ->> filter_name;

    IF filter_name IN ('actorUserId', 'entityId', 'requestId') THEN
      PERFORM tv.require(value_text COLLATE "C" ~* uuid_pattern, 'invalid filters');
      CASE filter_name
        WHEN 'actorUserId' THEN subject_id := value_text::uuid;
        WHEN 'entityId' THEN entity_filter := value_text::uuid;
        WHEN 'requestId' THEN request_filter := value_text::uuid;
      END CASE;

    ELSIF filter_name IN ('action', 'entityType', 'search') THEN
      PERFORM tv.require(value_text COLLATE "C" !~ forbidden_text, 'invalid filters');
      value_text := btrim(value_text, spaces);
      IF filter_name = 'search' THEN
        -- Supplementary characters count twice in the TypeScript length check.
        PERFORM tv.require(char_length(regexp_replace(value_text, '[^\u0001-\uFFFF]', 'xx', 'g'))
                           BETWEEN 2 AND 100, 'invalid filters');
        search_text := lower(value_text);
      ELSE
        PERFORM tv.require(value_text COLLATE "C" ~ label_pattern, 'invalid filters');
        IF filter_name = 'action' THEN
          action_filter := value_text;
        ELSE
          type_filter := value_text;
        END IF;
      END IF;

    ELSIF filter_name = 'outcome' THEN
      PERFORM tv.require(value_text IN ('SUCCESS', 'FAILURE'), 'invalid filters');
      outcome_filter := value_text::tv.audit_outcome;

    ELSIF filter_name IN ('from', 'to') THEN
      PERFORM tv.require(left(value_text, 4) <> '0000', 'invalid filters');
      PERFORM tv.require(value_text ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9](\.[0-9]{1,6})?Z$',
                         'invalid filters');
      BEGIN
        IF filter_name = 'from' THEN
          start_time := value_text::timestamptz;
        ELSE
          end_time := value_text::timestamptz;
        END IF;
      EXCEPTION WHEN data_exception THEN
        RAISE EXCEPTION 'invalid filters';
      END;
    ELSE
      RAISE EXCEPTION 'invalid filters';
    END IF;
  END LOOP;

  IF start_time >= end_time THEN
    RAISE EXCEPTION 'invalid filters';
  END IF;

  IF page_cursor IS NOT NULL THEN
    PERFORM tv.require(length(page_cursor) = 64 AND substr(page_cursor, 28, 1) = '~', 'invalid cursor');
    PERFORM tv.require(left(page_cursor, 4) <> '0000', 'invalid cursor');
    PERFORM tv.require(right(page_cursor, 36) COLLATE "C" ~* uuid_pattern, 'invalid cursor');
    BEGIN
      cursor_time := left(page_cursor, 27)::timestamptz;
      cursor_id := right(page_cursor, 36)::uuid;
    EXCEPTION WHEN data_exception THEN
      RAISE EXCEPTION 'invalid cursor';
    END;
    PERFORM tv.require(to_char(cursor_time, timestamp_format) = left(page_cursor, 27), 'invalid cursor');
  END IF;

  -- Search only the two public labels. strpos treats % and _ literally.
  FOR entry IN
    SELECT a.id, a.actor_user_id, a.action, a.entity_type, a.entity_id,
           a.request_id, a.outcome, a.created_at
    FROM tv.audit_logs AS a
    WHERE (subject_id IS NULL OR a.actor_user_id = subject_id)
      AND (entity_filter IS NULL OR a.entity_id = entity_filter)
      AND (request_filter IS NULL OR a.request_id = request_filter)
      AND (action_filter IS NULL OR a.action = action_filter)
      AND (type_filter IS NULL OR a.entity_type = type_filter)
      AND (outcome_filter IS NULL OR a.outcome = outcome_filter)
      AND (start_time IS NULL OR a.created_at >= start_time)
      AND (end_time IS NULL OR a.created_at < end_time)
      AND (search_text IS NULL OR strpos(lower(a.action), search_text) > 0
           OR strpos(lower(a.entity_type), search_text) > 0)
      AND (page_cursor IS NULL OR (a.created_at, a.id) < (cursor_time, cursor_id))
    ORDER BY a.created_at DESC, a.id DESC
    LIMIT page_limit + 1
  LOOP
    IF jsonb_array_length(logs) = page_limit THEN
      last_log := logs -> -1;
      next_cursor := (last_log ->> 'createdAt') || '~' || (last_log ->> 'id');
      EXIT;
    END IF;

    -- Fail closed on invalid public metadata, including system events with bad labels.
    IF entry.action COLLATE "C" !~ label_pattern OR entry.entity_type COLLATE "C" !~ label_pattern
       OR entry.created_at < timestamptz '0001-01-01 UTC' OR entry.created_at >= timestamptz '10000-01-01 UTC'
       OR entry.id::text !~ uuid_pattern OR entry.actor_user_id::text !~ uuid_pattern
       OR entry.entity_id::text !~ uuid_pattern OR entry.request_id::text !~ uuid_pattern THEN
      RAISE EXCEPTION 'invalid audit metadata' USING ERRCODE = '22000';
    END IF;

    logs := logs || jsonb_build_object(
      'id', entry.id,
      'actorUserId', entry.actor_user_id,
      'action', entry.action,
      'entityType', entry.entity_type,
      'entityId', entry.entity_id,
      'requestId', entry.request_id,
      'outcome', entry.outcome,
      'createdAt', to_char(entry.created_at, timestamp_format)
    );
  END LOOP;

  -- Log the access after selection, without copying search criteria or payloads.
  PERFORM tv.audit(admin_id, 'AUDIT_LIST', 'audit_logs', NULL);
  RETURN jsonb_build_object('auditLogs', logs, 'nextCursor', next_cursor);
END;
$$;

CREATE FUNCTION tv.audit_log_details(admin_id uuid, audit_log_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
DECLARE
  timestamp_format CONSTANT text := 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"';
  label_pattern CONSTANT text := '^[A-Za-z][A-Za-z0-9_.-]{0,99}$';
  uuid_pattern CONSTANT text :=
    '^([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$';
  entry tv.audit_logs%ROWTYPE;
  old_category text;
  new_category text;
  old_details jsonb;
  new_details jsonb;
  result jsonb;
BEGIN
  PERFORM tv.require(admin_id IS NOT NULL, 'admin');
  PERFORM tv.gate(admin_id);
  PERFORM tv.require(EXISTS (
    SELECT FROM tv.users WHERE id = admin_id AND role = 'ADMIN'
  ), 'admin');

  SELECT * INTO entry FROM tv.audit_logs WHERE id = audit_log_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'audit log not found' USING ERRCODE = 'P0002';
  END IF;

  -- Fail closed on invalid public metadata, including system events with bad labels.
  IF entry.action COLLATE "C" !~ label_pattern OR entry.entity_type COLLATE "C" !~ label_pattern
     OR entry.created_at < timestamptz '0001-01-01 UTC' OR entry.created_at >= timestamptz '10000-01-01 UTC'
     OR entry.id::text !~ uuid_pattern OR entry.actor_user_id::text !~ uuid_pattern
     OR entry.entity_id::text !~ uuid_pattern OR entry.request_id::text !~ uuid_pattern THEN
    RAISE EXCEPTION 'invalid audit metadata' USING ERRCODE = '22000';
  END IF;

  -- Accept only the exact pair emitted by category_guard. Otherwise redact both.
  IF entry.action = 'RECLASSIFY' AND entry.entity_type = 'services'
     AND entry.outcome = 'SUCCESS' AND entry.entity_id IS NOT NULL THEN
    old_category := entry.old_values ->> 'category';
    new_category := entry.new_values ->> 'category';
    IF old_category COLLATE "C" ~ uuid_pattern AND new_category COLLATE "C" ~ uuid_pattern
       AND old_category <> new_category
       AND entry.old_values = jsonb_build_object('category', old_category)
       AND entry.new_values = jsonb_build_object('category', new_category) THEN
      old_details := jsonb_build_object('category', old_category);
      new_details := jsonb_build_object('category', new_category);
    END IF;
  END IF;

  result := jsonb_build_object(
    'id', entry.id,
    'actorUserId', entry.actor_user_id,
    'action', entry.action,
    'entityType', entry.entity_type,
    'entityId', entry.entity_id,
    'requestId', entry.request_id,
    'outcome', entry.outcome,
    'createdAt', to_char(entry.created_at, timestamp_format),
    'oldValues', old_details,
    'newValues', new_details
  );
  PERFORM tv.audit(admin_id, 'AUDIT_DETAIL', 'audit_logs', audit_log_id);
  RETURN result;
END;
$$;

REVOKE ALL ON FUNCTION
  tv.audit_logs_for(uuid, jsonb, integer, text),
  tv.audit_log_details(uuid, uuid)
FROM PUBLIC;

GRANT EXECUTE ON FUNCTION
  tv.audit_logs_for(uuid, jsonb, integer, text),
  tv.audit_log_details(uuid, uuid)
TO tv_runtime;

