BEGIN;
-- The coordinator's Finance authority must exclusively reserve funds first.
-- This owner stores a binding to that reservation and never creates spendable funds.
CREATE TABLE public.rab_owner_absences (
  issuer uuid NOT NULL,booking_id uuid NOT NULL REFERENCES public.rent_buddy_bookings(id),operation uuid NOT NULL,
  fenced_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(issuer,booking_id,operation)
);
ALTER TABLE public.rab_owner_absences ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rab_owner_absences FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT ON public.rab_owner_absences TO service_role;
CREATE TABLE public.rab_owner_operations (
  id uuid PRIMARY KEY, issuer uuid NOT NULL, payer uuid NOT NULL, booking_id uuid NOT NULL REFERENCES public.rent_buddy_bookings(id),
  effect text NOT NULL CHECK(length(effect) BETWEEN 1 AND 160), review text NOT NULL,
  quote integer NOT NULL, generation integer NOT NULL, buddy uuid NOT NULL, amount_minor bigint NOT NULL,
  reservation text NOT NULL CHECK(length(reservation) BETWEEN 1 AND 200), approval text NOT NULL CHECK(length(approval) BETWEEN 1 AND 200),
  valid_until timestamptz NOT NULL, state text NOT NULL CHECK(state IN ('held','executing','confirmed','no_effect')),
  receipt jsonb, UNIQUE(issuer,effect), UNIQUE(issuer,reservation)
);
CREATE UNIQUE INDEX rab_one_owner_reservation ON public.rab_owner_operations(booking_id) WHERE state IN ('held','executing');
CREATE UNIQUE INDEX rab_one_owner_effect ON public.rab_owner_operations(booking_id,quote,generation) WHERE state='confirmed';
ALTER TABLE public.rab_owner_operations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rab_owner_operations FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT,UPDATE(state,receipt) ON public.rab_owner_operations TO service_role;
CREATE FUNCTION public.rab_owner_review(p_issuer uuid,p_booking uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public SET timezone='UTC' AS $$
DECLARE b public.rent_buddy_bookings; terms jsonb; acceptance jsonb;
BEGIN
  SELECT * INTO b FROM public.rent_buddy_bookings WHERE id=p_booking;
  IF b.id IS NULL OR b.rab_quote_version IS NULL OR NOT EXISTS(SELECT FROM public.rab_source_contracts
    WHERE kind='coordinator' AND subject=b.traveler_id AND principal=p_issuer AND enabled AND market=b.city AND b.category=ANY(services) FOR SHARE)
    THEN RAISE EXCEPTION 'source_not_authorized'; END IF;
  SELECT receipt INTO acceptance FROM public.rab_action_receipts WHERE booking_id=b.id AND buddy_id=b.buddy_id AND action='accept'
    AND quote_version=b.rab_quote_version AND generation=b.rab_generation ORDER BY action_key LIMIT 1;
  terms:=jsonb_build_object('bookingId',b.rab_request_id,'offerId',b.id,'buddyId',b.buddy_id,'payer',b.traveler_id,'quoteVersion',b.rab_quote_version,
    'generation',b.rab_generation,'amountMinor',b.reviewed_total_minor,'currency','USD','startsAt',b.rab_starts_at,
    'durationHours',b.duration_h,'market',b.city,'service',b.category,'packageId',b.package_id,'party',b.group_size,
    'meetingPlace',b.rab_meeting_label,'termsDigest',b.rab_terms_digest,'sourceVersion',b.rab_source_version,
    'providerVersion',b.rab_provider_version,'marketOffer',b.rab_market_offer_terms,'partyFence',b.rab_party_fence);
  RETURN jsonb_build_object('terms',terms,'review',encode(sha256(convert_to(terms::text,'UTF8')),'hex'),'status',b.status,
    'accepted',b.rab_accepted_version=b.rab_quote_version AND acceptance IS NOT NULL AND NOT b.rab_quote_retired,
    'active',b.status IN ('scheduled','confirmed','in_progress'));
END $$;
CREATE FUNCTION public.rab_owner_reserve(p_issuer uuid,p_id uuid,p_booking uuid,p_effect text,p_review text,p_reservation text,
  p_approval text,p_amount bigint,p_currency text,p_until timestamptz) RETURNS text LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE b public.rent_buddy_bookings; op public.rab_owner_operations; view jsonb;
BEGIN
  SELECT * INTO b FROM public.rent_buddy_bookings WHERE id=p_booking FOR UPDATE;
  view:=public.rab_owner_review(p_issuer,p_booking);
  IF EXISTS(SELECT FROM public.rab_owner_absences WHERE issuer=p_issuer AND booking_id=p_booking AND operation=p_id) THEN RETURN 'no_effect'; END IF;
  SELECT * INTO op FROM public.rab_owner_operations WHERE id=p_id;
  IF FOUND THEN
    IF (op.issuer,op.booking_id,op.effect,op.review,op.reservation,op.approval,op.amount_minor,op.valid_until,'USD'::text) IS DISTINCT FROM
        (p_issuer,p_booking,p_effect,p_review,p_reservation,p_approval,p_amount,p_until,p_currency) THEN RAISE EXCEPTION 'operation_key_conflict'; END IF;
    RETURN op.state;
  END IF;
  IF p_review IS DISTINCT FROM view->>'review' OR view->>'accepted' IS DISTINCT FROM 'true' OR b.status<>'requested'
    OR p_amount IS DISTINCT FROM b.reviewed_total_minor OR p_currency IS DISTINCT FROM 'USD'
    OR p_until IS NULL OR p_until<=public.rab_rescue_now() OR b.expires_at<=public.rab_rescue_now() THEN RAISE EXCEPTION 'fresh_payer_approval_required'; END IF;
  INSERT INTO public.rab_owner_operations(id,issuer,payer,booking_id,effect,review,quote,generation,buddy,amount_minor,reservation,approval,valid_until,state)
    VALUES(p_id,p_issuer,b.traveler_id,b.id,p_effect,p_review,b.rab_quote_version,b.rab_generation,b.buddy_id,p_amount,p_reservation,p_approval,p_until,'held');
  RETURN 'held';
END $$;
CREATE FUNCTION public.rab_owner_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF EXISTS(SELECT FROM public.rab_owner_operations WHERE booking_id=NEW.id AND state='held') THEN RAISE EXCEPTION 'coordinator_reservation_active'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER rab_owner_guard BEFORE UPDATE OF status ON public.rent_buddy_bookings FOR EACH ROW
WHEN(OLD.status='requested' AND NEW.status IN ('confirmed','scheduled')) EXECUTE FUNCTION public.rab_owner_guard();
CREATE FUNCTION public.rab_owner_action(p_issuer uuid,p_booking uuid,p_id uuid,p_action text,p_proof jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE b public.rent_buddy_bookings; op public.rab_owner_operations; view jsonb; result jsonb;
BEGIN
  SELECT * INTO b FROM public.rent_buddy_bookings WHERE id=p_booking FOR UPDATE;
  view:=public.rab_owner_review(p_issuer,p_booking);
  SELECT * INTO op FROM public.rab_owner_operations WHERE id=p_id AND booking_id=p_booking AND issuer=p_issuer FOR UPDATE;
  -- An unobserved reservation could still arrive; an empty read is never definitive absence.
  IF NOT FOUND THEN
    IF p_action='fence' THEN
      INSERT INTO public.rab_owner_absences(issuer,booking_id,operation) VALUES(p_issuer,p_booking,p_id) ON CONFLICT DO NOTHING;
    END IF;
    RETURN jsonb_build_object('operation',p_id,'state',CASE WHEN EXISTS(SELECT FROM public.rab_owner_absences
      WHERE issuer=p_issuer AND booking_id=p_booking AND operation=p_id) THEN 'no_effect' ELSE 'unknown' END);
  END IF;
  IF p_action='fence' AND op.state='held' THEN
    UPDATE public.rab_owner_operations SET state='no_effect' WHERE id=p_id RETURNING * INTO op;
  ELSIF p_action='execute' AND op.state='held' THEN
    IF op.review IS DISTINCT FROM view->>'review' OR view->>'accepted' IS DISTINCT FROM 'true' OR b.status<>'requested'
      OR op.valid_until<=public.rab_rescue_now() THEN RAISE EXCEPTION 'fresh_payer_approval_required'; END IF;
    UPDATE public.rab_owner_operations SET state='executing' WHERE id=p_id;
    result:=public.rab_quote_action(op.payer,b.id,op.buddy,op.quote,op.generation,'confirm','coord/'||op.id,
      (p_proof->>'version')::bigint,(p_proof->>'validUntil')::bigint,(p_proof->>'provider')::bigint,p_proof->'party');
    UPDATE public.rab_owner_operations SET state='confirmed',receipt=result->'receipt' WHERE id=p_id RETURNING * INTO op;
    view:=public.rab_owner_review(p_issuer,p_booking);
  ELSIF p_action NOT IN ('read','execute','fence') THEN RAISE EXCEPTION 'invalid_action'; END IF;
  RETURN jsonb_build_object('operation',op.id,'effect',op.effect,'state',op.state,'receipt',op.receipt,
    'currentStatus',view->>'status','currentGeneration',view->'terms'->'generation','currentlyActive',view->'active');
END $$;
REVOKE ALL ON FUNCTION public.rab_owner_review(uuid,uuid),public.rab_owner_guard(),
  public.rab_owner_reserve(uuid,uuid,uuid,text,text,text,text,bigint,text,timestamptz),public.rab_owner_action(uuid,uuid,uuid,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_owner_review(uuid,uuid),public.rab_owner_guard(),
  public.rab_owner_reserve(uuid,uuid,uuid,text,text,text,text,bigint,text,timestamptz),public.rab_owner_action(uuid,uuid,uuid,text,jsonb) TO service_role;
COMMIT;
