-- Rollback of rabDuplicateDecisionsProposal.sql. For review; not registered.
-- It goes after the rollbacks of bookingSupplementaryCaptureProposal.sql and rabChangeFinanceProposal.sql, which ask it what
-- was decided, and before those of 4394 and 4393, which it is built on: the database refuses 4394's while this is installed. Deploy the servers from before this file first.
--
-- It refuses once Finance has decided about a second payment or confirmed a bank transfer: nothing else holds that. And as long as a booking that was paid
-- twice waits for such a decision, because this file is what keeps the Buddy from being paid for both.
--
-- A bank transfer that was entered and never confirmed (SELECT * FROM public.rab_unconfirmed_transfers()) stops it only while
-- payouts are on. 4393's rule holds again without this file, and pays the Buddy for that payment without a confirmation; the
-- owner decided on 2026-12-22 that the payout waits. So, with such entries:
--  1. Switch payouts off (rab_disable_payouts), and save the list above. Nothing names these entries afterwards.
--  2. Run this file. It warns with their number and their refunds.
--  3. Settle each entry on the saved list, before payouts are switched on again (rab_enable_payouts does not look at it):
--     - The traveller did not get the transfer: refund that amount by hand in Stripe.
--     - The traveller did get it: 4393 counts the entry as settled, and with payouts on it pays the Buddy what the transfer has to
--       take from them (38.00 instead of 27.00 where 11.00 of 44.00 went back). Payouts stay off until this change is installed
--       again and the transfer confirmed, or until that part has been recovered from the Buddy another way.
--  4. Leave 4394 in place until then: its switch is what keeps the payouts back. Its own rollback refuses once payouts were ever
--     on, but goes through where they never were, and the server and the guard from before it have no switch.
-- A refund that was made after Finance had closed it (`closed_refund_made` in rab_loss_findings) does not stop this file, and
-- nothing names it afterwards: save that list too. The traveller may have that money twice.
BEGIN;
SET LOCAL lock_timeout='5s';
LOCK TABLE public.rent_buddy_bookings,public.rent_buddy_booking_payments,public.rent_buddy_payment_refunds,public.rent_buddy_monthly_payouts,public.rab_finance_decisions IN ACCESS EXCLUSIVE MODE;
DO $check$
BEGIN
 IF to_regclass('public.rab_change_adjustments') IS NOT NULL OR to_regclass('public.rab_supplementary_charges') IS NOT NULL OR to_regprocedure('public.rab_payment_returned(uuid)') IS NOT NULL THEN
  RAISE EXCEPTION 'duplicate_decisions_still_read' USING HINT='Roll back the proposals that were installed after this one first.'; END IF;
 IF EXISTS(SELECT FROM public.rab_finance_decisions WHERE kind IN ('duplicate_returned','duplicate_replacement','transfer_confirmed','transfer_taken_back','refund_open_again','refund_made_after_all')) THEN
  RAISE EXCEPTION 'duplicate_decisions_in_use' USING HINT='Finance has decided about a second payment, or confirmed a bank transfer. That record is kept.'; END IF;
 IF EXISTS(SELECT FROM (SELECT booking_id FROM public.rent_buddy_booking_payments WHERE amount_captured_minor>0 GROUP BY booking_id HAVING count(*)>1) b WHERE public.rab_second_payment_waits(b.booking_id)) THEN
  RAISE EXCEPTION 'second_payment_undecided' USING HINT='A booking that was paid twice waits for Finance.'; END IF;
 -- After the tables, as rab_enable_payouts and a worker take the two.
 PERFORM pg_advisory_xact_lock(hashtextextended('rab_payout_switch',0));
 IF EXISTS(SELECT FROM public.rab_unconfirmed_transfers()) THEN
  IF public.rab_payouts_enabled() THEN
   RAISE EXCEPTION 'transfer_not_confirmed' USING HINT='A bank transfer was entered and never confirmed. Switch payouts off, save the list of rab_unconfirmed_transfers(), and run this file again.'; END IF;
  RAISE WARNING '% bank transfer(s) were never confirmed. Settle each one as the head of this file says before payouts are switched on again.',(SELECT count(*) FROM public.rab_unconfirmed_transfers())
   USING DETAIL=(SELECT 'Refunds: '||string_agg(refund_id::text,', ' ORDER BY refund_id) FROM public.rab_unconfirmed_transfers()); END IF;
END $check$;

-- 4393's functions, without what was put into them.
DO $rescue$
DECLARE was text:=pg_get_functiondef('public.rab_rescue_finance_state(public.rent_buddy_bookings)'::regprocedure); ours text:='WHEN public.rab_second_payment_waits(b.id) THEN ''payment_review'' ';
 pay_ text:='FROM public.rent_buddy_booking_payments q CROSS JOIN LATERAL public.rab_with_transfers(q) p CROSS JOIN LATERAL (';
BEGIN
 IF (length(was)-length(replace(was,ours,'')))/length(ours)<>1 OR (length(was)-length(replace(was,pay_,'')))/length(pay_)<>1 THEN RAISE EXCEPTION 'rab_rescue_finance_state is not the one of rabDuplicateDecisionsProposal'; END IF;
 EXECUTE replace(replace(was,ours,''),pay_,'FROM public.rent_buddy_booking_payments p CROSS JOIN LATERAL (');
END $rescue$;
DO $write_off$
DECLARE was text:=pg_get_functiondef('public.rab_write_off_debt(uuid,uuid,text,uuid,bigint,bigint,text)'::regprocedure);
 ours text:=' IF public.rab_debt_is_repaid(p_payment) THEN RETURN jsonb_build_object(''refused'',''payment_replaced'')||before_; END IF;'||chr(10);
BEGIN
 IF (length(was)-length(replace(was,ours,'')))/length(ours)<>1 THEN RAISE EXCEPTION 'rab_write_off_debt is not the one of rabDuplicateDecisionsProposal'; END IF;
 EXECUTE replace(was,ours,'');
END $write_off$;
DO $position$
DECLARE was text:=pg_get_functiondef('public.rab_charge_position(public.rent_buddy_booking_payments)'::regprocedure); ours text:=' OR public.rab_credit_waits(p)'; kept text:='public.rab_transfer_held(p)+';
BEGIN
 IF (length(was)-length(replace(was,ours,'')))/length(ours)<>1 OR (length(was)-length(replace(was,kept,'')))/length(kept)<>1 THEN RAISE EXCEPTION 'rab_charge_position is not the one of rabDuplicateDecisionsProposal'; END IF;
 EXECUTE replace(replace(was,ours,''),kept,'');
END $position$;
DO $balance$
DECLARE was text:=pg_get_functiondef('public.rab_payout_position(uuid,text,uuid)'::regprocedure); ours text:='-coalesce((SELECT sum(x.minor) FROM public.rab_transfers_waiting(p_party,p_currency,p_exclude) x),0)';
BEGIN
 IF (length(was)-length(replace(was,ours,'')))/length(ours)<>1 THEN RAISE EXCEPTION 'rab_payout_position is not the one of rabDuplicateDecisionsProposal'; END IF;
 EXECUTE replace(was,ours,'');
END $balance$;
DROP FUNCTION public.rab_payout_guard_extended();
DO $settled$
DECLARE was text:=pg_get_functiondef('public.rab_payout_api_guard()'::regprocedure);
 ours text:='FROM (SELECT o.payment_id,o.standing FROM public.rab_write_offs(NEW.recipient_party_id,NEW.currency,NEW.id) o UNION ALL SELECT x.payment_id,-x.minor FROM public.rab_transfers_waiting(NEW.recipient_party_id,NEW.currency,NEW.id) x) w GROUP BY 1)';
BEGIN
 IF (length(was)-length(replace(was,ours,'')))/length(ours)<>1 THEN RAISE EXCEPTION 'rab_payout_api_guard is not the one of rabDuplicateDecisionsProposal'; END IF;
 EXECUTE replace(was,ours,'FROM public.rab_write_offs(NEW.recipient_party_id,NEW.currency,NEW.id) w GROUP BY 1)');
END $settled$;
DO $short$
DECLARE was text:=pg_get_functiondef('public.rab_charge_shortfalls(uuid,text)'::regprocedure); with_ text:=' WITH waits AS MATERIALIZED (SELECT x.payment_id,x.minor FROM public.rab_transfers_waiting(p_party,p_currency,NULL) x), sent AS (';
 worth_ text:='-coalesce((SELECT x.minor FROM waits x WHERE x.payment_id=p.id),0) AS worth'; sum_ text:='(SELECT sum(charge.worth-CASE WHEN charge.payout IS NULL THEN 0 ELSE public.rab_transfer_held(charge.of) END) FROM charge)';
BEGIN
 IF (length(was)-length(replace(was,sum_,'')))/length(sum_)<>1 OR (length(was)-length(replace(was,with_,'')))/length(with_)<>1 OR (length(was)-length(replace(was,worth_,'')))/length(worth_)<>1 THEN RAISE EXCEPTION 'rab_charge_shortfalls is not the one of rabDuplicateDecisionsProposal'; END IF;
 EXECUTE replace(replace(replace(was,sum_,'(SELECT sum(worth) FROM charge)'),with_,' WITH sent AS ('),worth_,' AS worth');
END $short$;
DO $with$
DECLARE was text:=pg_get_functiondef('public.rab_charge_with(public.rent_buddy_booking_payments,text[],bigint)'::regprocedure); ours text:='public.rab_paid_by_another(p)+';
BEGIN
 IF (length(was)-length(replace(was,ours,'')))/length(ours)<>1 THEN RAISE EXCEPTION 'rab_charge_with is not the one of rabDuplicateDecisionsProposal'; END IF;
 EXECUTE replace(was,ours,'');
END $with$;
DO $guard$
DECLARE was text:=pg_get_functiondef('public.rab_refund_not_repeated_guard()'::regprocedure); ours text:=' AND NOT public.rab_refund_open_again(was,NEW)';
BEGIN
 IF (length(was)-length(replace(was,ours,'')))/length(ours)<>1 THEN RAISE EXCEPTION 'rab_refund_not_repeated_guard is not the one of rabDuplicateDecisionsProposal'; END IF;
 EXECUTE replace(was,ours,'');
END $guard$;
DO $findings$
DECLARE was text:=pg_get_functiondef('public.rab_loss_findings()'::regprocedure); ours text:=' UNION ALL SELECT u.refund_id,''transfer_not_confirmed'',u.currency,u.open_minor FROM public.rab_unconfirmed_transfers() u'||chr(10)
  ||' UNION ALL SELECT r.id,''closed_refund_made'',r.currency::text,r.paid_outside_minor FROM public.rent_buddy_payment_refunds r WHERE r.state=''succeeded'' AND r.paid_outside_minor>0'||chr(10);
BEGIN
 IF (length(was)-length(replace(was,ours,'')))/length(ours)<>1 THEN RAISE EXCEPTION 'rab_loss_findings is not the one of rabDuplicateDecisionsProposal'; END IF;
 EXECUTE replace(was,ours,'');
END $findings$;
DO $close$
DECLARE was text:=pg_get_functiondef('public.rab_close_failed_refund(uuid,uuid,bigint,bigint,text,uuid)'::regprocedure);
 ours text:=' IF r.not_repeated_by IS NULL AND public.rab_refund_opened_by(r.id) IS NOT NULL THEN IF p_after IS DISTINCT FROM public.rab_refund_opened_by(r.id) THEN RETURN jsonb_build_object(''refused'',''opened_again'',''decisionId'',public.rab_refund_opened_by(r.id)); END IF;'||chr(10)||
  ' ELSIF r.not_repeated_by IS NULL AND p_after IS NOT NULL THEN RETURN ''{"refused":"not_given_up_before"}''; END IF;';
BEGIN
 IF (length(was)-length(replace(was,ours,'')))/length(ours)<>1 THEN RAISE EXCEPTION 'rab_close_failed_refund is not the one of rabDuplicateDecisionsProposal'; END IF;
 EXECUTE replace(was,ours,' IF r.not_repeated_by IS NULL AND p_after IS NOT NULL THEN RETURN ''{"refused":"not_given_up_before"}''; END IF;');
END $close$;
DO $figures$
DECLARE was text:=pg_get_functiondef('public.rab_refund_position(public.rent_buddy_booking_payments)'::regprocedure); ours text:='FROM public.rab_attempts_as_made(p.id) r';
BEGIN
 IF (length(was)-length(replace(was,ours,'')))/length(ours)<>1 THEN RAISE EXCEPTION 'rab_refund_position is not the one of rabDuplicateDecisionsProposal'; END IF;
 EXECUTE replace(was,ours,'FROM public.rab_refund_attempts(p.id) r');
END $figures$;
DROP TRIGGER rab_second_payment_payout_guard ON public.rent_buddy_monthly_payouts;
DROP TRIGGER zz_rab_second_payment_replacement_guard ON public.rent_buddy_bookings;
DROP FUNCTION public.rab_confirm_transfer(uuid,uuid,bigint,text,text,date,text,uuid),public.rab_settle_made_refund(uuid,uuid,uuid,bigint,text),public.rab_attempts_as_made(uuid),public.rab_refund_opened_by(uuid),public.rab_transfer_ended(public.rab_finance_decisions),public.rab_reopen_refund(uuid,uuid,uuid,text),public.rab_refund_open_again(public.rent_buddy_payment_refunds,public.rent_buddy_payment_refunds),public.rab_unconfirmed_transfers(),public.rab_transfers_waiting(uuid,text,uuid),public.rab_transfer_waits(uuid),public.rab_transfer_open(public.rent_buddy_payment_refunds),public.rab_booking_transfers(uuid),public.rab_take_back_transfer(uuid,uuid,text),public.rab_with_transfers(public.rent_buddy_booking_payments),public.rab_kept_for_transfers(uuid),public.rab_transfer_held(public.rent_buddy_booking_payments),public.rab_outside_kept(public.rent_buddy_booking_payments,bigint),public.rab_fee_basis(public.rent_buddy_booking_payments),public.rab_confirmed_outside(uuid),public.rab_transfers(uuid),
 public.rab_own_booking(uuid,uuid),public.rab_paid_by_another(public.rent_buddy_booking_payments),public.rab_debt_is_repaid(uuid),public.rab_paid_for_the_same(public.rent_buddy_booking_payments),public.rab_payment_was_for(public.rent_buddy_booking_payments),public.rab_payment_made_for(public.rent_buddy_booking_payments),public.rab_money_left(public.rent_buddy_booking_payments),public.rab_credit_waits(public.rent_buddy_booking_payments),public.rab_second_payment_payout_guard(),public.rab_second_payment_replacement_guard(),public.rab_resolve_duplicate(uuid,uuid,uuid,text,timestamptz,jsonb),public.rab_replacement_refused(uuid),
 public.rab_second_payment_waits(uuid),public.rab_payment_slot(public.rent_buddy_booking_payments),public.rab_finance_duplicate_decision(uuid),public.rab_duplicate_standing(uuid),
 public.rab_duplicate_returned(uuid),public.rab_duplicate_decision_stands(public.rab_finance_decisions),public.rab_refund_waits(public.rent_buddy_booking_payments);
-- 4393's record again, with the five kinds it had.
DROP INDEX public.rfd_duplicate,public.rfd_replaced,public.rfd_transfer,public.rfd_transfer_back_once,public.rfd_open_again_once;
ALTER TABLE public.rab_finance_decisions
 DROP CONSTRAINT rfd_replaces,
 DROP CONSTRAINT rfd_subject,
 DROP CONSTRAINT rfd_refund,
 ADD CONSTRAINT rfd_refund CHECK((kind='refund_not_repeated')=(refund_id IS NOT NULL)),
 DROP CONSTRAINT rab_finance_decisions_kind_check,
 ADD CONSTRAINT rab_finance_decisions_kind_check CHECK(kind IN ('dispute_settled','debt_written_off','write_off_taken_back','fare_loss_written_off','refund_not_repeated')),
 ADD CONSTRAINT rfd_subject CHECK(CASE kind
  WHEN 'refund_not_repeated' THEN payment_id IS NOT NULL AND dispute_ref IS NULL AND party_id IS NULL AND fare_key IS NULL AND amount_minor=0
  WHEN 'dispute_settled' THEN payment_id IS NOT NULL AND dispute_ref IS NOT NULL AND party_id IS NULL AND fare_key IS NULL AND amount_minor>=0
  WHEN 'debt_written_off' THEN payment_id IS NOT NULL AND dispute_ref IS NULL AND party_id IS NOT NULL AND fare_key IS NULL AND amount_minor>0
  WHEN 'write_off_taken_back' THEN payment_id IS NOT NULL AND dispute_ref IS NULL AND party_id IS NOT NULL AND fare_key IS NULL AND amount_minor<0
  ELSE payment_id IS NULL AND dispute_ref IS NULL AND party_id IS NULL AND fare_key IS NOT NULL AND amount_minor>0 END),
 DROP COLUMN replaces_id;
COMMIT;
