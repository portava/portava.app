BEGIN;
CREATE OR REPLACE FUNCTION public.rab_quote_action(p_actor uuid,p_booking uuid,p_buddy uuid,p_quote integer,
  p_generation integer,p_action text,p_key text,p_version bigint DEFAULT NULL,p_valid_until bigint DEFAULT NULL,p_provider bigint DEFAULT NULL,p_party jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE b public.rent_buddy_bookings; profile public.rent_buddy_profiles; pkg public.rent_buddy_packages;
  past public.rab_action_receipts; result jsonb; current_price numeric; latest bigint; now_s bigint;
BEGIN
  result:=public.rab_replay_quote_action(p_actor,p_booking,p_buddy,p_quote,p_generation,p_action,p_key);
  IF result IS NOT NULL THEN RETURN result; END IF;
  -- Fact writers retire open offers. Acquire their locks before the offer row
  -- so a revocation and a confirmation serialize without waiting on each other.
  SELECT * INTO STRICT b FROM public.rent_buddy_bookings WHERE id=p_booking;
  IF p_action IN ('accept','confirm') THEN
    PERFORM pg_advisory_xact_lock_shared(4025,1);
    PERFORM public.rab_assert_party_fence(b.traveler_id,b.buddy_id,p_party);
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(b.buddy_id::text,4023));
  PERFORM pg_advisory_xact_lock(hashtextextended(b.traveler_id::text || b.rab_terms_digest,4024));
  SELECT * INTO STRICT profile FROM public.rent_buddy_profiles WHERE id=b.buddy_id FOR SHARE;
  IF b.package_id IS NOT NULL THEN PERFORM 1 FROM public.rent_buddy_packages WHERE id=b.package_id FOR SHARE; END IF;
  SELECT * INTO STRICT b FROM public.rent_buddy_bookings WHERE id=p_booking FOR UPDATE;
  IF (p_action='confirm' AND b.traveler_id<>p_actor) OR (p_action<>'confirm' AND profile.user_id<>p_actor) THEN
    RAISE EXCEPTION 'booking_party_required';
  END IF;
  SELECT * INTO past FROM public.rab_action_receipts WHERE actor_id=p_actor AND booking_id=p_booking AND buddy_id=p_buddy
    AND quote_version=p_quote AND generation=p_generation AND action=p_action LIMIT 1;
  IF FOUND THEN
    INSERT INTO public.rab_action_receipts VALUES(p_actor,p_key,p_booking,p_buddy,p_quote,p_generation,p_action,past.receipt);
    RETURN jsonb_build_object('receipt',past.receipt,'replayed',true);
  END IF;
  IF b.rab_quote_version IS NULL OR (b.buddy_id,b.rab_quote_version,b.rab_generation)
    IS DISTINCT FROM (p_buddy,p_quote,p_generation) THEN RAISE EXCEPTION 'stale_appointment_quote'; END IF;
  IF p_action='release' THEN
    IF b.status NOT IN ('scheduled','confirmed') OR clock_timestamp()>=b.rab_starts_at THEN RAISE EXCEPTION 'cannot_release_assignment'; END IF;
  ELSE
    IF b.status<>'requested' OR b.rab_quote_retired OR b.expires_at IS NULL OR b.expires_at<=clock_timestamp() OR extract(epoch FROM b.rab_starts_at)<floor(extract(epoch FROM clock_timestamp())) THEN RAISE EXCEPTION 'stale_appointment_quote'; END IF;
  END IF;
  IF p_action IN ('accept','confirm') THEN
    PERFORM 1 FROM public.rab_provider_evidence WHERE buddy_id=p_buddy AND source_version=p_provider FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'inventory_refresh_required'; END IF;
    IF profile.verified IS NOT TRUE OR profile.status<>'active' OR profile.admin_status<>'active' OR profile.risk_hold IS DISTINCT FROM false THEN RAISE EXCEPTION 'buddy_unavailable'; END IF;
    IF EXISTS(SELECT FROM public.blocks WHERE (blocker_id=b.traveler_id AND blocked_id=profile.user_id) OR
      (blocker_id=profile.user_id AND blocked_id=b.traveler_id)) THEN RAISE EXCEPTION 'buddy_unavailable'; END IF;
    IF b.rab_market_offer_terms IS NOT NULL THEN
      IF public.rab_market_offer_terms(b.traveler_id,b.offer_id) IS DISTINCT FROM b.rab_market_offer_terms THEN RAISE EXCEPTION 'market_offer_changed'; END IF;
      current_price:=(b.rab_market_offer_terms->>'totalMinor')::numeric/100;
    ELSIF b.package_id IS NULL THEN current_price := round(profile.hourly_rate_usd*b.duration_h,2);
    ELSE
      SELECT * INTO pkg FROM public.rent_buddy_packages WHERE id=b.package_id AND buddy_id=b.buddy_id AND is_active AND admin_review_status='approved' FOR SHARE;
      IF NOT FOUND OR pkg.category<>b.category OR pkg.duration_h<>b.duration_h OR pkg.max_group<b.group_size THEN RAISE EXCEPTION 'booking_terms_changed'; END IF;
      current_price := pkg.price_usd;
    END IF;
    IF current_price IS DISTINCT FROM b.total_usd OR current_price*100 IS DISTINCT FROM b.reviewed_total_minor THEN RAISE EXCEPTION 'booking_terms_changed'; END IF;
    IF b.rab_terms_digest IS NOT NULL THEN
      SELECT source_version INTO latest FROM public.rab_inventory_batches WHERE viewer_id=b.traveler_id AND terms_digest=b.rab_terms_digest FOR SHARE;
      now_s:=floor(extract(epoch FROM clock_timestamp()));
      IF NOT EXISTS(SELECT FROM jsonb_array_elements(public.rab_read_inventory(b.traveler_id,b.rab_terms_digest)->'candidates') c WHERE c->>'id'=p_buddy::text) THEN RAISE EXCEPTION 'schedule_or_inventory_changed'; END IF;
      IF p_version IS NULL OR latest IS DISTINCT FROM p_version OR p_valid_until IS NULL OR now_s>=p_valid_until THEN RAISE EXCEPTION 'inventory_refresh_required'; END IF;
    END IF;
  END IF;
  IF p_action='confirm' AND b.rab_accepted_version IS DISTINCT FROM p_quote THEN RAISE EXCEPTION 'buddy_consent_required'; END IF;
  result := jsonb_build_object('bookingId',b.rab_request_id,'offerId',b.id,'buddyId',p_buddy,'quoteVersion',p_quote,
    'generation',CASE WHEN p_action IN ('confirm','release') THEN p_generation+1 ELSE p_generation END,
    'totalMinor',b.reviewed_total_minor,'currency','USD','action',p_action,'expiresAt',b.expires_at,'recordedAt',clock_timestamp());
  INSERT INTO public.rab_action_receipts VALUES(p_actor,p_key,p_booking,p_buddy,p_quote,p_generation,p_action,result);
  IF p_action='accept' THEN UPDATE public.rent_buddy_bookings SET rab_accepted_version=p_quote WHERE id=p_booking;
  ELSIF p_action='withdraw' THEN UPDATE public.rent_buddy_bookings SET rab_quote_version=p_quote+1,status='declined' WHERE id=p_booking;
  ELSIF p_action='release' THEN
    UPDATE public.message_thread_members SET left_at=clock_timestamp() WHERE thread_id=b.telegraph_thread_id AND user_id=profile.user_id AND left_at IS NULL;
    UPDATE public.rent_buddy_bookings SET rab_quote_version=p_quote+1,rab_generation=p_generation+1,
    status='cancelled_by_buddy',rab_quote_retired=true,cancelled_at=clock_timestamp() WHERE id=p_booking;
  ELSE UPDATE public.rent_buddy_bookings SET rab_generation=p_generation+1,status='scheduled',confirmed_at=clock_timestamp() WHERE id=p_booking;
  END IF;
  INSERT INTO public.rab_appointment_notices(offer_id,quote_version,generation,action,recipient)
    VALUES(p_booking,p_quote,(result->>'generation')::integer,p_action,
      CASE WHEN p_action='confirm' THEN profile.user_id ELSE b.traveler_id END);
  INSERT INTO public.buddy_booking_events(booking_id,actor_user_id,event,from_status,to_status,metadata)
    SELECT p_booking,p_actor,'appointment_'||p_action,b.status,status,result FROM public.rent_buddy_bookings WHERE id=p_booking;
  RETURN jsonb_build_object('receipt',result,'replayed',false);
END;
$$;
CREATE OR REPLACE FUNCTION public.rab_retire_catalog_offers() RETURNS trigger
SECURITY DEFINER LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF TG_TABLE_NAME='rent_buddy_profiles' THEN
    UPDATE public.rent_buddy_bookings SET rab_quote_retired=true,rab_accepted_version=NULL
    WHERE buddy_id=NEW.id AND rab_quote_version IS NOT NULL AND status='requested' AND NOT rab_quote_retired
      AND (NOT NEW.verified OR NEW.status<>'active' OR NEW.admin_status<>'active' OR NEW.risk_hold
           OR (package_id IS NULL AND rab_market_offer_terms IS NULL AND NEW.hourly_rate_usd IS DISTINCT FROM OLD.hourly_rate_usd));
  ELSE
    UPDATE public.rent_buddy_bookings SET rab_quote_retired=true,rab_accepted_version=NULL
    WHERE package_id=OLD.id AND rab_quote_version IS NOT NULL AND status='requested' AND NOT rab_quote_retired;
  END IF;
  RETURN NULL;
END;
$$;
CREATE OR REPLACE FUNCTION public.rab_check_reviewed_booking_terms() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  pkg public.rent_buddy_packages%ROWTYPE;
  hourly numeric;
BEGIN
  IF NEW.reviewed_total_minor IS NULL THEN RETURN NEW; END IF;
  IF NEW.reviewed_total_minor <> NEW.total_usd * 100 THEN
    RAISE EXCEPTION 'booking_terms_changed' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.rab_market_offer_terms IS NOT NULL THEN
    IF NEW.offer_id IS NULL OR NEW.package_id IS NOT NULL OR public.rab_market_offer_terms(NEW.traveler_id,NEW.offer_id) IS DISTINCT FROM NEW.rab_market_offer_terms
      OR (NEW.rab_market_offer_terms->>'totalMinor')::bigint IS DISTINCT FROM NEW.reviewed_total_minor THEN RAISE EXCEPTION 'market_offer_changed'; END IF;
  ELSIF NEW.package_id IS NOT NULL THEN
    SELECT * INTO pkg FROM public.rent_buddy_packages WHERE id = NEW.package_id FOR SHARE;
    IF NOT FOUND OR pkg.is_active IS NOT TRUE OR pkg.admin_review_status IS DISTINCT FROM 'approved'
       OR pkg.buddy_id IS DISTINCT FROM NEW.buddy_id OR pkg.price_usd IS DISTINCT FROM NEW.total_usd
       OR pkg.duration_h IS DISTINCT FROM NEW.duration_h OR pkg.category IS DISTINCT FROM NEW.category
       OR NEW.group_size NOT BETWEEN 1 AND coalesce(pkg.max_group, 1) THEN
      RAISE EXCEPTION 'booking_terms_changed' USING ERRCODE = 'P0001';
    END IF;
  ELSE
    SELECT hourly_rate_usd INTO hourly FROM public.rent_buddy_profiles WHERE id = NEW.buddy_id FOR SHARE;
    IF hourly IS NULL OR round(hourly * NEW.duration_h, 2) IS DISTINCT FROM NEW.total_usd THEN
      RAISE EXCEPTION 'booking_terms_changed' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
COMMIT;
