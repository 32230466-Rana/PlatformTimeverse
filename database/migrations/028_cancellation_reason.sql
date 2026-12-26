-- TV-31: save the cancellation reason in the booking status history.
--
-- The reason column already exists in booking_status_history, but history() never filled it.
-- Two changes, neither touching an applied migration or a function signature:
--   1. history() is replaced with the SAME signature. The only difference is that a new
--      CANCELLED row takes its reason from the transaction-local setting tv.reason.
--      CREATE OR REPLACE resets function attributes, so SECURITY DEFINER, search_path and
--      timezone are stated again (009 set them in a loop for every function).
--   2. cancel_booking(u, k, reason) is the new API entry point for cancelling with a reason.
--      act_on_booking cannot take a third argument without changing its signature, so this is
--      a separate wrapper. It stores the reason in tv.reason, calls act(..., 'cancel') (so every
--      rule, lock and ledger entry is still act's) and clears the setting.
--
-- The reason is optional, trimmed, and at most 500 characters. tv.reason lives only inside the
-- transaction, so a later status change in the same transaction cannot pick it up.
--
-- Adds ONE function (functions: 43 locally after 019).

SET search_path = tv, pg_catalog, public;

CREATE OR REPLACE FUNCTION history() RETURNS trigger LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
BEGIN
 IF OLD.status=NEW.status THEN RETURN NEW; END IF;
 PERFORM require(CASE OLD.status WHEN 'REQUESTED' THEN NEW.status IN ('CONFIRMED','EXPIRED','REJECTED','CANCELLED')
 WHEN 'CONFIRMED' THEN NEW.status IN ('AWAITING_COMPLETION','CANCELLED')
 WHEN 'AWAITING_COMPLETION' THEN NEW.status IN ('UNDER_REVIEW','DISPUTED','COMPLETED')
 WHEN 'DISPUTED' THEN NEW.status='COMPLETED' WHEN 'UNDER_REVIEW' THEN NEW.status='COMPLETED'
 ELSE TG_OP='INSERT' AND NEW.status='REQUESTED' END,'transition');
 IF NEW.status='CONFIRMED' THEN INSERT INTO conversations(booking_id) VALUES(NEW.id);
 ELSIF NEW.status IN ('COMPLETED','CANCELLED','REJECTED','EXPIRED') THEN UPDATE conversations SET closed_at=clock_timestamp() WHERE booking_id=NEW.id AND closed_at IS NULL; END IF;
 INSERT INTO booking_status_history(booking_id,old_status,new_status,changed_by,reason)
 VALUES(NEW.id,OLD.status,NEW.status,nullif(current_setting('tv.actor',true),'')::uuid,
 CASE WHEN NEW.status='CANCELLED' THEN nullif(current_setting('tv.reason',true),'') END);
 RETURN NEW;
END $$;

CREATE FUNCTION cancel_booking(u uuid, k uuid, reason text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
DECLARE why text := nullif(btrim(reason), '');
BEGIN
    PERFORM require(u IS NOT NULL, 'unauthorized');
    PERFORM require(why IS NULL OR char_length(why) <= 500, 'reason');
    PERFORM set_config('tv.reason', coalesce(why, ''), true);
    PERFORM act(u, k, 'cancel');
    PERFORM set_config('tv.reason', '', true);
END;
$$;

REVOKE ALL ON FUNCTION cancel_booking(uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION cancel_booking(uuid, uuid, text) TO tv_runtime;
