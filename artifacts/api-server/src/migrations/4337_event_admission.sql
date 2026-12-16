-- Extend 3906's lock to all writers of Going RSVPs and live offers.
-- No row rewrite, new client grants or new externally callable operations.
-- Rollback in one transaction (drain admissions first, retain receipts):
-- DROP TRIGGER event_admission_lock ON public.event_rsvps;
-- DROP TRIGGER event_admission_seat ON public.event_rsvps;
-- DROP TRIGGER event_admission_offer ON public.event_waitlist;
-- DROP TRIGGER event_admission_attendance ON public.event_attendee_states;
-- DROP FUNCTION public.event_guard_seat(), public.event_guard_attendance();
-- DELETE FROM public.schema_migration_ledger WHERE filename='4337_event_admission.sql';
BEGIN;

CREATE FUNCTION public.event_guard_seat() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $fn$
DECLARE
  cap integer;
  phase public.event_state;
  expiry timestamptz;
  t timestamptz;
  offer boolean := TG_TABLE_NAME = 'event_waitlist';
  occupied bigint;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'Admission requires READ COMMITTED' USING ERRCODE='invalid_transaction_state';
  END IF;
  -- Take 3906's event lock before an upsert can lock a conflicting RSVP.
  -- Only the AFTER trigger consumes a queue place, never a skipped insert.
  IF TG_WHEN = 'BEFORE' THEN
    PERFORM 1 FROM public.events WHERE id=NEW.event_id FOR NO KEY UPDATE;
    RETURN NEW;
  END IF;
  IF offer AND TG_OP='UPDATE' THEN
    IF NEW.offer_expires_at IS NULL THEN RETURN NEW; END IF;
  END IF;
  IF NOT offer AND TG_OP='UPDATE' THEN
    IF OLD.status='going' AND (OLD.event_id,OLD.user_id)=(NEW.event_id,NEW.user_id) THEN
      RETURN NEW;
    END IF;
  END IF;
  -- A plain UPDATE already owns a child lock. Never wait in reverse order.
  SELECT state,max_attendees INTO phase,cap FROM public.events
    WHERE id=NEW.event_id FOR NO KEY UPDATE NOWAIT;
  IF NOT FOUND OR phase NOT IN ('open','full','waitlist') THEN
    RAISE EXCEPTION 'Event closed' USING ERRCODE='P4337';
  END IF;
  SELECT offer_expires_at INTO expiry FROM public.event_waitlist
    WHERE event_id=NEW.event_id AND user_id=NEW.user_id FOR UPDATE;
  t := clock_timestamp();
  IF offer THEN
    IF expiry<=t OR EXISTS (
      SELECT FROM public.event_rsvps WHERE event_id=NEW.event_id AND user_id=NEW.user_id AND status='going'
    ) THEN
      RAISE EXCEPTION 'Offer unavailable' USING ERRCODE='P4337';
    END IF;
    -- A place in the queue consumes no capacity until it carries an offer.
    IF expiry IS NULL THEN RETURN NEW; END IF;
  ELSIF expiry<=t OR (phase IN ('full','waitlist') AND expiry IS NULL) THEN
    RAISE EXCEPTION 'No current offer' USING ERRCODE='P4337';
  END IF;

  IF cap IS NOT NULL THEN
    -- The candidate occupies exactly one seat, including on offer conversion.
    SELECT (SELECT count(*) FROM public.event_rsvps
              WHERE event_id=NEW.event_id AND status='going' AND user_id<>NEW.user_id)
         + (SELECT count(*) FROM public.event_waitlist
              WHERE event_id=NEW.event_id AND offer_expires_at>t AND user_id<>NEW.user_id)
      INTO occupied;
    IF occupied>=cap THEN
      RAISE EXCEPTION 'Seat unavailable' USING ERRCODE='P4337';
    END IF;
  END IF;
  IF NOT offer THEN
    DELETE FROM public.event_waitlist WHERE event_id=NEW.event_id AND user_id=NEW.user_id;
  END IF;
  RETURN NEW;
END
$fn$;

CREATE TRIGGER event_admission_lock BEFORE INSERT ON public.event_rsvps
  FOR EACH ROW WHEN (NEW.status='going') EXECUTE FUNCTION public.event_guard_seat();
CREATE TRIGGER event_admission_seat AFTER INSERT OR UPDATE OF status,event_id,user_id ON public.event_rsvps
  FOR EACH ROW WHEN (NEW.status='going') EXECUTE FUNCTION public.event_guard_seat();
CREATE TRIGGER event_admission_offer AFTER INSERT OR UPDATE OF offer_expires_at,event_id,user_id ON public.event_waitlist
  FOR EACH ROW EXECUTE FUNCTION public.event_guard_seat();

-- Keep eventCheckInRefusal's inclusive window and host rules. A prior receipt
-- is not a new self-report when the host later confirms attendance.
CREATE FUNCTION public.event_guard_attendance() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $fn$
DECLARE
  phase public.event_state;
  starts timestamptz;
  ends timestamptz;
  t timestamptz;
  arrival boolean := NEW.checked_in_at IS NOT NULL AND NEW.checked_in_at IS DISTINCT FROM OLD.checked_in_at;
  decision boolean := (NEW.confirmed_at IS NOT NULL AND NEW.confirmed_at IS DISTINCT FROM OLD.confirmed_at)
                   OR (NEW.no_show_at IS NOT NULL AND NEW.no_show_at IS DISTINCT FROM OLD.no_show_at);
BEGIN
  IF NOT (arrival OR decision) THEN RETURN NEW; END IF;
  SELECT state,starts_at,ends_at INTO phase,starts,ends FROM public.events WHERE id=NEW.event_id FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Event unavailable' USING ERRCODE='P4338'; END IF;
  -- KEY SHARE would still permit a concurrent change from going to maybe.
  PERFORM 1 FROM public.event_rsvps
    WHERE event_id=NEW.event_id AND user_id=NEW.user_id AND status='going' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Going RSVP required' USING ERRCODE='P4338'; END IF;
  t := clock_timestamp();
  IF (decision AND phase NOT IN ('started','completed')) OR
     (arrival AND (phase NOT IN ('open','full','waitlist','started') OR starts IS NULL
       OR t < starts-interval '1 hour' OR t > coalesce(ends,starts+interval '6 hours')+interval '2 hours')) THEN
    RAISE EXCEPTION 'Attendance closed' USING ERRCODE='P4338';
  END IF;
  RETURN NEW;
END
$fn$;
CREATE TRIGGER event_admission_attendance AFTER INSERT OR UPDATE OF checked_in_at,confirmed_at,no_show_at
  ON public.event_attendee_states FOR EACH ROW EXECUTE FUNCTION public.event_guard_attendance();
REVOKE ALL ON FUNCTION public.event_guard_seat(), public.event_guard_attendance() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.event_guard_seat(), public.event_guard_attendance() TO service_role;
COMMIT;
