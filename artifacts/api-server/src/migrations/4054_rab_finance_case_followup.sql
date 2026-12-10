BEGIN;
CREATE TABLE public.rab_finance_followups (
 booking_id uuid PRIMARY KEY REFERENCES public.rab_served_segments(booking_id), owner_id uuid NOT NULL, next_update timestamptz NOT NULL, updated_at timestamptz NOT NULL
);
CREATE TABLE public.rab_finance_corrective_links (
 transaction_id uuid PRIMARY KEY REFERENCES public.payment_transactions, booking_id uuid NOT NULL REFERENCES public.rab_finance_followups,
 linked_by uuid NOT NULL, linked_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.rab_finance_followups ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rab_finance_corrective_links ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rab_finance_followups,public.rab_finance_corrective_links FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT,UPDATE ON public.rab_finance_followups TO service_role;
GRANT SELECT,INSERT ON public.rab_finance_corrective_links TO service_role;
CREATE FUNCTION public.rab_finance_followup(p_actor uuid,p_booking uuid,p_next timestamptz,p_transaction uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE f public.rab_finance_followups; tx public.payment_transactions;
BEGIN
 PERFORM 1 FROM public.rent_buddy_bookings WHERE id=p_booking FOR UPDATE;
 SELECT * INTO f FROM public.rab_finance_followups WHERE booking_id=p_booking;
 IF NOT EXISTS(SELECT FROM public.rab_served_segments WHERE booking_id=p_booking) OR (f.owner_id IS NOT NULL AND f.owner_id<>p_actor) THEN RAISE EXCEPTION 'finance_case_changed'; END IF;
 IF p_transaction IS NULL THEN
   IF p_next IS NULL OR p_next<=public.rab_rescue_now() THEN RAISE EXCEPTION 'invalid_response_time'; END IF;
   INSERT INTO public.rab_finance_followups VALUES(p_booking,p_actor,p_next,now()) ON CONFLICT(booking_id) DO UPDATE SET next_update=excluded.next_update,updated_at=now();
 ELSE
   IF f.owner_id IS NULL THEN RAISE EXCEPTION 'finance_owner_required'; END IF;
   SELECT * INTO tx FROM public.payment_transactions WHERE id=p_transaction AND scope='rab_payments' AND kind IN ('refund','chargeback','reversal');
   IF NOT FOUND OR NOT (
     (tx.cause_kind='booking' AND tx.cause_id=p_booking::text) OR EXISTS(
       SELECT FROM public.payment_transactions origin WHERE origin.id=tx.reverses_transaction_id AND origin.scope='rab_payments'
       AND (origin.cause_kind='booking' AND origin.cause_id=p_booking::text OR origin.kind='payout' AND EXISTS(
         SELECT FROM public.rent_buddy_booking_payments p JOIN public.rent_buddy_monthly_payouts po ON po.id=p.payout_id
         WHERE p.booking_id=p_booking AND po.booking_payment_ids=ARRAY[p.id] AND origin.cause_kind='adjustment' AND origin.cause_id='rab_payout:'||po.id::text))))
     THEN RAISE EXCEPTION 'unverified_correction'; END IF;
   INSERT INTO public.rab_finance_corrective_links(transaction_id,booking_id,linked_by) VALUES(p_transaction,p_booking,p_actor) ON CONFLICT DO NOTHING;
   IF NOT EXISTS(SELECT FROM public.rab_finance_corrective_links WHERE transaction_id=p_transaction AND booking_id=p_booking) THEN RAISE EXCEPTION 'correction_already_linked'; END IF;
 END IF;
 RETURN jsonb_build_object('bookingId',p_booking,'nextUpdate',(SELECT next_update FROM public.rab_finance_followups WHERE booking_id=p_booking),'linkedTransaction',p_transaction);
END $$;
ALTER FUNCTION public.rab_party_segment_status(uuid) RENAME TO rab_party_segment_balances;
CREATE FUNCTION public.rab_party_segment_status(p_booking uuid) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT public.rab_party_segment_balances(p_booking)||jsonb_build_object('nextUpdate',(SELECT next_update FROM public.rab_finance_followups WHERE booking_id=p_booking),
 'confirmedCorrectionCount',(SELECT count(*) FROM public.rab_finance_corrective_links WHERE booking_id=p_booking));
$$;
ALTER FUNCTION public.rab_payment_case_evidence(uuid) RENAME TO rab_base_payment_case_evidence;
CREATE FUNCTION public.rab_payment_case_evidence(p_booking uuid) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT public.rab_base_payment_case_evidence(p_booking)||jsonb_build_object('followup',(SELECT jsonb_build_object('owner',owner_id,'nextUpdate',next_update) FROM public.rab_finance_followups WHERE booking_id=p_booking),
 'corrections',coalesce((SELECT jsonb_agg(transaction_id ORDER BY linked_at,transaction_id) FROM public.rab_finance_corrective_links WHERE booking_id=p_booking),'[]'));
$$;
CREATE FUNCTION public.rab_finance_queue() RETURNS SETOF jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT jsonb_build_object('id',b.id,'booking_date',b.booking_date,'reviewed_total_minor',b.reviewed_total_minor,'rab_served_segments',jsonb_build_object('agreed_minor',s.agreed_minor,'currency',s.currency,'began_at',s.began_at,'ended_at',s.ended_at))
 FROM public.rent_buddy_bookings b JOIN public.rab_served_segments s ON s.booking_id=b.id LEFT JOIN public.rab_finance_followups f ON f.booking_id=b.id
 WHERE b.rab_settlement_hold OR EXISTS(SELECT FROM public.rent_buddy_booking_payments p WHERE p.booking_id=b.id AND p.state IN ('disputed','reversed')) OR
   EXISTS(SELECT FROM public.rab_segment_settlements settled WHERE settled.booking_id=b.id AND public.rab_party_segment_balances(b.id)->>'currentPaymentState'<>'current')
 ORDER BY f.next_update NULLS FIRST,b.booking_date,b.id LIMIT 100;
$$;
REVOKE ALL ON FUNCTION public.rab_finance_followup(uuid,uuid,timestamptz,uuid),public.rab_payment_case_evidence(uuid),public.rab_party_segment_status(uuid),public.rab_finance_queue() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_finance_followup(uuid,uuid,timestamptz,uuid),public.rab_payment_case_evidence(uuid),public.rab_party_segment_status(uuid),public.rab_finance_queue() TO service_role;
COMMIT;
