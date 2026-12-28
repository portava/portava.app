BEGIN;
CREATE OR REPLACE FUNCTION public.rab_record_cash(p_actor uuid,p_booking uuid,p_transfer uuid,p_revision integer,p_amount bigint,p_currency text,p_direction text)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE b public.rent_buddy_bookings; prior public.rab_cash_reports; peer uuid;
BEGIN
  SELECT * INTO STRICT b FROM public.rent_buddy_bookings WHERE id=p_booking FOR UPDATE;
  SELECT user_id INTO STRICT peer FROM public.rent_buddy_profiles WHERE id=b.buddy_id;
  IF p_actor IS NULL OR p_actor NOT IN (peer,b.traveler_id) OR b.rab_quote_version IS NULL THEN RAISE EXCEPTION 'booking_unavailable'; END IF;
  SELECT * INTO prior FROM public.rab_cash_reports WHERE booking_id=p_booking AND transfer_id=p_transfer AND actor=p_actor ORDER BY revision DESC LIMIT 1;
  IF prior.revision=p_revision AND (prior.amount_minor,prior.currency,prior.direction) IS NOT DISTINCT FROM (p_amount,p_currency,p_direction) THEN RETURN; END IF;
  IF EXISTS(SELECT FROM public.rab_segment_settlements WHERE booking_id=p_booking) OR p_revision IS DISTINCT FROM coalesce(prior.revision,0)+1
    THEN RAISE EXCEPTION 'cash_report_changed'; END IF;
  IF b.started_at IS NULL AND b.status IN ('confirmed','scheduled') THEN
    NULL; -- Record a reported exchange without settling a pre-service obligation.
  ELSIF NOT EXISTS(SELECT FROM public.rab_served_segments WHERE booking_id=p_booking) OR
      (NOT b.rab_settlement_hold AND b.payment_mode<>'deposit_plus_cash') THEN RAISE EXCEPTION 'segment_not_under_review'; END IF;
  IF NOT b.rab_settlement_hold AND b.started_at IS NOT NULL THEN
    UPDATE public.rent_buddy_bookings SET rab_settlement_hold=true WHERE id=p_booking;
  END IF;
  INSERT INTO public.rab_cash_reports(booking_id,transfer_id,actor,revision,amount_minor,currency,direction)
    VALUES(p_booking,p_transfer,p_actor,p_revision,p_amount,p_currency,p_direction);
END $$;
CREATE FUNCTION public.rab_payment_case_evidence(p_booking uuid) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
SELECT jsonb_build_object('bookingId',p_booking,
  'payments',coalesce((SELECT jsonb_agg(jsonb_build_object('paymentId',p.id,'attempt',p.attempt_no,'currency',p.currency,'state',p.state,
    'capturedMinor',p.amount_captured_minor,'refundedMinor',p.amount_refunded_minor,'commissionMinor',p.commission_minor,
    'payoutId',po.id,'payoutState',po.state,'refunds',coalesce((SELECT jsonb_agg(jsonb_build_object('id',r.id,'state',r.state,'amountMinor',r.amount_minor)
      ORDER BY r.created_at,r.id) FROM public.rent_buddy_payment_refunds r WHERE r.booking_payment_id=p.id),'[]')) ORDER BY p.attempt_no,p.id)
    FROM public.rent_buddy_booking_payments p LEFT JOIN public.rent_buddy_monthly_payouts po ON po.id=p.payout_id WHERE p.booking_id=p_booking),'[]'),
  'ledger',coalesce((SELECT jsonb_agg(jsonb_build_object('id',id,'kind',kind,'currency',currency,'amountMinor',original_amount_minor) ORDER BY id)
    FROM public.payment_transactions WHERE scope='rab_payments' AND ((cause_kind='booking' AND cause_id=p_booking::text)
      OR (cause_kind='adjustment' AND cause_id IN (SELECT 'rab_payout:'||p.payout_id::text FROM public.rent_buddy_booking_payments p WHERE p.booking_id=p_booking)))),'[]'),
  'settlement',(SELECT receipt FROM public.rab_segment_settlements WHERE booking_id=p_booking));
$$;
CREATE FUNCTION public.rab_cash_report_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF NEW.rab_quote_version IS NOT NULL AND NEW.started_at IS NOT NULL AND NOT OLD.rab_settlement_hold AND ((NEW.cash_balance_confirmed_by_buddy AND OLD.cash_balance_confirmed_by_buddy IS NOT TRUE) OR
    (NEW.cash_balance_confirmed_by_traveler AND OLD.cash_balance_confirmed_by_traveler IS NOT TRUE)) THEN RAISE EXCEPTION 'cash_report_required'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER rab_cash_report_guard BEFORE UPDATE OF cash_balance_confirmed_by_buddy,cash_balance_confirmed_by_traveler ON public.rent_buddy_bookings
  FOR EACH ROW EXECUTE FUNCTION public.rab_cash_report_guard();
REVOKE ALL ON FUNCTION public.rab_cash_report_guard(),public.rab_payment_case_evidence(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_cash_report_guard(),public.rab_payment_case_evidence(uuid) TO service_role;
CREATE FUNCTION public.rab_party_segment_status(p_booking uuid) RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE statement jsonb:=public.rab_segment_statement(p_booking); b public.rent_buddy_bookings; s public.rab_served_segments; card record; pending boolean;
BEGIN
  SELECT * INTO s FROM public.rab_served_segments WHERE booking_id=p_booking;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO STRICT b FROM public.rent_buddy_bookings WHERE id=p_booking;
  IF statement IS NULL AND b.payment_mode<>'deposit_plus_cash' THEN RETURN NULL; END IF;
  SELECT coalesce(sum(amount_captured_minor-amount_refunded_minor),0) net,
    coalesce(bool_or(state IN ('disputed','reversed')),false) disputed,
    coalesce(bool_or(state NOT IN ('succeeded','partially_refunded','refunded','failed','canceled') OR provider_cancel_owed),false) uncertain
    INTO card FROM public.rent_buddy_booking_payments WHERE booking_id=p_booking;
  SELECT EXISTS(SELECT FROM public.rent_buddy_payment_refunds r JOIN public.rent_buddy_booking_payments p ON p.id=r.booking_payment_id
    WHERE p.booking_id=p_booking AND r.state IN ('requested','pending')) INTO pending;
  IF statement IS NULL THEN statement:=jsonb_build_object('state','cash_reports_open','dueMinor',s.agreed_minor,'cashNetMinor',0,'currency',s.currency); END IF;
  RETURN (statement-'reference')||jsonb_build_object('currentCardNetMinor',card.net,'currentPaymentState',CASE
    WHEN card.disputed THEN 'issuer_dispute' WHEN card.uncertain THEN 'payment_pending' WHEN pending THEN 'refund_pending'
    WHEN statement->>'state'='reconciled' AND (statement->>'cardNetMinor')::bigint<>card.net THEN 'payment_changed'
    ELSE 'current' END);
END $$;
REVOKE ALL ON FUNCTION public.rab_party_segment_status(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_party_segment_status(uuid) TO service_role;
CREATE OR REPLACE FUNCTION public.rab_rescue_finance_state(b public.rent_buddy_bookings)
RETURNS text LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT CASE
    WHEN EXISTS(SELECT FROM public.rent_buddy_booking_payments WHERE booking_id=b.id AND state IN ('disputed','reversed')) THEN 'payment_review'
    WHEN EXISTS(SELECT FROM public.rent_buddy_booking_payments p JOIN public.rent_buddy_payment_refunds r ON r.booking_payment_id=p.id
      WHERE p.booking_id=b.id AND p.state<>'refunded' AND r.state IN ('requested','pending','succeeded')) THEN 'requested'
    WHEN EXISTS(SELECT FROM public.rent_buddy_booking_payments WHERE booking_id=b.id AND
      (provider_cancel_owed OR state NOT IN ('canceled','failed','refunded'))) THEN 'reconcile'
    WHEN EXISTS(SELECT FROM public.rent_buddy_booking_payments WHERE booking_id=b.id AND state='refunded') THEN 'refunded'
    WHEN b.cash_balance_confirmed_by_buddy OR b.cash_balance_confirmed_by_traveler OR EXISTS(SELECT FROM public.rab_cash_reports WHERE booking_id=b.id) THEN 'cash_review'
    ELSE 'released' END
$$;
COMMIT;
