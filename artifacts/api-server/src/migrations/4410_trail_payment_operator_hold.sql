-- 4410 (provisional number): a Trail payment that was taken and that somebody still has to
-- settle stops the deletion of its payer.
--
-- THE RULE (owner, 2026-12-22). Block a deletion while a collected payment still requires
-- an operator. 4403 stops one while a payment has no outcome. It takes a captured payment
-- for settled, so the payer could go while the payment stayed on the operators' list.
--
-- Who needs an operator is what 4395 says: the two reasons for which a captured payment is
-- on that list (trail_fare_open_payments). A refund that was granted and never arrived
-- counts as well: the processor refused it, or it failed later. Nothing asks for it a
-- second time, so only a person can get that money back. The hold ends by itself when the
-- payment leaves the list, or when the processor reports the money as returned.
--
-- The worker asks before the claim, after it, and before the identity goes. The database
-- asks in the same two moments as in 4403, also for a worker that does not know this rule.
-- A worker that knows it does not start without this function.
--
-- ORDER: after 4395 and 4403. Undo it before either of them. The rollback is
-- db/rollback/2026-12-22-4410-trail-payment-operator-hold-rollback.sql.
-- No row changes here, and account deletion stays off.
BEGIN;
SET LOCAL lock_timeout = '3s';

DO $$ BEGIN
  IF to_regprocedure('public.refuse_deletion_while_held()') IS NULL OR to_regprocedure('public.trail_fare_others_unpaid(uuid)') IS NULL
    OR to_regprocedure('public.trail_fare_blocks_new(uuid)') IS NULL OR to_regprocedure('public.trail_fare_returned(uuid,boolean)') IS NULL
    THEN RAISE EXCEPTION '4410 needs 4395 and 4403'; END IF;
END $$;

CREATE FUNCTION public.account_trail_payment_needs_operator(p_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
  SELECT EXISTS(SELECT 1 FROM public.trail_fare_instructions g WHERE g.payer=p_user AND g.claimed_at IS NOT NULL
    AND EXISTS(SELECT 1 FROM public.trail_fare_observations o WHERE o.instruction=g.id AND o.captured>0)
    AND (public.trail_fare_others_unpaid(g.id) OR public.trail_fare_blocks_new(g.id)
      -- Granted, answered, and more than the latest report says went back. One without an
      -- answer is 4403's question.
      OR (NOT public.trail_fare_returned(g.id)
        AND (SELECT coalesce(sum(c.amount_minor),0) FROM public.trail_fare_credit_requests c WHERE c.instruction=g.id
            AND (c.no_effect_event IS NOT NULL OR EXISTS(SELECT 1 FROM public.trail_posted_fare_movements m
              WHERE m.instruction=c.instruction AND m.operation=c.operation AND m.kind='refund' AND m.minor=c.amount_minor)))
          > (SELECT o.refunded FROM public.trail_fare_observations o WHERE o.instruction=g.id
            ORDER BY o.provider_time DESC,o.refunded DESC,o.captured DESC,o.state_rank DESC,o.capturable DESC,o.state DESC LIMIT 1))));
$fn$;
REVOKE ALL ON FUNCTION public.account_trail_payment_needs_operator(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.account_trail_payment_needs_operator(uuid) TO service_role;

-- 4403's guard with one more question at the end. Its two triggers stay as they are.
CREATE OR REPLACE FUNCTION public.refuse_deletion_while_held() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
  IF EXISTS(SELECT 1 FROM public.rent_buddy_bookings b WHERE public.buddy_booking_underway(b.status)
    AND (b.traveler_id=NEW.user_id OR b.buddy_id IN (SELECT id FROM public.rent_buddy_profiles WHERE user_id=NEW.user_id))) THEN
    RAISE EXCEPTION 'buddy_booking_underway'; END IF;
  -- A no-show becomes a dispute when its waiting time ends. The booking says so as
  -- well, and is all there is when the dispute itself could not be written.
  IF EXISTS(SELECT 1 FROM public.rent_buddy_bookings b WHERE b.traveler_id=NEW.user_id AND (b.status::text IN ('disputed','no_show_pending')
    OR EXISTS(SELECT 1 FROM public.rent_buddy_disputes d WHERE d.booking_id=b.id AND d.status::text IN ('open','reviewing')))) THEN
    RAISE EXCEPTION 'buddy_dispute_open'; END IF;
  IF public.account_trail_payment_open(NEW.user_id) THEN RAISE EXCEPTION 'trail_payment_open'; END IF;
  IF public.account_trail_payment_needs_operator(NEW.user_id) THEN RAISE EXCEPTION 'trail_payment_needs_operator'; END IF;
  RETURN NEW;
END;$fn$;

-- The text of a function is only read when it runs, so it is asked once here.
DO $$ BEGIN
  IF public.account_trail_payment_needs_operator('00000000-0000-0000-0000-000000000000') IS DISTINCT FROM false
    THEN RAISE EXCEPTION 'the question of 4410 has no answer'; END IF;
  IF (SELECT count(*) FROM pg_trigger WHERE tgenabled='O' AND tgrelid='public.user_deletion_requests'::regclass
    AND tgfoid='public.refuse_deletion_while_held()'::regprocedure)<>2 THEN RAISE EXCEPTION 'the two guards of 4403 are not in place'; END IF;
END $$;
COMMIT;
