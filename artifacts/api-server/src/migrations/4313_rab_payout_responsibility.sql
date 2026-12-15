BEGIN;
CREATE TABLE public.rab_payout_responsibility (
 payment_id uuid NOT NULL REFERENCES public.rent_buddy_booking_payments,
 revision integer NOT NULL CHECK(revision>0),
 booking_id uuid NOT NULL REFERENCES public.rab_served_segments,
 payout_id uuid NOT NULL REFERENCES public.rent_buddy_monthly_payouts,
 disposition text NOT NULL CHECK(disposition IN ('unresolved','platform_funded','provider_responsibility')),
 reference text NOT NULL CHECK(length(trim(reference)) BETWEEN 1 AND 500),
 recorded_by uuid NOT NULL, recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(payment_id,revision)
);
ALTER TABLE public.rab_payout_responsibility ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rab_payout_responsibility FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.rab_payout_responsibility TO service_role;

-- This decision records responsibility only. Payment, payout and tip ledgers
-- each keep their original history. The refund worker never consults this table.
CREATE FUNCTION public.rab_record_payout_responsibility(p_actor uuid,p_booking uuid,p_payment uuid,p_payout uuid,
 p_revision integer,p_disposition text,p_reference text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE previous public.rab_payout_responsibility; latest integer;
BEGIN
 IF p_actor IS NULL OR p_revision IS NULL OR p_revision<1 OR p_disposition IS NULL
   OR p_disposition NOT IN ('unresolved','platform_funded','provider_responsibility')
   OR nullif(trim(p_reference),'') IS NULL OR length(p_reference)>500 THEN RAISE EXCEPTION 'invalid_decision'; END IF;
 PERFORM FROM public.rent_buddy_bookings WHERE id=p_booking FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'unverified_payout'; END IF;
 SELECT * INTO previous FROM public.rab_payout_responsibility WHERE payment_id=p_payment AND revision=p_revision;
 IF FOUND THEN
   IF (previous.recorded_by,previous.disposition,previous.reference,previous.payout_id,previous.booking_id)
     IS DISTINCT FROM (p_actor,p_disposition,trim(p_reference),p_payout,p_booking) THEN RAISE EXCEPTION 'decision_conflict'; END IF;
   RETURN p_revision;
 END IF;
 PERFORM FROM public.rent_buddy_bookings b JOIN public.rab_served_segments s ON s.booking_id=b.id
   JOIN public.rent_buddy_booking_payments p ON p.booking_id=b.id
   JOIN public.rent_buddy_monthly_payouts po ON po.id=p.payout_id AND p.id=ANY(po.booking_payment_ids)
   WHERE b.id=p_booking AND p.id=p_payment AND po.id=p_payout AND po.state='paid' FOR SHARE OF p,po;
 IF NOT FOUND THEN RAISE EXCEPTION 'unverified_payout'; END IF;
 SELECT coalesce(max(revision),0) INTO latest FROM public.rab_payout_responsibility WHERE payment_id=p_payment;
 IF p_revision<>latest+1 THEN RAISE EXCEPTION 'decision_conflict'; END IF;
 INSERT INTO public.rab_payout_responsibility(payment_id,revision,booking_id,payout_id,disposition,reference,recorded_by)
   VALUES(p_payment,p_revision,p_booking,p_payout,p_disposition,trim(p_reference),p_actor);
 RETURN p_revision;
END $$;
REVOKE ALL ON FUNCTION public.rab_record_payout_responsibility(uuid,uuid,uuid,uuid,integer,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_record_payout_responsibility(uuid,uuid,uuid,uuid,integer,text,text) TO service_role;
CREATE OR REPLACE FUNCTION public.rab_payment_case_evidence(p_booking uuid) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT public.rab_base_payment_case_evidence(p_booking)||jsonb_build_object(
  'followup',(SELECT jsonb_build_object('owner',owner_id,'nextUpdate',next_update) FROM public.rab_finance_followups WHERE booking_id=p_booking),
  'corrections',coalesce((SELECT jsonb_agg(transaction_id ORDER BY linked_at,transaction_id) FROM public.rab_finance_corrective_links WHERE booking_id=p_booking),'[]'),
  'payoutDecisions',coalesce((SELECT jsonb_agg(jsonb_build_object('paymentId',d.payment_id,'payoutId',d.payout_id,
    'revision',d.revision,'disposition',d.disposition,'reference',d.reference,'recordedAt',d.recorded_at,'recordedBy',d.recorded_by)
    ORDER BY d.payment_id,d.revision) FROM public.rab_payout_responsibility d WHERE d.booking_id=p_booking),'[]'));
$$;
COMMIT;
