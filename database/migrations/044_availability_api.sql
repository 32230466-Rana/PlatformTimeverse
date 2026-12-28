-- Provider availability through the API, and the one grant that lets the API register users.
--
-- tv.book (009) already refuses a booking unless an availability_slots row covers the whole
-- session, but nothing could create those rows except the owner role. These wrappers let a
-- signed-in provider publish, list and withdraw their own slots, and let anyone read a provider's
-- future slots so a consumer can pick a time that will be accepted.
--
-- register_user (009) was never granted to tv_runtime, so POST /api/auth/register failed on every
-- installation. The function itself is unchanged.

CREATE FUNCTION tv.add_availability(u uuid, s timestamptz, e timestamptz)
RETURNS TABLE (id uuid, provider_id uuid, start_at timestamptz, end_at timestamptz, created_at timestamptz)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET TimeZone = 'UTC'
AS $$
BEGIN
    PERFORM gate(u);
    PERFORM require(s IS NOT NULL AND e IS NOT NULL AND e > s, 'range');
    PERFORM require(e > clock_timestamp(), 'past');
    PERFORM require(e - s <= interval '366 days', 'range');
    -- A new slot may touch an existing one but not overlap it (exclusion constraint no_slot_overlap).
    PERFORM require(NOT EXISTS (
        SELECT FROM availability_slots AS a
        WHERE a.provider_id = u AND a.start_at < e AND a.end_at > s
    ), 'overlap');
    RETURN QUERY
    INSERT INTO availability_slots AS a (provider_id, start_at, end_at)
    VALUES (u, s, e)
    RETURNING a.id, a.provider_id, a.start_at, a.end_at, a.created_at;
END;
$$;

-- A slot that no active booking still needs can be withdrawn by its provider.
CREATE FUNCTION tv.remove_availability(u uuid, slot uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET TimeZone = 'UTC'
AS $$
DECLARE a availability_slots;
BEGIN
    PERFORM gate(u);
    SELECT * INTO a FROM availability_slots WHERE id = slot AND provider_id = u FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'slot';
    END IF;
    PERFORM require(NOT EXISTS (
        SELECT FROM bookings AS b
        WHERE b.provider_id = u AND b.start_at < a.end_at AND b.end_at > a.start_at
          AND b.status IN ('REQUESTED', 'CONFIRMED')
    ), 'booked');
    DELETE FROM availability_slots WHERE id = slot;
END;
$$;

-- Future slots of one provider: their own full list, or what a consumer sees before booking.
CREATE FUNCTION tv.availability_for(p uuid)
RETURNS TABLE (id uuid, provider_id uuid, start_at timestamptz, end_at timestamptz, created_at timestamptz)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET TimeZone = 'UTC'
AS $$
    SELECT a.id, a.provider_id, a.start_at, a.end_at, a.created_at
    FROM availability_slots AS a
    JOIN users AS usr ON usr.id = a.provider_id AND usr.is_active
    WHERE a.provider_id = p AND a.end_at > clock_timestamp()
    ORDER BY a.start_at
    LIMIT 200;
$$;

REVOKE ALL ON FUNCTION
  tv.add_availability(uuid, timestamptz, timestamptz),
  tv.remove_availability(uuid, uuid),
  tv.availability_for(uuid)
FROM PUBLIC;

GRANT EXECUTE ON FUNCTION
  tv.add_availability(uuid, timestamptz, timestamptz),
  tv.remove_availability(uuid, uuid),
  tv.availability_for(uuid),
  tv.register_user(text, text, text, text, text)
TO tv_runtime;
