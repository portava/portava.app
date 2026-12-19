BEGIN;
-- The payer's adjudicated refund proceeds independently of any subsequent payout correction.
-- A prior payout stays open for Finance after the refund has reconciled.
CREATE OR REPLACE FUNCTION public.rab_segment_statement(p_booking uuid) RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE b public.rent_buddy_bookings; s public.rab_served_segments; d public.rab_segment_decisions; card record; cash record; previous jsonb;
  refunds_pending boolean; outcome text; refundable bigint;
BEGIN
  SELECT receipt INTO previous FROM public.rab_segment_settlements WHERE booking_id=p_booking;
  IF FOUND THEN RETURN previous; END IF;
  SELECT * INTO b FROM public.rent_buddy_bookings WHERE id=p_booking;
  SELECT * INTO s FROM public.rab_served_segments WHERE booking_id=p_booking;
  IF NOT FOUND OR NOT b.rab_settlement_hold THEN RETURN NULL; END IF;
  SELECT * INTO d FROM public.rab_segment_decisions WHERE booking_id=p_booking;
  WITH latest AS (SELECT DISTINCT ON(transfer_id,actor) * FROM public.rab_cash_reports WHERE booking_id=p_booking ORDER BY transfer_id,actor,revision DESC),
  paired AS (SELECT transfer_id,count(*)=2 AND min(currency)=s.currency AND max(currency)=s.currency AND min(direction)=max(direction)
             AND min(amount_minor)=max(amount_minor) AS agreed,
             CASE WHEN min(direction)='to_buddy' THEN min(amount_minor) ELSE -min(amount_minor) END AS net FROM latest GROUP BY transfer_id)
  SELECT count(*) reports,coalesce(bool_and(agreed),true) agreed,coalesce(sum(net) FILTER(WHERE agreed),0) net INTO cash FROM paired;
  SELECT coalesce(sum(amount_captured_minor-amount_refunded_minor),0) net,
    coalesce(sum(tip_minor+tax_minor+payer_fee_minor) FILTER(WHERE state IN ('succeeded','partially_refunded')),0) extras,
    count(*) FILTER(WHERE state IN ('succeeded','partially_refunded')) captures,
    coalesce(bool_or(state NOT IN ('succeeded','partially_refunded','refunded','failed','canceled') OR provider_cancel_owed OR currency<>s.currency),false) uncertain,
    coalesce(bool_or(payout_id IS NOT NULL),false) paid_out
    INTO card FROM public.rent_buddy_booking_payments WHERE booking_id=p_booking;
  SELECT EXISTS(SELECT FROM public.rent_buddy_payment_refunds r JOIN public.rent_buddy_booking_payments p ON p.id=r.booking_payment_id
    WHERE p.booking_id=p_booking AND (r.state IN ('requested','pending') OR r.state='succeeded' AND
      (SELECT sum(coalesce(done.amount_minor,p.amount_captured_minor)) FROM public.rent_buddy_payment_refunds done
        WHERE done.booking_payment_id=p.id AND done.state='succeeded')>p.amount_refunded_minor)) INTO refunds_pending;
  refundable:=greatest(0,card.net+cash.net-d.due_minor-card.extras);
  outcome:=CASE WHEN d.booking_id IS NULL THEN 'decision_required'
      WHEN card.uncertain OR card.captures>1 THEN 'finance_reconciliation'
      WHEN refunds_pending THEN 'refund_pending'
      WHEN NOT cash.agreed OR (cash.reports=0 AND (b.cash_balance_confirmed_by_buddy OR b.cash_balance_confirmed_by_traveler)) THEN 'cash_review'
      WHEN card.net+cash.net<d.due_minor+card.extras THEN 'collection_outstanding'
      WHEN refundable>0 AND (card.captures<>1 OR refundable>card.net OR card.extras>0) THEN 'finance_reconciliation'
      WHEN refundable>0 THEN 'refund_due'
      WHEN card.paid_out THEN 'finance_reconciliation' ELSE 'balanced' END;
  RETURN jsonb_build_object('bookingId',p_booking,'state',outcome,'currency',s.currency,'originalMinor',b.reviewed_total_minor,
    'agreedMinor',s.agreed_minor,'dueMinor',d.due_minor,'cashNetMinor',cash.net,'cardNetMinor',card.net,'extrasMinor',card.extras,
    'refundDueMinor',CASE WHEN outcome='refund_due' THEN refundable END,'priorPayoutReview',card.paid_out,'reference',d.reference);
END $$;
COMMIT;
