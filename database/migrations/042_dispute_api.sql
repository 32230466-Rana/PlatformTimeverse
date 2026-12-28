-- Trust and communication: disputes SQL functions, from database/drafts/disputes.sql (Tarek, feature/trust-communication @ 2990ecd).
-- Unchanged except the outer BEGIN/COMMIT, which migrate.mjs supplies for every file.
-- Draft for the trusted owner. Only the seven entry points accept session actors.

-- Private helpers run with the calling wrapper's permissions.
CREATE FUNCTION tv.dispute_boundary(page_limit integer, page_cursor text,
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

CREATE FUNCTION tv.dispute_actor(actor_id uuid, admin_required boolean)
RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE
  is_admin boolean;
BEGIN
  PERFORM tv.require(actor_id IS NOT NULL, 'disabled');
  PERFORM tv.gate(actor_id);
  SELECT role = 'ADMIN' INTO STRICT is_admin FROM tv.users WHERE id = actor_id;
  PERFORM tv.require(NOT admin_required OR is_admin, 'admin');
  RETURN is_admin;
END $$;

CREATE FUNCTION tv.dispute_text(body text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  whitespace CONSTANT text := U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF';
BEGIN
  body := btrim(body, whitespace);
  -- Supplementary characters occupy two JavaScript UTF-16 units.
  IF body IS NULL OR length(body) NOT BETWEEN 1 AND 5000
     OR length(body) + regexp_count(body, '[\U00010000-\U0010FFFF]') > 5000 THEN
    RAISE EXCEPTION 'invalid dispute text' USING ERRCODE = '22023';
  END IF;
  RETURN body;
END $$;

CREATE FUNCTION tv.dispute_time(ts timestamptz) RETURNS text LANGUAGE sql AS $$
  SELECT to_char(ts, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
$$;

CREATE FUNCTION tv.dispute_report_json(r tv.reports) RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN
  PERFORM tv.require(r.description = tv.dispute_text(r.description)
    AND r.created_at <= r.updated_at
    AND (r.status = 'RESOLVED') = (r.resolved_at IS NOT NULL)
    AND (r.resolved_at IS NULL OR r.resolved_at BETWEEN r.created_at AND r.updated_at),
    'inconsistent report');
  RETURN jsonb_build_object(
    'id', r.id, 'bookingId', r.booking_id, 'reporterId', r.reporter_id,
    'reason', r.reason, 'description', r.description, 'status', r.status,
    'createdAt', tv.dispute_time(r.created_at), 'updatedAt', tv.dispute_time(r.updated_at),
    'resolvedAt', tv.dispute_time(r.resolved_at));
END $$;

CREATE FUNCTION tv.dispute_booking_json(b tv.bookings) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('bookingId', b.id, 'status', b.status,
    'createdAt', tv.dispute_time(b.created_at), 'costMinutes', b.cost_minutes::text)
$$;

CREATE FUNCTION tv.dispute_summary(d tv.dispute_resolutions) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('id', d.id, 'bookingId', d.booking_id,
    'providerCreditMinutes', d.provider_credit_minutes::text,
    'consumerRefundMinutes', d.consumer_refund_minutes::text,
    'serviceOccurred', d.service_occurred, 'createdAt', tv.dispute_time(d.created_at))
$$;

CREATE FUNCTION tv.submit_report(actor_id uuid, booking uuid, reason_code tv.report_reason, body text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
DECLARE
  r tv.reports;
BEGIN
  PERFORM tv.dispute_actor(actor_id, false);
  PERFORM 1 FROM tv.bookings WHERE id = booking
    AND actor_id IN (provider_id, consumer_id) FOR UPDATE;
  IF NOT FOUND THEN RAISE NO_DATA_FOUND; END IF;
  PERFORM tv.act(actor_id, booking, 'report', tv.dispute_text(body), NULL, NULL, reason_code);
  SELECT * INTO STRICT r FROM tv.reports WHERE booking_id = booking AND reporter_id = actor_id;
  PERFORM tv.audit(actor_id, 'REPORT', 'reports', r.id);
  RETURN tv.dispute_report_json(r);
END $$;

CREATE FUNCTION tv.reports_for(actor_id uuid, wanted tv.report_status, page_limit integer, page_cursor text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
DECLARE
  boundary record;
  entry tv.reports;
  items jsonb[] := ARRAY[]::jsonb[];
  next_cursor text;
BEGIN
  PERFORM tv.dispute_actor(actor_id, false);
  SELECT * INTO boundary FROM tv.dispute_boundary(page_limit, page_cursor);
  FOR entry IN
    SELECT * FROM tv.reports
    WHERE reporter_id = actor_id
      AND (wanted IS NULL OR status = wanted)
      AND (created_at, id) < (boundary.boundary_time, boundary.boundary_id)
    ORDER BY created_at DESC, id DESC LIMIT page_limit + 1
  LOOP
    IF cardinality(items) = page_limit THEN
      next_cursor := (items[page_limit] ->> 'createdAt') || '~' || (items[page_limit] ->> 'id');
      EXIT;
    END IF;
    items := array_append(items, tv.dispute_report_json(entry));
  END LOOP;
  RETURN jsonb_build_object('reports', items, 'nextCursor', next_cursor);
END $$;

CREATE FUNCTION tv.dispute_queue(actor_id uuid, wanted tv.booking_status, page_limit integer, page_cursor text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
DECLARE
  boundary record;
  entry tv.bookings;
  items jsonb[] := ARRAY[]::jsonb[];
  next_cursor text;
BEGIN
  PERFORM tv.dispute_actor(actor_id, true);
  IF wanted NOT IN ('DISPUTED', 'UNDER_REVIEW') THEN
    RAISE EXCEPTION 'invalid status' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO boundary FROM tv.dispute_boundary(page_limit, page_cursor);
  FOR entry IN
    SELECT * FROM tv.bookings
    WHERE actor_id NOT IN (provider_id, consumer_id)
      AND status IN ('DISPUTED', 'UNDER_REVIEW')
      AND (wanted IS NULL OR status = wanted)
      AND (created_at, id) < (boundary.boundary_time, boundary.boundary_id)
    ORDER BY created_at DESC, id DESC LIMIT page_limit + 1
  LOOP
    IF cardinality(items) = page_limit THEN
      next_cursor := (items[page_limit] ->> 'createdAt') || '~' || (items[page_limit] ->> 'bookingId');
      EXIT;
    END IF;
    items := array_append(items, tv.dispute_booking_json(entry));
  END LOOP;
  PERFORM tv.audit(actor_id, 'DISPUTE_QUEUE', 'bookings', NULL);
  RETURN jsonb_build_object('disputes', items, 'nextCursor', next_cursor);
END $$;

CREATE FUNCTION tv.report_details(actor_id uuid, report uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
DECLARE
  r tv.reports;
  is_admin boolean;
BEGIN
  is_admin := tv.dispute_actor(actor_id, false);
  SELECT p.* INTO STRICT r FROM tv.reports p JOIN tv.bookings b ON b.id = p.booking_id
  WHERE p.id = report AND (p.reporter_id = actor_id
    OR (is_admin AND actor_id NOT IN (b.provider_id, b.consumer_id)));
  IF r.reporter_id <> actor_id THEN
    PERFORM tv.audit(actor_id, 'INVESTIGATE', 'reports', r.id);
  END IF;
  RETURN tv.dispute_report_json(r);
END $$;

CREATE FUNCTION tv.dispute_details(actor_id uuid, booking uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
DECLARE
  b tv.bookings;
  r tv.reports;
  items jsonb[] := ARRAY[]::jsonb[];
BEGIN
  PERFORM tv.dispute_actor(actor_id, true);
  SELECT * INTO STRICT b FROM tv.bookings WHERE id = booking
    AND status IN ('DISPUTED', 'UNDER_REVIEW')
    AND actor_id NOT IN (provider_id, consumer_id) FOR SHARE;
  -- The unique booking/reporter constraint allows at most one per participant.
  FOR r IN SELECT * FROM tv.reports WHERE booking_id = booking ORDER BY created_at, id LOOP
    PERFORM tv.require(r.reporter_id IN (b.provider_id, b.consumer_id)
      AND r.created_at >= b.created_at AND r.status IN ('OPEN', 'UNDER_REVIEW'),
      'inconsistent report');
    items := array_append(items, tv.dispute_report_json(r));
  END LOOP;
  PERFORM tv.require(b.status = 'UNDER_REVIEW' OR cardinality(items) > 0, 'missing reports');
  PERFORM tv.audit(actor_id, 'INVESTIGATE', 'bookings', booking);
  RETURN tv.dispute_booking_json(b) || jsonb_build_object(
    'providerId', b.provider_id, 'consumerId', b.consumer_id, 'reports', items);

END $$;

CREATE FUNCTION tv.resolve_dispute(actor_id uuid, booking uuid, award bigint, occurred boolean, notes text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
DECLARE
  b tv.bookings;
  d tv.dispute_resolutions;
BEGIN
  PERFORM tv.dispute_actor(actor_id, true);
  SELECT * INTO STRICT b FROM tv.bookings WHERE id = booking FOR UPDATE;
  PERFORM tv.require(actor_id NOT IN (b.provider_id, b.consumer_id), 'unauthorized');
  PERFORM tv.require(b.status IN ('DISPUTED', 'UNDER_REVIEW') AND occurred IS NOT NULL,
    'resolution');
  PERFORM 1 FROM tv.credit_reservations WHERE booking_id = booking
    AND amount_minutes = b.cost_minutes AND status = 'FROZEN' AND settled_at IS NULL FOR UPDATE;
  PERFORM tv.require(FOUND, 'no hold');

  -- act checks the award, settles the locked hold and audits the decision.
  PERFORM tv.act(actor_id, booking, 'resolve', tv.dispute_text(notes), award, occurred);
  SELECT * INTO STRICT d FROM tv.dispute_resolutions WHERE booking_id = booking;
  RETURN tv.dispute_summary(d) || jsonb_build_object(
    'resolvedBy', d.resolved_by, 'resolutionNotes', d.resolution_notes);
END $$;

CREATE FUNCTION tv.resolution_for(actor_id uuid, booking uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
DECLARE
  d tv.dispute_resolutions;
  is_admin boolean;
BEGIN
  is_admin := tv.dispute_actor(actor_id, false);
  SELECT decision.* INTO STRICT d FROM tv.dispute_resolutions decision
  JOIN tv.bookings b ON b.id = decision.booking_id
  WHERE b.id = booking AND (is_admin OR actor_id IN (b.provider_id, b.consumer_id));
  PERFORM tv.audit(actor_id, 'RESOLUTION_READ', 'dispute_resolutions', d.id);
  RETURN tv.dispute_summary(d);
END $$;

REVOKE ALL ON FUNCTION
  tv.dispute_boundary(integer, text),
  tv.dispute_actor(uuid, boolean),
  tv.dispute_text(text),
  tv.dispute_time(timestamptz),
  tv.dispute_report_json(tv.reports),
  tv.dispute_booking_json(tv.bookings),
  tv.dispute_summary(tv.dispute_resolutions),
  tv.submit_report(uuid, uuid, tv.report_reason, text),
  tv.reports_for(uuid, tv.report_status, integer, text),
  tv.dispute_queue(uuid, tv.booking_status, integer, text),
  tv.report_details(uuid, uuid),
  tv.dispute_details(uuid, uuid),
  tv.resolve_dispute(uuid, uuid, bigint, boolean, text),
  tv.resolution_for(uuid, uuid)
FROM PUBLIC, tv_runtime;

GRANT EXECUTE ON FUNCTION
  tv.submit_report(uuid, uuid, tv.report_reason, text),
  tv.reports_for(uuid, tv.report_status, integer, text),
  tv.dispute_queue(uuid, tv.booking_status, integer, text),
  tv.report_details(uuid, uuid),
  tv.dispute_details(uuid, uuid),
  tv.resolve_dispute(uuid, uuid, bigint, boolean, text),
  tv.resolution_for(uuid, uuid)
TO tv_runtime;

