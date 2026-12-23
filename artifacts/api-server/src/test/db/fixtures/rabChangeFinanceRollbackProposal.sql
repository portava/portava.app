-- Rollback of rabChangeFinanceProposal.sql. For review; not registered.
-- It goes after the rollbacks of bookingMaterialChangeFinanceLinkProposal.sql and bookingSupplementaryCaptureProposal.sql,
-- which read this file's answer, and before those of rabDuplicateDecisionsProposal.sql and bookingMaterialChangeProposal.sql.
-- Deploy the servers from before this file first: the new ones read its tables.
--
-- It refuses as long as a booking has a decided change of its price or an open one. Without this file nobody gives the
-- difference back or records why, and the Buddy would be paid for the old price. So a use of it cannot be undone this way:
-- only an installation that no booking has gone through can.
BEGIN;
SET LOCAL lock_timeout='5s';
LOCK TABLE public.rent_buddy_booking_payments,public.rent_buddy_payment_refunds,public.rent_buddy_monthly_payouts,public.rab_material_changes,
 public.rab_refund_covers,public.rab_change_adjustments,public.rab_delivery_decisions,public.rab_delivered_pay,public.rab_finance_obligations,public.rab_finance_answers IN ACCESS EXCLUSIVE MODE;
DO $check$
BEGIN
 IF to_regclass('public.rab_material_change_payment_state') IS NOT NULL OR to_regclass('public.rab_supplementary_charges') IS NOT NULL THEN
  RAISE EXCEPTION 'change_finance_still_read' USING HINT='Roll back the proposals that were installed after this one first.'; END IF;
 IF EXISTS(SELECT FROM public.rab_refund_covers) OR EXISTS(SELECT FROM public.rab_change_adjustments) OR EXISTS(SELECT FROM public.rab_delivery_decisions) OR EXISTS(SELECT FROM public.rab_delivered_pay)
   OR EXISTS(SELECT FROM public.rab_finance_obligations) OR EXISTS(SELECT FROM public.rent_buddy_payment_refunds WHERE reason='price_reduced')
   OR EXISTS(SELECT FROM public.rab_material_changes c WHERE c.outcome='open' OR public.rab_booking_changed(c.booking_id)) THEN
  RAISE EXCEPTION 'change_finance_in_use' USING HINT='A price was changed. To stop new changes, revoke EXECUTE on rab_material_change_open from service_role.'; END IF;
END $check$;

DROP TRIGGER rab_change_payout_guard ON public.rent_buddy_monthly_payouts;
DROP TRIGGER rab_price_refund_guard ON public.rent_buddy_payment_refunds;
ALTER TABLE public.rent_buddy_payment_refunds DROP CONSTRAINT rent_buddy_payment_refunds_reason_check,
 ADD CONSTRAINT rent_buddy_payment_refunds_reason_check CHECK (reason IN ('provider_cancelled','service_unavailable','safety_issue_upheld','cancelled_before_service','support_decision','duplicate'));
DROP FUNCTION public.rab_change_payout_guard(),public.rab_price_refund_guard(),public.rab_changed_bookings(uuid,integer),public.rab_finance_obligation(uuid),
 public.rab_record_finance_answer(uuid,jsonb,bigint,bigint,text,text,uuid[]),public.rab_finance_basis(uuid),public.rab_last_price_change(uuid),public.rab_booking_changed(uuid),
 public.rab_decide_other_refund(uuid,uuid,uuid,boolean,text),public.rab_decide_delivery(uuid,uuid,bigint,text,text,boolean,text),public.rab_record_change_adjustments(uuid,jsonb,jsonb);
-- The records refer to the decisions, and the answers to the obligations.
DROP TABLE public.rab_finance_answers,public.rab_finance_obligations,public.rab_delivered_pay,public.rab_delivery_decisions,public.rab_change_adjustments,public.rab_refund_covers;
DROP FUNCTION public.rab_change_adjustment_check(),public.rab_delivered_pay_check();
COMMIT;
