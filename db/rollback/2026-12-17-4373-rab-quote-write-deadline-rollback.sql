-- Restore 4259's rab_quote_action. Receipts, events, notices and bookings are preserved and
-- keep replaying. The late-write defect returns with it, so reapply 4373 as soon as possible.
-- ORDER: first deploy an API that does not require 4373; one that does is refused and writes
-- nothing. Reverse 4374 before running this file.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
BEGIN
  IF EXISTS (SELECT FROM pg_trigger WHERE tgrelid='public.rent_buddy_bookings'::regclass
             AND tgname='rab_use_cash_response' AND NOT tgisinternal) THEN
    RAISE EXCEPTION 'Roll back 4374 before 4373';
  END IF;
  IF (SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') FROM pg_proc
       WHERE oid='public.rab_quote_action(uuid,uuid,uuid,integer,integer,text,text,bigint,bigint,bigint,jsonb)'::regprocedure) IS DISTINCT FROM '6912d63c177c570017ccd59b3f9f30d102ddba91f33bb25e6abc87fb795d37d7' THEN
    RAISE EXCEPTION 'Unexpected installed definition for public.rab_quote_action';
  END IF;
END
$guard$;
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
  ELSIF p_action='withdraw' THEN UPDATE public.rent_buddy_bookings SET rab_accepted_version=NULL,status='declined' WHERE id=p_booking;
  ELSIF p_action='release' THEN
    UPDATE public.message_thread_members SET left_at=clock_timestamp() WHERE thread_id=b.telegraph_thread_id AND user_id=profile.user_id AND left_at IS NULL;
    UPDATE public.rent_buddy_bookings SET rab_accepted_version=NULL,rab_generation=p_generation+1,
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
-- Keep the planner and the installed protections in the same transaction.
DELETE FROM public.schema_migration_ledger WHERE filename='4373_rab_quote_write_deadline.sql';
COMMIT;
