-- A live offer converting to Going uses one of the actual remaining seats.
-- Retain 4337's event lock, capacity reservation for walk-ins, and existing grants.
-- A capacity cut can leave more live offers than seats. Under 3906 the first
-- successful acceptance wins, and a later holder keeps their queue position.
-- Rollback after draining admission writes: scripts/rollback/4357_event_offer_holder_seat.sql.
BEGIN;

CREATE OR REPLACE FUNCTION public.event_guard_seat() RETURNS trigger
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
    -- A holder converting their own live offer is refused only by Going rows. When live
    -- offers outnumber the free seats (offers made before 4337, or a host lowering
    -- capacity), the holders take the seats first come, first served, as 3906's
    -- accept_waitlist_seat counts them; counting the other holders' offers here refused
    -- every holder and left the seat empty. Every other writer still counts every live
    -- offer as a held seat.
    SELECT (SELECT count(*) FROM public.event_rsvps
              WHERE event_id=NEW.event_id AND status='going' AND user_id<>NEW.user_id)
         + CASE WHEN NOT offer AND expiry>t THEN 0 ELSE
           (SELECT count(*) FROM public.event_waitlist
              WHERE event_id=NEW.event_id AND offer_expires_at>t AND user_id<>NEW.user_id) END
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

COMMIT;
