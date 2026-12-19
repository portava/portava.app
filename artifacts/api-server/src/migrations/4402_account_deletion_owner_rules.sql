-- Two rules of the owner for a permanent deletion (18 December 2026).
--
-- 1. A Buddy booking that is agreed or under way stops the deletion of both
--    people. The worker asks before it claims, but a booking can be agreed in
--    between, and a claim closes recovery for good. So the claim itself refuses,
--    and nobody can make or agree a booking with a person whose deletion has been
--    claimed. The two guards meet on that person's deletion request: a booking
--    holds it, so a claim waits and then sees the booking. A booking never waits
--    there, it is refused, so it cannot get an identity deletion cancelled.
--
-- 2. A deletion finishes even if the identity provider never confirms that its
--    copy is gone. What names that copy then moves here, without the person, the
--    request, an administrator or a date.
--
-- The number is provisional. Rollback:
-- docs/qualification/claude-erasure-reconciliation/owner-rules.down.sql
BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE FUNCTION public.buddy_booking_underway(p_status public.rent_buddy_booking_status)
RETURNS boolean LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $fn$
  SELECT p_status::text IN ('confirmed','scheduled','in_progress','completed_pending_traveler_confirmation');
$fn$;

CREATE FUNCTION public.refuse_claim_during_buddy_booking() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
  IF EXISTS(SELECT 1 FROM public.rent_buddy_bookings b WHERE b.traveler_id=NEW.user_id AND public.buddy_booking_underway(b.status))
    OR EXISTS(SELECT 1 FROM public.rent_buddy_profiles p JOIN public.rent_buddy_bookings b ON b.buddy_id=p.id
      WHERE p.user_id=NEW.user_id AND public.buddy_booking_underway(b.status)) THEN
    RAISE EXCEPTION 'buddy_booking_underway';
  END IF;
  RETURN NEW;
END;$fn$;
CREATE TRIGGER refuse_claim_during_buddy_booking BEFORE UPDATE OF status ON public.user_deletion_requests
  FOR EACH ROW WHEN (NEW.status='executing' AND OLD.status IS DISTINCT FROM 'executing')
  EXECUTE FUNCTION public.refuse_claim_during_buddy_booking();

-- The refusal reaches the other person, so it does not say why.
-- A request that failed was claimed once. The person can no longer be recovered,
-- and the next attempt goes on erasing, so it counts as running here.
CREATE FUNCTION public.refuse_buddy_booking_during_deletion() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE buddy uuid;
BEGIN
  IF TG_OP='UPDATE' AND NEW.traveler_id=OLD.traveler_id AND NEW.buddy_id=OLD.buddy_id
    AND (NOT public.buddy_booking_underway(NEW.status) OR public.buddy_booking_underway(OLD.status)) THEN RETURN NULL; END IF;
  SELECT user_id INTO buddy FROM public.rent_buddy_profiles WHERE id=NEW.buddy_id;
  -- Lock first and look second. In one statement the planner may apply the status
  -- before the lock, and a request that is still pending would stay unlocked.
  PERFORM 1 FROM public.user_deletion_requests WHERE user_id IN (NEW.traveler_id,buddy) FOR SHARE NOWAIT;
  IF EXISTS(SELECT 1 FROM public.user_deletion_requests WHERE user_id IN (NEW.traveler_id,buddy) AND status IN ('executing','failed')) THEN
    RAISE EXCEPTION 'booking_party_unavailable';
  END IF;
  RETURN NULL;
EXCEPTION WHEN lock_not_available THEN RAISE EXCEPTION 'booking_party_unavailable';
END;$fn$;
-- After the row is written, and on every update, so it sees what the other guards
-- of this table made of it. Requests, offers, plans, teams, handoffs, rescues and
-- layovers all end in a row of this table.
CREATE TRIGGER account_deletion_refuses_booking AFTER INSERT OR UPDATE ON public.rent_buddy_bookings
  FOR EACH ROW EXECUTE FUNCTION public.refuse_buddy_booking_during_deletion();

-- The provider's own reference is the only thing anybody could ask it about.
-- There is no link and no time here on purpose. Do not add one.
CREATE TABLE IF NOT EXISTS public.identity_copies_unconfirmed (
  provider text NOT NULL,
  reference text NOT NULL CHECK (reference<>''),
  PRIMARY KEY (provider,reference)
);
ALTER TABLE public.identity_copies_unconfirmed ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.identity_copies_unconfirmed FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT ON public.identity_copies_unconfirmed TO service_role;

-- The worker refuses to start on a database without these rules.
CREATE FUNCTION public.account_deletion_rules_ready()
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $fn$
  SELECT (SELECT count(*) FROM pg_trigger WHERE tgenabled='O' AND (tgrelid,tgname) IN (
      ('public.user_deletion_requests'::regclass,'refuse_claim_during_buddy_booking'),
      ('public.rent_buddy_bookings'::regclass,'account_deletion_refuses_booking')))=2
    AND has_table_privilege('service_role','public.identity_copies_unconfirmed','SELECT')
    AND has_table_privilege('service_role','public.identity_copies_unconfirmed','INSERT');
$fn$;
REVOKE ALL ON FUNCTION public.buddy_booking_underway(public.rent_buddy_booking_status),public.refuse_claim_during_buddy_booking(),
  public.refuse_buddy_booking_during_deletion(),public.account_deletion_rules_ready() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.account_deletion_rules_ready() TO service_role;

DO $$ BEGIN
  IF public.account_deletion_rules_ready() IS DISTINCT FROM true
    OR has_any_column_privilege('anon','public.identity_copies_unconfirmed','SELECT')
    OR has_any_column_privilege('authenticated','public.identity_copies_unconfirmed','SELECT')
  THEN RAISE EXCEPTION 'the account deletion rules are not in place'; END IF;
END $$;
COMMIT;
