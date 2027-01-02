-- Withdraw only offers in excess of the new capacity. The event UPDATE owns
-- the same lock as 3906, 4337 and 4357. Earlier acceptances keep their seats.
-- A withdrawn holder stays queued and must receive a fresh offer to accept.
-- Rollback after draining capacity writes. See scripts/rollback/4359_event_capacity_cut_offers.sql.
BEGIN;

CREATE FUNCTION public.event_withdraw_excess_offers() RETURNS trigger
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
    SELECT o.user_id
      FROM public.event_waitlist AS o
     WHERE o.event_id = NEW.id AND o.offer_expires_at > t
     ORDER BY o.position, o.user_id
     OFFSET greatest(NEW.max_attendees - (
       SELECT count(*) FROM public.event_rsvps AS r
        WHERE r.event_id = NEW.id AND r.status = 'going'
     ), 0)
  )
  UPDATE public.event_waitlist AS w SET offer_expires_at = NULL
    FROM surplus AS s
   WHERE w.event_id = NEW.id AND w.user_id = s.user_id AND w.offer_expires_at > t;
  RETURN NEW;
END
$fn$;

CREATE TRIGGER event_capacity_offers AFTER UPDATE OF max_attendees ON public.events
  FOR EACH ROW
  WHEN (NEW.max_attendees IS NOT NULL AND (OLD.max_attendees IS NULL OR NEW.max_attendees < OLD.max_attendees))
  EXECUTE FUNCTION public.event_withdraw_excess_offers();

REVOKE ALL ON FUNCTION public.event_withdraw_excess_offers() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.event_withdraw_excess_offers() TO service_role;

COMMIT;
