-- Extend 4359 in place. The same capacity lock and transaction cover the
-- withdrawal and the Activity Center receipt. Roll back before removing 4359.
BEGIN;
LOCK TABLE public.events IN SHARE ROW EXCLUSIVE MODE;
DO $guard$
BEGIN
  IF (SELECT encode(sha256(convert_to(prosrc, 'UTF8')), 'hex') FROM pg_proc
       WHERE oid = 'public.event_withdraw_excess_offers()'::regprocedure) IS DISTINCT FROM 'f6364ce00b61422107d30f2da35e2819be4ab4fb82ba98fbc1241de3f8f19ed9' THEN
    RAISE EXCEPTION 'Unexpected installed definition for public.event_withdraw_excess_offers()';
  END IF;
END
$guard$;
CREATE OR REPLACE FUNCTION public.event_withdraw_excess_offers() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $fn$
DECLARE
  t timestamptz;
BEGIN
  IF NEW.state NOT IN ('open','full','waitlist') THEN RETURN NEW; END IF;
  -- As 4337: each statement below takes a fresh snapshot after the row lock is held.
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'Capacity change requires READ COMMITTED' USING ERRCODE='invalid_transaction_state';
  END IF;
  t := clock_timestamp();
  -- A departure or a queue withdrawal may also remove a row. Compute free
  -- seats and select the surplus in one statement, without carrying a count
  -- of offers across READ COMMITTED snapshots. Skip only live offers.
  WITH surplus AS (
    SELECT o.user_id, o.offer_expires_at AS was
      FROM public.event_waitlist AS o
     WHERE o.event_id = NEW.id AND o.offer_expires_at > t
     ORDER BY o.position, o.user_id
     OFFSET greatest(NEW.max_attendees - (
       SELECT count(*) FROM public.event_rsvps AS r
        WHERE r.event_id = NEW.id AND r.status = 'going'
     ), 0)
  ), gone AS (
    UPDATE public.event_waitlist AS w SET offer_expires_at = NULL
      FROM surplus AS s
     WHERE w.event_id = NEW.id AND w.user_id = s.user_id AND w.offer_expires_at = s.was
    RETURNING w.user_id, w.position, w.created_at, s.was
  )
  INSERT INTO public.notifications (user_id, category, event_type, priority, title, body, action_url, source_type, source_id, created_at, metadata)
  SELECT g.user_id, 'plans', 'event.waitlist_offer_withdrawn', 'normal',
         'Spot no longer available',
         'The host reduced the number of spots, so the spot offered to you was withdrawn. You keep your place on the waitlist.',
         '/event/' || NEW.id, 'event', NEW.id::text, t,
         jsonb_build_object('eventId', NEW.id, 'queueCreatedAt', g.created_at, 'reason', 'capacity_cut', 'position', g.position,
                            'offerExpiresAt', g.was, 'maxAttendees', NEW.max_attendees, 'push', 'pending')
    FROM gone AS g;
  RETURN NEW;
END
$fn$;

CREATE FUNCTION public.event_claim_offer_withdrawal_pushes(p_event uuid)
RETURNS TABLE (notification_id uuid, holder uuid, outcome text, queue_since timestamptz)
LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $fn$
  -- The waitlist identity is the event, holder and queue entry time. A later
  -- rejoin cannot inherit delivery. Leave departed holders' history untouched.
  WITH batch AS MATERIALIZED (
    SELECT n.id, q.created_at AS joined,
           CASE WHEN q.offer_expires_at IS NOT NULL
                  OR q.created_at IS DISTINCT FROM (n.metadata->>'queueCreatedAt')::timestamptz
                  OR e.state NOT IN ('open','full','waitlist') OR e.starts_at <= clock_timestamp()
                  OR n.read_at IS NOT NULL OR n.dismissed_at IS NOT NULL OR n.expires_at <= clock_timestamp()
                  OR EXISTS (
                    SELECT 1 FROM public.notifications AS later
                     WHERE later.user_id = n.user_id AND later.source_type = n.source_type
                       AND later.source_id = n.source_id AND later.event_type = n.event_type
                       AND later.created_at > n.created_at
                  )
                THEN 'superseded' ELSE 'claimed' END AS decision
      FROM public.notifications AS n
      JOIN public.event_waitlist AS q ON q.event_id = p_event AND q.user_id = n.user_id
      JOIN public.events AS e ON e.id = q.event_id
     WHERE n.event_type = 'event.waitlist_offer_withdrawn'
       AND n.source_type = 'event' AND n.source_id = p_event::text
       AND n.metadata->>'push' = 'pending'
     ORDER BY n.created_at, n.id
     LIMIT 64
     FOR UPDATE OF n
  )
  UPDATE public.notifications AS n
     SET metadata = n.metadata || jsonb_build_object('push', b.decision)
    FROM batch AS b
   WHERE n.id = b.id AND n.metadata->>'push' = 'pending'
  RETURNING n.id, n.user_id, b.decision, b.joined;
$fn$;
REVOKE ALL ON FUNCTION public.event_claim_offer_withdrawal_pushes(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.event_claim_offer_withdrawal_pushes(uuid) TO service_role;
COMMIT;
