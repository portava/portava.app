BEGIN;
-- Capture the quote that both parties accepted. Older service records keep
-- their recorded decisions. Historical prices are never reconstructed.
CREATE TABLE public.rab_accepted_segment_terms (
 booking_id uuid PRIMARY KEY REFERENCES public.rent_buddy_bookings,
 buddy_id uuid NOT NULL REFERENCES public.rent_buddy_profiles,
 quote_version integer NOT NULL, basis text NOT NULL CHECK(basis IN ('timed','fixed')),
 seconds integer NOT NULL CHECK(seconds>0), quoted_minor bigint NOT NULL CHECK(quoted_minor>=0),
 currency text NOT NULL CHECK(currency='USD'), accepted_at timestamptz NOT NULL
);
ALTER TABLE public.rab_accepted_segment_terms ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rab_accepted_segment_terms FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.rab_accepted_segment_terms TO service_role;
CREATE FUNCTION public.rab_pin_segment_terms() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF OLD.status='requested' AND NEW.status IN ('confirmed','scheduled') AND NEW.rab_quote_version IS NOT NULL THEN
   INSERT INTO public.rab_accepted_segment_terms VALUES(NEW.id,NEW.buddy_id,NEW.rab_quote_version,
     CASE WHEN NEW.package_id IS NULL AND NEW.offer_id IS NULL THEN 'timed' ELSE 'fixed' END,
     (NEW.duration_h*3600)::integer,NEW.reviewed_total_minor,'USD',NEW.confirmed_at);
 END IF;
 RETURN NULL;
END $$;
CREATE TRIGGER rab_pin_segment_terms AFTER UPDATE OF status ON public.rent_buddy_bookings
 FOR EACH ROW EXECUTE FUNCTION public.rab_pin_segment_terms();
REVOKE ALL ON FUNCTION public.rab_pin_segment_terms() FROM PUBLIC,anon,authenticated,service_role;

-- Propose the delivered pretax component for Finance. No funds move here.
CREATE FUNCTION public.rab_segment_allocation(p_booking uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public AS $$
DECLARE terms public.rab_accepted_segment_terms; segment public.rab_served_segments; meet public.rab_rescue_meetups;
 payment public.rent_buddy_booking_payments; count_payments integer; value_minor bigint; commission bigint;
 base_minor bigint; delivered_seconds numeric; allocation_basis text;
BEGIN
 SELECT * INTO terms FROM public.rab_accepted_segment_terms WHERE booking_id=p_booking;
 IF NOT FOUND THEN RETURN jsonb_build_object('state','finance_review','reason','accepted_terms_unavailable'); END IF;
 SELECT * INTO segment FROM public.rab_served_segments WHERE booking_id=p_booking AND buddy_id=terms.buddy_id;
 SELECT * INTO meet FROM public.rab_rescue_meetups WHERE offer_id=p_booking AND verified_at=segment.began_at;
 IF NOT FOUND OR meet.total_minor IS DISTINCT FROM terms.quoted_minor OR meet.seconds>terms.seconds THEN
   RETURN jsonb_build_object('state','finance_review','reason','verified_delivery_unavailable'); END IF;
 SELECT count(*) INTO count_payments FROM public.rent_buddy_booking_payments WHERE booking_id=p_booking AND state NOT IN ('failed','canceled');
 SELECT * INTO payment FROM public.rent_buddy_booking_payments WHERE booking_id=p_booking AND state IN ('succeeded','partially_refunded','refunded');
 IF count_payments<>1 OR NOT FOUND OR payment.currency<>terms.currency OR payment.amount_minor-payment.tip_minor<>terms.quoted_minor
   OR payment.commission_bps<>1000 THEN
   RETURN jsonb_build_object('state','finance_review','reason','pretax_breakdown_unverified'); END IF;
 base_minor:=payment.service_minor;
 delivered_seconds:=greatest(0,extract(epoch FROM segment.ended_at-segment.began_at));
 IF segment.agreed_minor IS NOT NULL AND segment.reason='handoff' AND payment.tax_minor=0 AND payment.payer_fee_minor=0 THEN
   value_minor:=segment.agreed_minor; allocation_basis:='agreed_handoff';
 ELSIF segment.reason='handoff' THEN
   RETURN jsonb_build_object('state','finance_review','reason','handoff_allocation_unverified');
 ELSIF terms.basis='timed' THEN
   value_minor:=round(base_minor*least(delivered_seconds,meet.seconds)/meet.seconds); allocation_basis:='verified_time';
 ELSIF segment.agreed_minor=terms.quoted_minor AND segment.reason='session_ended' THEN
   value_minor:=base_minor; allocation_basis:='completed_fixed_segment';
 ELSE RETURN jsonb_build_object('state','finance_review','reason','milestones_unallocated');
 END IF;
 IF value_minor IS NULL OR value_minor>base_minor THEN RETURN jsonb_build_object('state','finance_review','reason','allocation_out_of_range'); END IF;
 commission:=round(value_minor::numeric/10);
 RETURN jsonb_build_object('state','calculated','basis',allocation_basis,'paymentId',payment.id,'buddyId',terms.buddy_id,
   'quoteVersion',terms.quote_version,'currency',terms.currency,'acceptedSeconds',meet.seconds,'deliveredSeconds',delivered_seconds,
   'acceptedServiceMinor',base_minor,'deliveredServiceMinor',value_minor,'undeliveredServiceMinor',base_minor-value_minor,
   'commissionMinor',commission,'serviceEarningsMinor',value_minor-commission,
   'tipDesignatedMinor',payment.tip_minor,'tipRecipient',payment.recipient_party_id);
END $$;
REVOKE ALL ON FUNCTION public.rab_segment_allocation(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_segment_allocation(uuid) TO service_role;
CREATE FUNCTION public.rab_check_segment_allocation() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE allocation jsonb:=public.rab_segment_allocation(NEW.booking_id);
BEGIN
 IF allocation->>'state'='calculated' AND NEW.due_minor<>(allocation->>'deliveredServiceMinor')::bigint THEN
   RAISE EXCEPTION 'segment_terms_changed';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER rab_check_segment_allocation BEFORE INSERT ON public.rab_segment_decisions
 FOR EACH ROW EXECUTE FUNCTION public.rab_check_segment_allocation();
REVOKE ALL ON FUNCTION public.rab_check_segment_allocation() FROM PUBLIC,anon,authenticated;
ALTER FUNCTION public.rab_payment_case_evidence(uuid) RENAME TO rab_payment_case_with_responsibility;
CREATE FUNCTION public.rab_payment_case_evidence(p_booking uuid) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT public.rab_payment_case_with_responsibility(p_booking)||jsonb_build_object('allocation',public.rab_segment_allocation(p_booking));
$$;
REVOKE ALL ON FUNCTION public.rab_payment_case_evidence(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_payment_case_evidence(uuid) TO service_role;
COMMIT;
