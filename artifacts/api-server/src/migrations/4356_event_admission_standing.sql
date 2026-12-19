-- Serialize a new seat or queue entry with RSVP closure and bans using 4337's
-- event lock. Existing Going receipts, withdrawals and unrelated history stand.
-- Rollback after draining admission and role changes: scripts/rollback/4356_event_admission_standing.sql.
BEGIN;

CREATE FUNCTION public.event_guard_standing() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $fn$
DECLARE closed boolean;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'Admission requires READ COMMITTED' USING ERRCODE='invalid_transaction_state';
  END IF;
  IF TG_TABLE_NAME = 'event_roles' THEN
    -- Before the role row is written or locked: the ban waits for (or blocks) admissions.
    PERFORM 1 FROM public.events WHERE id=NEW.event_id FOR NO KEY UPDATE;
    RETURN NEW;
  END IF;
  IF TG_TABLE_NAME = 'event_rsvps' THEN
    -- An unchanged Going row is not a new admission (mirrors event_guard_seat).
    IF TG_OP='UPDATE' AND OLD.status='going' AND (OLD.event_id,OLD.user_id)=(NEW.event_id,NEW.user_id) THEN
      RETURN NEW;
    END IF;
  ELSIF TG_OP='UPDATE' AND NEW.offer_expires_at IS NULL THEN
    -- Withdrawing an offer admits nobody.
    RETURN NEW;
  END IF;
  -- Already held by event_admission_seat / event_admission_offer in this transaction;
  -- NOWAIT as there: a plain UPDATE already owns a child lock, never wait in reverse order.
  SELECT rsvp_closed INTO closed FROM public.events WHERE id=NEW.event_id FOR NO KEY UPDATE NOWAIT;
  IF closed IS TRUE THEN
    RAISE EXCEPTION 'RSVPs closed' USING ERRCODE='P4356';
  END IF;
  IF EXISTS (SELECT FROM public.event_roles
             WHERE event_id=NEW.event_id AND user_id=NEW.user_id AND role='banned') THEN
    RAISE EXCEPTION 'Banned from event' USING ERRCODE='P4339';
  END IF;
  RETURN NEW;
END
$fn$;

CREATE TRIGGER event_standing_guard BEFORE INSERT OR UPDATE OF role,event_id,user_id ON public.event_roles
  FOR EACH ROW WHEN (NEW.role='banned') EXECUTE FUNCTION public.event_guard_standing();
CREATE TRIGGER event_standing_guard AFTER INSERT OR UPDATE OF status,event_id,user_id ON public.event_rsvps
  FOR EACH ROW WHEN (NEW.status='going') EXECUTE FUNCTION public.event_guard_standing();
CREATE TRIGGER event_standing_guard AFTER INSERT OR UPDATE OF offer_expires_at,event_id,user_id ON public.event_waitlist
  FOR EACH ROW EXECUTE FUNCTION public.event_guard_standing();

REVOKE ALL ON FUNCTION public.event_guard_standing() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.event_guard_standing() TO service_role;
COMMIT;
