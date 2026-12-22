BEGIN;
CREATE TABLE public.rab_segment_decisions (
  booking_id uuid PRIMARY KEY REFERENCES public.rab_served_segments(booking_id), decided_by uuid NOT NULL, reference text NOT NULL,
  decided_at timestamptz NOT NULL DEFAULT now(), due_minor bigint NOT NULL CHECK(due_minor>=0),
  currency text NOT NULL CHECK(currency='USD'), CHECK(length(trim(reference)) BETWEEN 1 AND 500)
);
-- Each transfer has a traveler report and a Buddy report. A disagreement stays
-- visible until both explicitly replace their reports under a new revision.
CREATE TABLE public.rab_cash_reports (
  booking_id uuid NOT NULL REFERENCES public.rent_buddy_bookings(id), transfer_id uuid NOT NULL, actor uuid NOT NULL,
  revision integer NOT NULL CHECK(revision>0), amount_minor bigint NOT NULL CHECK(amount_minor>=0), currency text NOT NULL CHECK(currency~'^[A-Z]{3}$'),
  direction text NOT NULL CHECK(direction IN ('to_buddy','to_traveler')), created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(booking_id,transfer_id,actor,revision)
);
CREATE TABLE public.rab_segment_settlements (
  booking_id uuid PRIMARY KEY REFERENCES public.rab_segment_decisions(booking_id), settled_at timestamptz NOT NULL DEFAULT now(),
  receipt jsonb NOT NULL
);
ALTER TABLE public.rab_segment_decisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rab_cash_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rab_segment_settlements ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rab_segment_decisions,public.rab_cash_reports,public.rab_segment_settlements FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT ON public.rab_segment_decisions,public.rab_cash_reports,public.rab_segment_settlements TO service_role;

CREATE FUNCTION public.rab_record_cash(p_actor uuid,p_booking uuid,p_transfer uuid,p_revision integer,p_amount bigint,p_currency text,p_direction text)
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
  IF NOT EXISTS(SELECT FROM public.rab_served_segments WHERE booking_id=p_booking) OR NOT b.rab_settlement_hold THEN RAISE EXCEPTION 'segment_not_under_review'; END IF;
  INSERT INTO public.rab_cash_reports(booking_id,transfer_id,actor,revision,amount_minor,currency,direction)
    VALUES(p_booking,p_transfer,p_actor,p_revision,p_amount,p_currency,p_direction);
END $$;
CREATE FUNCTION public.rab_segment_statement(p_booking uuid) RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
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
    WHERE p.booking_id=p_booking AND r.state IN ('requested','pending')) INTO refunds_pending;
  refundable:=greatest(0,card.net+cash.net-d.due_minor-card.extras);
  outcome:=CASE WHEN d.booking_id IS NULL THEN 'decision_required'
      WHEN card.uncertain OR card.captures>1 OR card.paid_out THEN 'finance_reconciliation'
      WHEN refunds_pending THEN 'refund_pending'
      WHEN NOT cash.agreed OR (cash.reports=0 AND (b.cash_balance_confirmed_by_buddy OR b.cash_balance_confirmed_by_traveler)) THEN 'cash_review'
      WHEN card.net+cash.net<d.due_minor+card.extras THEN 'collection_outstanding'
      WHEN refundable>0 AND (card.captures<>1 OR refundable>card.net OR card.extras>0) THEN 'finance_reconciliation'
      WHEN refundable>0 THEN 'refund_due' ELSE 'balanced' END;
  RETURN jsonb_build_object('bookingId',p_booking,'state',outcome,'currency',s.currency,'originalMinor',b.reviewed_total_minor,
    'agreedMinor',s.agreed_minor,'dueMinor',d.due_minor,'cashNetMinor',cash.net,'cardNetMinor',card.net,'extrasMinor',card.extras,
    'refundDueMinor',CASE WHEN outcome='refund_due' THEN refundable END,'reference',d.reference);
END $$;
CREATE FUNCTION public.rab_decide_segment(p_admin uuid,p_booking uuid,p_due bigint,p_reference text) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE b public.rent_buddy_bookings; s public.rab_served_segments; d public.rab_segment_decisions; statement jsonb;
BEGIN
  SELECT * INTO STRICT b FROM public.rent_buddy_bookings WHERE id=p_booking FOR UPDATE;
  SELECT * INTO s FROM public.rab_served_segments WHERE booking_id=p_booking;
  IF NOT FOUND OR p_admin IS NULL OR p_due IS NULL OR p_due NOT BETWEEN 0 AND b.reviewed_total_minor OR
    (s.agreed_minor IS NOT NULL AND s.agreed_minor<>p_due) THEN RAISE EXCEPTION 'segment_terms_changed'; END IF;
  SELECT * INTO d FROM public.rab_segment_decisions WHERE booking_id=p_booking;
  IF FOUND THEN
    IF (d.due_minor,d.reference) IS DISTINCT FROM (p_due,p_reference) THEN RAISE EXCEPTION 'decision_conflict'; END IF;
  ELSE
    IF NOT b.rab_settlement_hold THEN RAISE EXCEPTION 'segment_not_under_review'; END IF;
    INSERT INTO public.rab_segment_decisions(booking_id,decided_by,reference,due_minor,currency) VALUES(p_booking,p_admin,p_reference,p_due,s.currency);
  END IF;
  statement:=public.rab_segment_statement(p_booking);
  IF statement->>'state'='balanced' THEN
    statement:=statement||jsonb_build_object('state','reconciled','reconciledAt',now());
    INSERT INTO public.rab_segment_settlements VALUES(p_booking,now(),statement);
    UPDATE public.rent_buddy_bookings SET rab_settlement_hold=false WHERE id=p_booking;
  END IF;
  RETURN statement;
END $$;
CREATE FUNCTION public.rab_guard_settled_charge() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  PERFORM 1 FROM public.rent_buddy_bookings WHERE id=NEW.booking_id FOR UPDATE;
  IF EXISTS(SELECT FROM public.rab_segment_settlements WHERE booking_id=NEW.booking_id) THEN RAISE EXCEPTION 'segment_already_reconciled'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER rab_guard_settled_charge BEFORE INSERT ON public.rent_buddy_booking_payments FOR EACH ROW EXECUTE FUNCTION public.rab_guard_settled_charge();
REVOKE ALL ON FUNCTION public.rab_record_cash(uuid,uuid,uuid,integer,bigint,text,text),public.rab_segment_statement(uuid),
  public.rab_decide_segment(uuid,uuid,bigint,text),public.rab_guard_settled_charge() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_record_cash(uuid,uuid,uuid,integer,bigint,text,text),public.rab_segment_statement(uuid),
  public.rab_decide_segment(uuid,uuid,bigint,text),public.rab_guard_settled_charge() TO service_role;
COMMIT;
