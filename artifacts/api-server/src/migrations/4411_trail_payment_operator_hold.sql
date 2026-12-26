-- 4411 (provisional number): a Trail payment that was taken and that somebody still has to
-- settle stops the deletion of its payer.
--
-- THE RULE (owner, 2026-12-22). Block a deletion while a collected payment still requires
-- an operator. 4403 stops one while a payment has no outcome. It takes a captured payment
-- for settled, so the payer could go while the payment stayed on the operators' list.
--
-- Who needs an operator is what 4395 says (trail_fare_open_case), and nothing here repeats
-- its reasons. So the hold ends when the case does: an operator closed it, the money went
-- back, or nothing is left to settle. It begins again when 4395 opens the case again.
--
-- Money that still has to go back is a hold of its own (trail_fare_return_owed): a refund was
-- granted and asked for, and the processor refused it, or it failed later. Closing a case moves
-- no money, so it does not end this hold. It ends when the processor reports the money as
-- returned, or when an operator records that they sent it back by hand (owner, 2026-12-22: "Yes,
-- with a record"). 4395 does the sum, and nothing here repeats it.
--
-- When such an entry is corrected, the hold begins again. If no refund was asked for, only 4395
-- can remember that (trail_fare_open_case). accountDeletionInterruption.db.test.ts asks for it.
--
-- Only the person who paid is held. Somebody whose own share was never taken is not, also
-- while their withdrawal is paused. If that share was sent, it has no outcome, and 4403 holds them.
--
-- The worker asks before the claim, after it, and before the identity goes. The database
-- asks in the same two moments as in 4403, also for a worker that does not know this rule.
-- There it also asks the question of 4403 once more, because it may have waited since.
-- A worker that knows it does not start without this function. It does not start either while
-- one of the two triggers below is missing or off: the question then has no answer (NULL), and
-- no answer is never permission.
--
-- ORDER: after 4395 and 4403. It needs the 4395 in which an operator can close a case and
-- record returned money, and stops with an error on one that cannot. Undo it before either of
-- them. The rollback is db/rollback/2026-12-22-4411-trail-payment-operator-hold-rollback.sql.
-- A database that has an earlier version of 4411 needs the rollback of that version first.
-- No row changes here. This does not keep account deletion off: only the switch of each server
-- does (services/accountDeletion/deletionSwitch.ts), and only on servers that know it.
BEGIN;
SET LOCAL lock_timeout = '3s';

DO $$ BEGIN
  IF to_regprocedure('public.refuse_deletion_while_held()') IS NULL THEN RAISE EXCEPTION '4411 needs 4395 and 4403'; END IF;
  IF to_regprocedure('public.trail_fare_open_case(uuid)') IS NULL
    THEN RAISE EXCEPTION '4411 needs the 4395 in which an operator can close a case (trail_fare_open_case)'; END IF;
  IF to_regprocedure('public.trail_fare_return_owed(uuid)') IS NULL
    THEN RAISE EXCEPTION '4411 needs the 4395 in which an operator can record money that was sent back by hand (trail_fare_return_owed)'; END IF;
END $$;

-- Without compiling: PostgreSQL would do that anew for each payment and each rule of 4395 that is asked here, which can take longer than the deletion waits. The setting also holds for what is called from here.
CREATE FUNCTION public.account_trail_payment_needs_operator(p_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET jit=off AS $fn$
  SELECT CASE WHEN (SELECT count(*) FROM pg_trigger t WHERE t.tgrelid='public.user_deletion_requests'::regclass AND t.tgenabled IN ('O','A')
      AND t.tgfoid=to_regprocedure('public.refuse_deletion_while_operator_needed()')
      AND t.tgname IN ('refuse_claim_while_operator_needed','refuse_identity_deletion_while_operator_needed'))=2
    THEN EXISTS(SELECT 1 FROM public.trail_fare_instructions g WHERE g.payer=p_user AND g.claimed_at IS NOT NULL
      AND EXISTS(SELECT 1 FROM public.trail_fare_observations o WHERE o.instruction=g.id AND o.captured>0)
      -- Only a plain no and a plain zero let somebody go.
      AND (public.trail_fare_open_case(g.id) IS DISTINCT FROM false OR public.trail_fare_return_owed(g.id) IS DISTINCT FROM 0)) END;
$fn$;
REVOKE ALL ON FUNCTION public.account_trail_payment_needs_operator(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.account_trail_payment_needs_operator(uuid) TO service_role;

-- A guard of its own next to 4403's, on the same two writes. 4403's function is not replaced:
-- undoing 4403 and applying it again would bring its older text back, without this question
-- and without a message. Triggers fire in the order of their names, so 4403 speaks first.
CREATE FUNCTION public.refuse_deletion_while_operator_needed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE needed boolean;
BEGIN
  -- Whoever changes a payment locks it first (4395). Here the deletion waits for them, and they wait for it. So an entry that is
  -- corrected in this moment either stops the deletion, or its answer says that the account is going.
  PERFORM 1 FROM public.trail_fare_instructions g WHERE g.payer=NEW.user_id ORDER BY g.id FOR SHARE;
  -- 4403 answered before this wait. What was waited for can be a refund that is on its way now, and that is no case for an operator.
  IF public.account_trail_payment_open(NEW.user_id) THEN RAISE EXCEPTION 'trail_payment_open'; END IF;
  needed:=public.account_trail_payment_needs_operator(NEW.user_id);
  IF needed IS NULL THEN RAISE EXCEPTION 'trail_payment_operator_unknown' USING HINT='A trigger of 4411 is missing or off.'; END IF;
  IF needed THEN RAISE EXCEPTION 'trail_payment_needs_operator'; END IF;
  RETURN NEW;
END;$fn$;
REVOKE ALL ON FUNCTION public.refuse_deletion_while_operator_needed() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER refuse_claim_while_operator_needed BEFORE UPDATE OF status ON public.user_deletion_requests
  FOR EACH ROW WHEN (NEW.status='executing' AND OLD.status IS DISTINCT FROM 'executing')
  EXECUTE FUNCTION public.refuse_deletion_while_operator_needed();
CREATE TRIGGER refuse_identity_deletion_while_operator_needed BEFORE UPDATE OF execution_subject_id ON public.user_deletion_requests
  FOR EACH ROW WHEN (NEW.execution_subject_id IS NOT NULL AND OLD.execution_subject_id IS NULL AND NEW.user_id IS NOT NULL)
  EXECUTE FUNCTION public.refuse_deletion_while_operator_needed();

-- The text of a function is only read when it runs, so it is asked once here.
DO $$ BEGIN
  IF public.account_trail_payment_needs_operator('00000000-0000-0000-0000-000000000000') IS DISTINCT FROM false
    THEN RAISE EXCEPTION 'the question of 4411 has no answer'; END IF;
  IF (SELECT count(*) FROM pg_trigger WHERE tgenabled='O' AND tgrelid='public.user_deletion_requests'::regclass
    AND tgfoid IN ('public.refuse_deletion_while_held()'::regprocedure,'public.refuse_deletion_while_operator_needed()'::regprocedure))<>4
    THEN RAISE EXCEPTION 'the two guards of 4403 and the two of 4411 are not in place'; END IF;
END $$;
COMMIT;
