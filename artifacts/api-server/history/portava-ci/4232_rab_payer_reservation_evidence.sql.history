BEGIN;

ALTER TABLE public.rab_source_contracts DROP CONSTRAINT rab_source_contracts_kind_check;
ALTER TABLE public.rab_source_contracts ADD CHECK (kind IN ('provider','inventory','coordinator','central_payer'));

-- The payer owner attests an exclusive allowance for collection by RAB's existing
-- payment owner. This record never credits a balance or creates an intent.
CREATE TABLE public.rab_payer_reservations (
 operation uuid PRIMARY KEY,
 booking_id uuid NOT NULL REFERENCES public.rent_buddy_bookings(id),
 issuer uuid NOT NULL, coordinator uuid NOT NULL CHECK (coordinator <> issuer),
 payer uuid NOT NULL, effect text NOT NULL, review text NOT NULL,
 reservation text NOT NULL, approval text NOT NULL, amount_minor bigint NOT NULL,
 currency text NOT NULL CHECK (currency='USD'), valid_until timestamptz NOT NULL,
 recorded_at timestamptz NOT NULL DEFAULT now(), UNIQUE(issuer,reservation)
);
ALTER TABLE public.rab_payer_reservations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rab_payer_reservations FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.rab_payer_reservations TO service_role;

CREATE FUNCTION public.rab_attest_payer_reservation(p_actor uuid,p_booking uuid,p_operation uuid,p_coordinator uuid,
 p_payer uuid,p_effect text,p_review text,p_reservation text,p_approval text,p_amount bigint,p_currency text,p_until timestamptz)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE b public.rent_buddy_bookings; old public.rab_payer_reservations; offer jsonb;
BEGIN
 SELECT * INTO b FROM public.rent_buddy_bookings WHERE id=p_booking FOR UPDATE;
 IF b.id IS NULL OR p_payer IS DISTINCT FROM b.traveler_id OR p_actor=p_coordinator OR NOT EXISTS (
   SELECT FROM public.rab_source_contracts WHERE kind='central_payer' AND enabled AND principal=p_actor
   AND subject=b.traveler_id AND market=b.city AND b.category=ANY(services) FOR SHARE)
 THEN RAISE EXCEPTION 'payer_source_not_authorized'; END IF;
 SELECT * INTO old FROM public.rab_payer_reservations WHERE operation=p_operation;
 IF FOUND THEN
   IF (old.issuer,old.booking_id,old.coordinator,old.payer,old.effect,old.review,old.reservation,old.approval,old.amount_minor,old.currency,old.valid_until)
     IS DISTINCT FROM (p_actor,p_booking,p_coordinator,p_payer,p_effect,p_review,p_reservation,p_approval,p_amount,p_currency,p_until)
   THEN RAISE EXCEPTION 'operation_key_conflict'; END IF;
   RETURN 'recorded';
 END IF;
 offer:=public.rab_owner_review(p_coordinator,p_booking);
 IF p_review IS DISTINCT FROM offer->>'review' OR offer->>'accepted' IS DISTINCT FROM 'true' OR b.status<>'requested'
    OR p_currency IS DISTINCT FROM 'USD' OR p_amount IS DISTINCT FROM b.reviewed_total_minor OR NOT isfinite(p_until)
    OR p_until<=public.rab_rescue_now() OR b.expires_at<=public.rab_rescue_now()
    OR NOT (length(trim(p_effect)) BETWEEN 1 AND 160 AND length(trim(p_reservation)) BETWEEN 1 AND 160 AND length(trim(p_approval)) BETWEEN 1 AND 160)
 THEN RAISE EXCEPTION 'fresh_payer_approval_required'; END IF;
 IF EXISTS(SELECT FROM public.rab_owner_absences WHERE issuer=p_coordinator AND booking_id=p_booking AND operation=p_operation)
 THEN RETURN 'no_effect'; END IF;
 INSERT INTO public.rab_payer_reservations(operation,booking_id,issuer,coordinator,payer,effect,review,reservation,approval,amount_minor,currency,valid_until)
 VALUES (p_operation,p_booking,p_actor,p_coordinator,p_payer,p_effect,p_review,p_reservation,p_approval,p_amount,p_currency,p_until);
 RETURN 'recorded';
END $$;

CREATE FUNCTION public.rab_require_payer_evidence() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT EXISTS (
    SELECT FROM public.rab_payer_reservations r
    JOIN public.rent_buddy_bookings b ON b.id=r.booking_id
    JOIN public.rab_source_contracts c ON c.kind='central_payer' AND c.subject=r.payer AND c.principal=r.issuer
    AND c.market=b.city AND b.category=ANY(c.services) AND c.enabled
    WHERE (r.operation,r.booking_id,r.coordinator,r.payer,r.effect,r.review,r.reservation,r.approval,r.amount_minor,r.valid_until)
     = (NEW.id,NEW.booking_id,NEW.issuer,NEW.payer,NEW.effect,NEW.review,NEW.reservation,NEW.approval,NEW.amount_minor,NEW.valid_until)
    AND r.valid_until>public.rab_rescue_now() FOR SHARE OF c)
 THEN RAISE EXCEPTION 'payer_evidence_required'; END IF;
 IF EXISTS(SELECT FROM public.rent_buddy_booking_payments WHERE booking_id=NEW.booking_id)
 THEN RAISE EXCEPTION 'prior_payment_requires_reconciliation'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER rab_verify_reserved_payer BEFORE INSERT OR UPDATE OF state ON public.rab_owner_operations
 FOR EACH ROW WHEN (NEW.state IN ('held','executing')) EXECUTE FUNCTION public.rab_require_payer_evidence();

-- Both payment creation and owner execution lock the booking first. Pending
-- and historical attempts continue to reconcile through the ordinary webhook.
CREATE FUNCTION public.rab_check_coordinated_charge() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE op public.rab_owner_operations; b public.rent_buddy_bookings;
BEGIN
 SELECT * INTO STRICT b FROM public.rent_buddy_bookings WHERE id=NEW.booking_id FOR UPDATE;
 SELECT * INTO op FROM public.rab_owner_operations WHERE booking_id=b.id AND state IN ('held','executing','confirmed')
 ORDER BY generation DESC,quote DESC LIMIT 1;
 IF NOT FOUND THEN RETURN NEW; END IF;
 IF op.state<>'confirmed' OR b.status NOT IN ('scheduled','confirmed') OR NOT EXISTS(
   SELECT FROM public.rab_payer_reservations r WHERE r.operation=op.id AND r.amount_minor=NEW.amount_minor
   AND r.currency=NEW.currency AND r.payer=b.traveler_id AND r.amount_minor=NEW.service_minor)
 THEN RAISE EXCEPTION 'fresh_payer_approval_required'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER rab_coordinated_charge BEFORE INSERT ON public.rent_buddy_booking_payments
 FOR EACH ROW EXECUTE FUNCTION public.rab_check_coordinated_charge();

CREATE FUNCTION public.rab_reconcile_owner_operation(p_issuer uuid,p_booking uuid,p_operation uuid) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE owner_state jsonb;
BEGIN
 owner_state:=public.rab_owner_action(p_issuer,p_booking,p_operation,'read',NULL);
 IF owner_state->>'state' IN ('unknown','no_effect') THEN RETURN owner_state; END IF;
 RETURN owner_state||jsonb_build_object('paymentStatus',(SELECT payment_status FROM public.rent_buddy_bookings WHERE id=p_booking),
  'attempts',coalesce((SELECT jsonb_agg(jsonb_build_object('id',id,'state',state,'currency',currency,'capturedMinor',amount_captured_minor,
    'refundedMinor',amount_refunded_minor) ORDER BY attempt_no) FROM public.rent_buddy_booking_payments WHERE booking_id=p_booking),'[]'::jsonb));
END $$;
REVOKE ALL ON FUNCTION public.rab_attest_payer_reservation(uuid,uuid,uuid,uuid,uuid,text,text,text,text,bigint,text,timestamptz),
 public.rab_require_payer_evidence(),public.rab_check_coordinated_charge(),public.rab_reconcile_owner_operation(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_attest_payer_reservation(uuid,uuid,uuid,uuid,uuid,text,text,text,text,bigint,text,timestamptz),
 public.rab_reconcile_owner_operation(uuid,uuid,uuid) TO service_role;
COMMIT;
