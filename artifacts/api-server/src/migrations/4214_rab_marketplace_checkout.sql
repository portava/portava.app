BEGIN;
ALTER TABLE public.rent_buddy_bookings ADD COLUMN rab_market_offer_terms jsonb;
CREATE UNIQUE INDEX rab_one_open_market_offer ON public.rent_buddy_bookings(offer_id)
  WHERE offer_id IS NOT NULL AND rab_market_offer_terms IS NOT NULL AND status='requested' AND NOT rab_quote_retired;
CREATE FUNCTION public.rab_market_offer_terms(p_actor uuid,p_offer uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,public SET TimeZone='UTC' AS $$
  SELECT jsonb_build_object('offer',o.id,'request',r.id,'buddy',o.buddy_profile_id,'city',r.city,'country',r.country_code,
    'category',r.category,'party',r.group_size,'totalMinor',round(o.proposed_price_usd*100),'paymentMode',o.payment_mode,
    'startsAt',o.proposed_start,'endsAt',o.proposed_end,'desiredDate',r.desired_date,'desiredTime',r.desired_time,
    'durationMinutes',r.duration_minutes,'meetingPlace',o.meetup_location,'message',o.message,
    'includedServices',o.included_services,'addonsOffered',o.addons_offered)
  FROM public.rent_buddy_offers o JOIN public.rent_buddy_requests r ON r.id=o.request_id
  WHERE o.id=p_offer AND r.traveler_id=p_actor AND r.status='open' AND o.status='pending'
    AND (o.expires_at IS NULL OR o.expires_at>public.rab_rescue_now())
    AND (r.expires_at IS NULL OR r.expires_at>public.rab_rescue_now());
$$;
CREATE FUNCTION public.rab_market_checkout() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE terms jsonb;
BEGIN
  IF TG_OP='UPDATE' AND OLD.rab_market_offer_terms IS NOT NULL AND NEW.offer_id IS NULL THEN RAISE EXCEPTION 'market_offer_changed'; END IF;
  IF NEW.offer_id IS NULL THEN RETURN NEW; END IF;
  -- Historical rows keep their original receipts and support lifecycle.
  IF TG_OP='UPDATE' AND OLD.rab_market_offer_terms IS NULL THEN RETURN NEW; END IF;
  IF TG_OP='UPDATE' AND (NEW.rab_market_offer_terms,NEW.offer_id,NEW.request_id) IS DISTINCT FROM
      (OLD.rab_market_offer_terms,OLD.offer_id,OLD.request_id) THEN RAISE EXCEPTION 'market_offer_changed'; END IF;
  IF TG_OP='UPDATE' AND (OLD.status<>'requested' OR NEW.status NOT IN ('scheduled','confirmed')) THEN RETURN NEW; END IF;
  PERFORM 1 FROM public.rent_buddy_requests WHERE id=NEW.request_id FOR UPDATE;
  PERFORM 1 FROM public.rent_buddy_offers WHERE id=NEW.offer_id FOR UPDATE;
  terms:=public.rab_market_offer_terms(NEW.traveler_id,NEW.offer_id);
  IF terms IS NULL OR terms IS DISTINCT FROM NEW.rab_market_offer_terms OR NEW.rab_quote_version IS NULL
    OR (TG_OP='INSERT' AND NEW.status<>'requested') OR NEW.rab_terms_digest IS NULL OR NEW.rab_starts_at IS NULL
    OR (terms->>'buddy')::uuid IS DISTINCT FROM NEW.buddy_id OR (terms->>'request')::uuid IS DISTINCT FROM NEW.request_id
    OR (terms->>'city',terms->>'category',terms->>'paymentMode') IS DISTINCT FROM (NEW.city,NEW.category::text,NEW.payment_mode::text)
    OR (terms->>'country' IS NOT NULL AND terms->>'country' IS DISTINCT FROM NEW.country_code)
    OR coalesce((terms->>'party')::int,1) IS DISTINCT FROM NEW.group_size OR (terms->>'totalMinor')::bigint IS DISTINCT FROM NEW.reviewed_total_minor
    OR (terms->>'meetingPlace' IS NOT NULL AND trim(terms->>'meetingPlace') IS DISTINCT FROM NEW.rab_meeting_label)
    OR (terms->>'startsAt' IS NOT NULL AND (terms->>'startsAt')::timestamptz IS DISTINCT FROM NEW.rab_starts_at)
    OR (terms->>'endsAt' IS NOT NULL AND (terms->>'endsAt')::timestamptz IS DISTINCT FROM NEW.rab_starts_at+NEW.duration_h*interval '1 hour')
    OR (terms->>'startsAt' IS NULL AND ((terms->>'desiredDate' IS NOT NULL AND (terms->>'desiredDate')::date IS DISTINCT FROM NEW.booking_date)
      OR (terms->>'desiredTime' IS NOT NULL AND (terms->>'desiredTime')::time IS DISTINCT FROM NEW.start_time)))
    OR (terms->>'endsAt' IS NULL AND terms->>'durationMinutes' IS NOT NULL AND (terms->>'durationMinutes')::numeric<>NEW.duration_h*60)
    THEN RAISE EXCEPTION 'market_offer_changed'; END IF;
  IF TG_OP='UPDATE' THEN
    UPDATE public.rent_buddy_offers SET status='accepted',accepted_booking_id=NEW.id,updated_at=now() WHERE id=NEW.offer_id;
    UPDATE public.rent_buddy_offers SET status='declined',updated_at=now() WHERE request_id=NEW.request_id AND id<>NEW.offer_id AND status='pending';
    UPDATE public.rent_buddy_requests SET status='matched',updated_at=now() WHERE id=NEW.request_id;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER rab_market_checkout BEFORE INSERT OR UPDATE OF status,offer_id,request_id,rab_market_offer_terms ON public.rent_buddy_bookings
  FOR EACH ROW EXECUTE FUNCTION public.rab_market_checkout();
REVOKE ALL ON FUNCTION public.rab_market_offer_terms(uuid,uuid),public.rab_market_checkout() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_market_offer_terms(uuid,uuid),public.rab_market_checkout() TO service_role;
COMMIT;
