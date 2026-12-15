BEGIN;
-- Keep the payer attestation and its immutable, local no-effect receipt together.
CREATE TABLE public.rab_unsubmitted_releases (
 booking_id uuid PRIMARY KEY REFERENCES public.rent_buddy_bookings(id),
 operation uuid NOT NULL UNIQUE REFERENCES public.rab_payer_reservations(operation),
 coordinator uuid NOT NULL,effect text NOT NULL,UNIQUE(coordinator,effect),
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE public.rab_unsubmitted_releases ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rab_unsubmitted_releases FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.rab_withdraw_unsubmitted(p_actor uuid,p_booking uuid,p_operation uuid,p_approval text,p_review text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE b public.rent_buddy_bookings; r public.rab_payer_reservations; prior public.rab_unsubmitted_releases;
BEGIN
 -- Attestation, reserve, execution and checkout acquire this same booking lock.
 SELECT * INTO b FROM public.rent_buddy_bookings WHERE id=p_booking FOR UPDATE;
 SELECT * INTO r FROM public.rab_payer_reservations WHERE booking_id=p_booking AND operation=p_operation AND issuer=p_actor;
 IF NOT FOUND OR r.payer IS DISTINCT FROM b.traveler_id OR NOT EXISTS(
  SELECT FROM public.rab_source_contracts c WHERE c.kind='central_payer' AND c.subject=r.payer AND c.principal=p_actor
  AND c.market=b.city AND b.category=ANY(c.services) AND c.enabled FOR SHARE)
 THEN RAISE EXCEPTION 'payer_source_not_authorized'; END IF;
 IF (p_approval,p_review) IS DISTINCT FROM (r.approval,r.review) THEN RAISE EXCEPTION 'operation_key_conflict'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(r.coordinator::text||':'||r.effect,4110));
 SELECT * INTO prior FROM public.rab_unsubmitted_releases WHERE booking_id=b.id;
 IF NOT FOUND THEN
  IF b.status IS DISTINCT FROM 'requested' OR coalesce(b.payment_status::text,'unknown') NOT IN ('not_required','unpaid')
   OR r.review IS DISTINCT FROM (public.rab_owner_review(r.coordinator,b.id)->>'review')
   OR EXISTS(SELECT FROM public.rab_owner_operations WHERE booking_id=b.id)
   OR EXISTS(SELECT FROM public.rent_buddy_booking_payments WHERE booking_id=b.id)
   OR EXISTS(SELECT FROM public.rab_action_receipts WHERE booking_id=b.id AND action='confirm')
   OR EXISTS(SELECT FROM public.rab_payer_reservations WHERE (booking_id=b.id OR (coordinator=r.coordinator AND effect=r.effect)) AND operation<>r.operation)
  THEN RAISE EXCEPTION 'unsubmitted_absence_not_proved'; END IF;
  INSERT INTO public.rab_unsubmitted_releases(booking_id,operation,coordinator,effect) VALUES(b.id,r.operation,r.coordinator,r.effect) RETURNING * INTO prior;
  INSERT INTO public.rab_owner_absences(issuer,booking_id,operation) VALUES(r.coordinator,b.id,r.operation) ON CONFLICT DO NOTHING;
 END IF;
 IF prior.operation<>r.operation THEN RAISE EXCEPTION 'operation_key_conflict'; END IF;
 RETURN jsonb_build_object('state','no_effect','booking',b.id,'operation',r.operation,'effect',r.effect,'payer',r.payer,
  'currency',r.currency,'amountMinor',r.amount_minor,'review',r.review,'recordedAt',prior.recorded_at);
END; $$;
REVOKE ALL ON FUNCTION public.rab_withdraw_unsubmitted(uuid,uuid,uuid,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_withdraw_unsubmitted(uuid,uuid,uuid,text,text) TO service_role;

CREATE FUNCTION public.rab_guard_abandoned_booking() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE booking uuid;
BEGIN
 IF TG_TABLE_NAME='rent_buddy_bookings' THEN booking:=NEW.id; ELSE booking:=NEW.booking_id; END IF;
 PERFORM 1 FROM public.rent_buddy_bookings WHERE id=booking FOR UPDATE;
 IF TG_TABLE_NAME='rab_payer_reservations' THEN
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.coordinator::text||':'||NEW.effect,4110));
  IF EXISTS(SELECT FROM public.rab_unsubmitted_releases WHERE coordinator=NEW.coordinator AND effect=NEW.effect)
   THEN RAISE EXCEPTION 'original_effect_abandoned'; END IF;
 END IF;
 IF EXISTS(SELECT FROM public.rab_unsubmitted_releases WHERE booking_id=booking) THEN RAISE EXCEPTION 'original_effect_abandoned'; END IF;
 RETURN NEW;
END; $$;
CREATE TRIGGER rab_guard_abandoned_attestation BEFORE INSERT ON public.rab_payer_reservations
 FOR EACH ROW EXECUTE FUNCTION public.rab_guard_abandoned_booking();
CREATE TRIGGER rab_abandoned_checkout_guard BEFORE INSERT ON public.rent_buddy_booking_payments
 FOR EACH ROW EXECUTE FUNCTION public.rab_guard_abandoned_booking();
CREATE TRIGGER rab_guard_abandoned_assignment BEFORE UPDATE OF status ON public.rent_buddy_bookings
 FOR EACH ROW WHEN(OLD.status IS DISTINCT FROM NEW.status AND NEW.status IN ('confirmed','scheduled','in_progress','completed'))
 EXECUTE FUNCTION public.rab_guard_abandoned_booking();
REVOKE ALL ON FUNCTION public.rab_guard_abandoned_booking() FROM PUBLIC,anon,authenticated,service_role;

ALTER FUNCTION public.rab_attest_payer_reservation(uuid,uuid,uuid,uuid,uuid,text,text,text,text,bigint,text,timestamptz) RENAME TO rab_record_payer_attestation;
REVOKE ALL ON FUNCTION public.rab_record_payer_attestation(uuid,uuid,uuid,uuid,uuid,text,text,text,text,bigint,text,timestamptz) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.rab_attest_payer_reservation(p_actor uuid,p_booking uuid,p_operation uuid,p_coordinator uuid,
 p_payer uuid,p_effect text,p_review text,p_reservation text,p_approval text,p_amount bigint,p_currency text,p_until timestamptz)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE result text;
BEGIN
 result:=public.rab_record_payer_attestation(p_actor,p_booking,p_operation,p_coordinator,p_payer,p_effect,p_review,
   p_reservation,p_approval,p_amount,p_currency,p_until);
 IF EXISTS(SELECT FROM public.rab_unsubmitted_releases WHERE booking_id=p_booking) THEN RETURN 'no_effect'; END IF;
 RETURN result;
END; $$;
REVOKE ALL ON FUNCTION public.rab_attest_payer_reservation(uuid,uuid,uuid,uuid,uuid,text,text,text,text,bigint,text,timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_attest_payer_reservation(uuid,uuid,uuid,uuid,uuid,text,text,text,text,bigint,text,timestamptz) TO service_role;
COMMIT;
