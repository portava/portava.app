-- Rollback of 4395: restores the exact definitions 4385 and 4285 left. Run it BEFORE 4385's rollback, which
-- refuses while 4395's definitions are installed, and AFTER 4403's: what 4403 asks before an account is
-- deleted reads trail_fare_settled(uuid), which goes with this file, and PostgreSQL would not object. No
-- account could be deleted any more. Refused while 4403 is installed, or 4411, which asks more of them and goes before 4403.
--
-- What comes back: a capture that was claimed and never sent waits for the carrier again, and a
-- withdrawal in the review no longer ends the permission of a payment already sent to the processor.
-- An approval of a payment that ended is accepted again, although the payment cannot be started again,
-- and a shared fare can be held and charged again although another payer's part of it has ended, went
-- back, is not settled yet or was never held. A new fare for an activity can be charged again while an
-- earlier payment for it has no outcome or was not refunded: the same activity can be paid twice. A share
-- can be withdrawn again although somebody else's share of the same fare is being taken or was taken. A withdrawal of a
-- payment that was taken is confirmed again, although no money goes back. What operators recorded as returned outside the
-- processor counts no longer: a credit of the carrier can be refunded once more, and the same money can go back twice. So can one
-- that was held after a case was closed. This says how many payments have such a record. Do not let their refunds through until 4395 is back. A refund that never reached the processor is
-- not sent again by itself, and one that was refused at once is not noted.
--
-- Stop the payment workers first. Refused, as the preflight does, while one of these has no outcome on
-- record: a payment whose permission ended, because nothing would release its hold once the list is
-- gone, and a capture on its way, because the payer and the operator could not ask to cancel it any
-- more. Let the sweep finish, or cancel each one as an operator, and read it back. Refused as well
-- while a withdrawal is paused, and while a payment that was taken still has to be settled: once the
-- operators' list is gone nobody would see either. Cancel the first, and refund or close the second.
-- And while a refund was asked for and has no answer, however recently: nothing would send it again. Let the
-- sweep finish. If the processor never answers, close the case as an operator, which is possible an hour after the
-- refund was asked for: then it is not sent again. Only after that look at the processor, and settle what it does not have.
-- While there are refunds that ended that way, trail_fare_late_credit stays installed: it books one that turns out to have gone
-- through once 4395 is off, and records one that failed. Installing 4395 again replaces it.
--
-- The columns are kept on purpose: they say who asked to cancel what, what the carrier last confirmed,
-- what each payment is for, what its payer was told, which cases were closed and when each refund was
-- asked for, and 4395 reads them again if it returns. So is the table trail_fare_outside_returns: the entries are the only
-- record of money that was sent back by hand.
BEGIN;
SET LOCAL lock_timeout = '3s';
LOCK TABLE public.trail_fare_instructions, public.trail_fare_credit_requests, public.trail_fare_outside_returns IN ACCESS EXCLUSIVE MODE NOWAIT;

DO $guard$
DECLARE held bigint; taking bigint; paused bigint; open_cases bigint; unanswered bigint; by_hand bigint; item record;
BEGIN
  -- Check this independently in case 4403 was removed out of order.
  IF to_regprocedure('public.account_trail_payment_needs_operator(uuid)') IS NOT NULL THEN
    RAISE EXCEPTION '4395 rollback: 4411 is installed and still needs trail_fare_open_case(uuid)'
      USING HINT = 'Roll back 4411 before 4403 and 4395.';
  END IF;
  IF to_regprocedure('public.account_trail_payment_open(uuid)') IS NOT NULL THEN
    RAISE EXCEPTION '4395 rollback: 4403 is installed and still needs trail_fare_settled(uuid)'
      USING HINT = 'Roll back 4403 first.';
  END IF;
  FOR item IN SELECT * FROM (VALUES
    ('public.trail_fare_instruction_internal(uuid,uuid,uuid,text,jsonb)', '475a0e4915e197f0d9eb4162cd6af265470795250099a99f7d7322f2feeb2d9f'),
    ('public.trail_review_action_4097(uuid,uuid,uuid,uuid,text,jsonb)', 'a314e4d7b804fbbe5e934effce3b7807601aa307f46b34b8a77046f666387b30'),
    ('public.trail_fare_credit(uuid,uuid,uuid,jsonb)', 'ba10f6305e01b627ea85cfb7516e09626f8330b50c8f9eaa9fd598670ed8fcad')
  ) AS v(owner, body) LOOP
    IF (SELECT encode(sha256(convert_to(prosrc, 'UTF8')), 'hex') FROM pg_proc WHERE oid = to_regprocedure(item.owner)) IS DISTINCT FROM item.body THEN
      RAISE EXCEPTION '4395 rollback: unexpected installed definition for %', item.owner;
    END IF;
  END LOOP;
  -- A process from before 4395 may have confirmed one more withdrawal without ending the permission.
  PERFORM public.trail_fare_end_withdrawn();
  SELECT count(*) INTO taking FROM public.trail_fare_instructions g
   WHERE g.claimed_at IS NOT NULL AND g.capture_claimed_at IS NOT NULL AND NOT public.trail_fare_settled(g.id);
  IF taking > 0 THEN
    RAISE EXCEPTION '4395 rollback: Unresolved Trail fare captures: % payment(s) may have a capture on its way', taking
      USING HINT = 'Stop the payment workers, then capture or cancel each one and read it back.';
  END IF;
  SELECT count(*) INTO paused FROM public.trail_fare_instructions g WHERE public.trail_fare_paused(g.id);
  IF paused > 0 THEN
    RAISE EXCEPTION '4395 rollback: Unresolved Trail fare withdrawals: % payer(s) asked to withdraw while somebody else was charged', paused
      USING HINT = 'As an operator, cancel each one and read it back.';
  END IF;
  SELECT count(*) INTO open_cases FROM public.trail_fare_instructions g WHERE public.trail_fare_open_case(g.id);
  IF open_cases > 0 THEN
    RAISE EXCEPTION '4395 rollback: Unresolved Trail fare cases: % payment(s) were taken and wait to be settled', open_cases
      USING HINT = 'Refund each one in full, or close its case as an operator.';
  END IF;
  SELECT count(*) INTO unanswered FROM public.trail_fare_credit_requests c WHERE c.operation IS NULL AND c.no_effect_event IS NULL;
  IF unanswered > 0 THEN
    RAISE EXCEPTION '4395 rollback: Unanswered Trail fare refunds: % refund(s) were asked for and may never have been sent', unanswered
      USING HINT = 'Let the sweep send each one and read it back, or close its case as an operator.';
  END IF;
  SELECT count(*) INTO held FROM public.trail_fare_instructions g
   WHERE g.claimed_at IS NOT NULL AND g.withdrawn_at IS NOT NULL AND NOT public.trail_fare_settled(g.id);
  IF held > 0 THEN
    RAISE EXCEPTION '4395 rollback: Unreleased Trail fare holds: % payment(s) whose permission ended have no outcome on record', held
      USING HINT = 'Stop the payment workers, then release each one and read it back.';
  END IF;
  SELECT count(DISTINCT r.instruction) INTO by_hand FROM public.trail_fare_outside_returns r WHERE r.corrected_at IS NULL AND r.amount_minor > 0;
  IF by_hand > 0 THEN
    RAISE WARNING '4395 rollback: % payment(s) have money on record that was returned outside the processor. The record is kept, and without 4395 it does not stop a second refund', by_hand;
  END IF;
END $guard$;

DO $limit$
DECLARE body text:=pg_get_functiondef('public.trail_fare_credit(uuid,uuid,uuid,jsonb)'::regprocedure); change record;
BEGIN
 FOR change IN SELECT * FROM (VALUES
  ($new$  IF NOT p?'operation' AND prior.no_effect_event IS NULL THEN
   UPDATE public.trail_fare_credit_requests SET tried_at=statement_timestamp() WHERE instruction=g.id AND credit=prior.credit;
  END IF;
$new$),
  ($new$ IF g.case_closed_at IS NOT NULL OR public.trail_fare_returned_outside(g.id)>0 THEN
  UPDATE public.trail_fare_instructions i SET held_credits=i.held_credits||jsonb_build_object(p->>'credit',jsonb_build_object('amount_minor',due,'at',clock_timestamp()))
   WHERE i.id=g.id AND NOT i.held_credits?(p->>'credit');
  IF NOT EXISTS(SELECT FROM public.trail_fare_held(g.id) h WHERE h.credit=p->>'credit' AND h.answered AND h.minor=due AND h.minor<=public.trail_fare_credit_gap(g.id)) THEN
   RETURN '{"state":"held"}';
  END IF;
 END IF;
$new$),
  ('+public.trail_fare_returned_outside(g.id)')
 ) AS v(added) LOOP
  IF length(body)-length(replace(body,change.added,''))<>length(change.added) THEN RAISE EXCEPTION '4395 rollback: the refund owner does not read as expected'; END IF;
  body:=replace(body,change.added,'');
 END LOOP;
 EXECUTE body;
END $limit$;

DO $patch$
DECLARE owner_id oid; body text; change record;
BEGIN
 SELECT oid INTO STRICT owner_id FROM pg_proc WHERE proname = 'trail_review_action_4097' AND pronamespace = 'public'::regnamespace;
 body:=pg_get_functiondef(owner_id);
 FOR change IN SELECT * FROM (VALUES
  ($new$  PERFORM public.trail_fare_end_permission(actor,target,r.id);
  PERFORM public.trail_fare_pause_withdrawal(actor,target,r.id,NULL);
  IF public.trail_fare_withdrawal_paused(actor,target,r.id) AND NOT public.trail_fare_capture_pending(actor,target,r.id,NULL) THEN
   RETURN jsonb_build_object('withdrawn',false,'constraints_withdrawn',true,'payment','withdrawal_paused','revision',mine.revision+1);
  END IF;
$new$),
  ($new$  IF op IN ('withdraw_payment','decline_payment') THEN PERFORM public.trail_fare_end_permission(actor,target,r.id); END IF;
$new$),
  ($new$  IF op IN ('withdraw_payment','decline_payment') AND public.trail_fare_pause_withdrawal(actor,target,r.id,NULL) THEN
   RETURN '{"error":"withdrawal_paused"}';
  END IF;
  IF op IN ('approve','approve_payment') AND is_payer AND (public.trail_fare_ended(actor,v.id)->>'all')::boolean THEN
   RETURN '{"error":"payment_ended"}';
  END IF;
  IF op IN ('approve','approve_payment') AND is_payer AND (public.trail_fare_ended(actor,v.id)->>'none_left')::boolean THEN
   RETURN '{"error":"share_ended"}';
  END IF;
$new$),
  ($new$   'payment_sent',is_payer AND public.trail_fare_sent(actor,target,r.id),
   'payment_pending',public.trail_fare_capture_pending(actor,target,r.id,NULL),
   'withdrawal_paused',public.trail_fare_withdrawal_paused(actor,target,r.id),
   'payment_ended',is_payer AND (public.trail_fare_ended(actor,v.id)->>'all')::boolean,
   'ended_fares',CASE WHEN is_payer THEN public.trail_fare_ended(actor,v.id)->'lines' END,
   'share_ended',is_payer AND public.trail_fare_ended(actor,v.id) @> '{"none_left":true,"all":false}',
   'share_ended_fares',CASE WHEN is_payer THEN public.trail_fare_ended(actor,v.id)->'shared' END,
   'share_waiting_fares',CASE WHEN is_payer THEN public.trail_fare_ended(actor,v.id)->'waiting' END,
   'earlier_pending_fares',CASE WHEN is_payer THEN public.trail_fare_ended(actor,v.id)->'earlier_pending' END,
   'earlier_taken_fares',CASE WHEN is_payer THEN public.trail_fare_ended(actor,v.id)->'earlier_taken' END,
$new$)
 ) AS v(added) LOOP
  IF length(body)-length(replace(body,change.added,''))<>length(change.added) THEN
   RAISE EXCEPTION '4395 rollback: the Trail review owner does not read as expected';
  END IF;
  body:=replace(body,change.added,'');
 END LOOP;
 EXECUTE body;
END $patch$;

CREATE OR REPLACE FUNCTION public.trail_fare_instruction_internal(actor uuid, target uuid, request_id uuid, op text, p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE result jsonb;
BEGIN
 IF op='withdraw' THEN
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text,4104));
  -- Also after a release was asked for: that withdrew the permission, and the capture can still land.
  IF p->>'instruction' IS NOT NULL AND
    public.trail_fare_capture_pending(actor,target,request_id,(p->>'instruction')::uuid) THEN
   RETURN '{"error":"capture_started"}';
  END IF;
 END IF;
 result:=public.trail_fare_instruction_unfenced(actor,target,request_id,op,p);
 IF op='claim' AND NOT result?'error' AND p->>'purpose' IS DISTINCT FROM 'hold' THEN
  UPDATE public.trail_fare_instructions g SET capture_claimed_at=statement_timestamp()
   WHERE g.id=(result->>'id')::uuid AND g.capture_claimed_at IS NULL
   AND (p->>'purpose'='capture' OR EXISTS(SELECT FROM public.trail_fare_observations o
     WHERE o.instruction=g.id AND o.state='requires_capture'));
 ELSIF op IN ('history','page','withdraw','request_void') AND result?'instructions' THEN
  SELECT jsonb_set(result,'{instructions}',coalesce(jsonb_agg(x.row||jsonb_build_object('capture_pending',
    public.trail_fare_capture_pending(actor,target,(x.row->>'request')::uuid,(x.row->>'id')::uuid)) ORDER BY x.ord),'[]'))
   INTO result FROM jsonb_array_elements(result->'instructions') WITH ORDINALITY x(row,ord);
 END IF;
 RETURN result;
END; $$;

DROP FUNCTION public.trail_fare_due_credits(integer);
DROP FUNCTION public.trail_fare_credit_refused(uuid,text,text);
-- 4285 takes a failure of a refund that ended with its case for one that is on record already, and nobody would hear of it.
DO $late$
BEGIN
 IF EXISTS (SELECT FROM public.trail_fare_credit_requests c WHERE c.no_effect_event LIKE 'closed:%') THEN
  RAISE WARNING '4395 rollback: trail_fare_late_credit stays, because refunds ended with their case and the processor may still say how';
 ELSE DROP FUNCTION public.trail_fare_late_credit(uuid,text,jsonb,jsonb);
 END IF;
END $late$;
DROP FUNCTION public.trail_fare_operator_close(uuid,uuid,text,text);
DROP FUNCTION public.trail_fare_pause_withdrawal(uuid,uuid,uuid,uuid);
DROP FUNCTION public.trail_fare_withdrawal_paused(uuid,uuid,uuid);
DROP FUNCTION public.trail_fare_operator_return(uuid,uuid,uuid,text,bigint);
DROP FUNCTION public.trail_fare_operator_correct(uuid,uuid,text);
DROP FUNCTION public.trail_fare_operator_returns(uuid);
DROP FUNCTION public.trail_fare_open_case(uuid);
DROP FUNCTION public.trail_fare_to_settle(uuid);
DROP FUNCTION public.trail_fare_case_seen(uuid);
DROP FUNCTION public.trail_fare_return_owed(uuid);
DROP FUNCTION public.trail_fare_refund_underway(uuid);
DROP FUNCTION public.trail_fare_credit_gap(uuid);
DROP FUNCTION public.trail_fare_held(uuid);
DROP FUNCTION public.trail_fare_others_withdrawing(uuid);
DROP FUNCTION public.trail_fare_others_charged(uuid);
DROP FUNCTION public.trail_fare_carrier_said(uuid,jsonb);
DROP FUNCTION public.trail_fare_end_permission(uuid,uuid,uuid);
DROP FUNCTION public.trail_fare_due_releases(integer,uuid);
DROP FUNCTION public.trail_fare_open_payments(uuid);
DROP FUNCTION public.trail_fare_operator_cancel(uuid,uuid,text);
DROP FUNCTION public.trail_fare_pending_payers(uuid);
DROP FUNCTION public.trail_fare_payer_told(uuid,uuid);
DROP FUNCTION public.trail_fare_unreleased();
DROP FUNCTION public.trail_fare_end_withdrawn();
DROP FUNCTION public.trail_fare_due_reads(integer);
DROP FUNCTION public.trail_fare_untold_news();
DROP FUNCTION public.trail_fare_news_told(uuid,text);
DROP FUNCTION public.trail_fare_ended(uuid,uuid);
DROP FUNCTION public.trail_fare_news(uuid);
DROP FUNCTION public.trail_fare_blocks_new(uuid);
DROP FUNCTION public.trail_fare_others_unpaid(uuid);
DROP FUNCTION public.trail_fare_share_waiting(uuid,uuid,integer);
DROP FUNCTION public.trail_fare_share(uuid);
DROP FUNCTION public.trail_fare_earlier(uuid,uuid,jsonb);
DROP FUNCTION public.trail_fare_same_activity(jsonb,jsonb,boolean);
DROP FUNCTION public.trail_fare_activity(uuid,integer,uuid);
DROP FUNCTION public.trail_fare_occurrence_ambiguous(text,uuid,jsonb);
DROP FUNCTION public.trail_fare_plain(text);
DROP FUNCTION public.trail_fare_over(uuid);
DROP FUNCTION public.trail_fare_terms_changed(uuid);
DROP FUNCTION public.trail_fare_share_unsettled(uuid,uuid,integer);
DROP FUNCTION public.trail_fare_share_ended(uuid,uuid,integer);
DROP FUNCTION public.trail_fare_returned(uuid,boolean);
DROP FUNCTION public.trail_fare_returned_outside(uuid);
DROP FUNCTION public.trail_fare_payment_ended(uuid);
DROP FUNCTION public.trail_fare_sent(uuid,uuid,uuid);
DROP FUNCTION public.trail_fare_paused(uuid);
DROP FUNCTION public.trail_fare_settled(uuid);
DROP INDEX public.trail_fare_instructions_by_trip;

DO $restored$
BEGIN
  IF (SELECT encode(sha256(convert_to(prosrc, 'UTF8')), 'hex') FROM pg_proc WHERE oid = 'public.trail_fare_instruction_internal(uuid,uuid,uuid,text,jsonb)'::regprocedure AND prosecdef)
      IS DISTINCT FROM 'e68b7bd8586e8a9a59d5227da56bd184f76c3e0829e2b120ce308ae71dd7b910'
   OR (SELECT encode(sha256(convert_to(prosrc, 'UTF8')), 'hex') FROM pg_proc WHERE oid = 'public.trail_review_action_4097(uuid,uuid,uuid,uuid,text,jsonb)'::regprocedure AND NOT prosecdef)
      IS DISTINCT FROM '33bc17d2cf2b0c86ec745fd5387e58d7b1337ba6afdcb173d69ac5035a822695'
   OR (SELECT encode(sha256(convert_to(prosrc, 'UTF8')), 'hex') FROM pg_proc WHERE oid = 'public.trail_fare_credit(uuid,uuid,uuid,jsonb)'::regprocedure AND prosecdef)
      IS DISTINCT FROM '7b5eb9e3cbbc25e70a3bea75d668e16fb61a1daea45490cb757583a6b5060844' THEN
    RAISE EXCEPTION '4395 rollback: the earlier definitions were not restored exactly';
  END IF;
END $restored$;

DELETE FROM public.schema_migration_ledger WHERE filename='4395_trail_payment_cancellation.sql';
COMMIT;
