BEGIN;

-- A quote revision belongs to a (logical request, Buddy) pair. Existing rows and
-- receipts keep their recorded revisions. Both issuing triggers already lock the
-- Buddy and predecessor before allocating a revision.
CREATE FUNCTION public.rab_next_quote_version(p_request uuid,p_buddy uuid)
RETURNS integer LANGUAGE sql VOLATILE SET search_path=pg_catalog,public AS $$
  SELECT coalesce(max(rab_quote_version),0)+1 FROM public.rent_buddy_bookings
  WHERE rab_request_id=p_request AND buddy_id=p_buddy
$$;
REVOKE ALL ON FUNCTION public.rab_next_quote_version(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_next_quote_version(uuid,uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.rab_apply_quote_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE prior public.rent_buddy_bookings;
BEGIN
  IF (NEW.rab_quote_version IS NOT NULL OR (TG_OP='UPDATE' AND OLD.rab_quote_version IS NOT NULL))
    AND current_user IN ('anon','authenticated') THEN RAISE EXCEPTION 'server_booking_required'; END IF;
  IF TG_OP='INSERT' THEN
    -- Cut over older clients only when the fixed-appointment integration is ready.
    IF NEW.rab_quote_version IS NULL AND NEW.start_time IS NOT NULL AND NEW.category<>'layover' AND
       EXISTS(SELECT FROM public.feature_flags WHERE flag='rent_buddy_exact_appointments_required' AND enabled)
      THEN RAISE EXCEPTION 'appointment_review_required'; END IF;
    IF NEW.rab_quote_version IS NOT NULL AND
       (NEW.rab_quote_version<>1 OR NEW.rab_generation<>0 OR NEW.rab_accepted_version IS NOT NULL
        OR NEW.reviewed_total_minor IS NULL OR NEW.status<>'requested' OR NEW.start_time IS NULL
        OR NEW.rab_starts_at IS NULL OR NEW.rab_zone IS NULL OR nullif(btrim(NEW.rab_meeting_label),'') IS NULL
        OR NEW.rab_starts_at AT TIME ZONE NEW.rab_zone <> NEW.booking_date+NEW.start_time) THEN
      RAISE EXCEPTION 'invalid_appointment_quote';
    END IF;
    IF NEW.rab_quote_version IS NOT NULL THEN
      PERFORM pg_advisory_xact_lock_shared(4025,1);
      PERFORM public.rab_assert_party_fence(NEW.traveler_id,NEW.buddy_id,NEW.rab_party_fence);
      PERFORM pg_advisory_xact_lock(hashtextextended(NEW.buddy_id::text,4023));
      PERFORM pg_advisory_xact_lock(hashtextextended(NEW.traveler_id::text || NEW.rab_terms_digest,4024));
      PERFORM 1 FROM public.rent_buddy_profiles WHERE id=NEW.buddy_id FOR SHARE;
      IF NEW.package_id IS NOT NULL THEN PERFORM 1 FROM public.rent_buddy_packages WHERE id=NEW.package_id FOR SHARE; END IF;
      PERFORM 1 FROM public.rab_provider_evidence WHERE buddy_id=NEW.buddy_id AND source_version=NEW.rab_provider_version FOR SHARE;
      IF NOT FOUND THEN RAISE EXCEPTION 'inventory_refresh_required'; END IF;
      IF NEW.rab_proof_expires IS NULL OR NEW.rab_proof_expires<=extract(epoch FROM clock_timestamp()) THEN RAISE EXCEPTION 'inventory_refresh_required'; END IF;
      PERFORM 1 FROM public.rab_inventory_batches s WHERE s.viewer_id=NEW.traveler_id AND s.terms_digest=NEW.rab_terms_digest
        AND s.source_version=NEW.rab_source_version AND s.issued_at<=extract(epoch FROM clock_timestamp())
        AND s.expires_at>extract(epoch FROM clock_timestamp()) FOR SHARE;
      IF NOT FOUND OR NOT EXISTS(SELECT FROM jsonb_array_elements(public.rab_read_inventory(NEW.traveler_id,NEW.rab_terms_digest)->'candidates') c WHERE c->>'id'=NEW.buddy_id::text) THEN RAISE EXCEPTION 'inventory_refresh_required'; END IF;
    END IF;
    IF NEW.rab_quote_version IS NOT NULL THEN
      NEW.rab_request_id := NEW.id;
      IF NEW.rab_supersedes IS NOT NULL THEN
        SELECT * INTO STRICT prior FROM public.rent_buddy_bookings WHERE id=NEW.rab_supersedes FOR UPDATE;
        IF prior.rab_request_id IS NULL OR prior.status NOT IN ('requested','declined','cancelled_by_buddy','expired')
          OR prior.rab_starts_at<=clock_timestamp()
          OR (prior.rab_quote_version,prior.rab_generation) IS DISTINCT FROM (NEW.rab_expected_quote,NEW.rab_expected_generation)
          OR (NEW.traveler_id,NEW.rab_terms_digest,NEW.rab_starts_at,NEW.rab_zone,NEW.rab_meeting_label,
              NEW.duration_h,NEW.group_size,NEW.city,NEW.category,NEW.trip_id,NEW.country_code)
            IS DISTINCT FROM (prior.traveler_id,prior.rab_terms_digest,prior.rab_starts_at,prior.rab_zone,prior.rab_meeting_label,
              prior.duration_h,prior.group_size,prior.city,prior.category,prior.trip_id,prior.country_code)
          OR EXISTS (SELECT FROM public.rent_buddy_bookings q JOIN public.rab_action_receipts a
             ON a.booking_id=q.id WHERE q.rab_request_id=prior.rab_request_id AND a.action='confirm' AND a.buddy_id=NEW.buddy_id)
          THEN RAISE EXCEPTION 'cannot_reissue_quote'; END IF;
        NEW.rab_request_id := prior.rab_request_id;
        NEW.rab_quote_version := public.rab_next_quote_version(NEW.rab_request_id,NEW.buddy_id);
        NEW.rab_generation := prior.rab_generation;
        IF prior.status='requested' THEN
          UPDATE public.rent_buddy_bookings SET status='declined',rab_quote_retired=true,rab_accepted_version=NULL WHERE id=prior.id;
        END IF;
      END IF;
    ELSIF NEW.rab_supersedes IS NOT NULL OR NEW.rab_request_id IS NOT NULL THEN
      RAISE EXCEPTION 'invalid_appointment_quote';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.rab_quote_version IS NULL THEN
    IF NEW.rab_quote_version IS NOT NULL THEN RAISE EXCEPTION 'legacy_quote_not_reviewed'; END IF;
    RETURN NEW;
  END IF;
  IF (NEW.rab_open_key,NEW.rab_open_digest,NEW.rab_request_id,NEW.rab_supersedes,NEW.rab_expected_quote,NEW.rab_expected_generation) IS DISTINCT FROM
    (OLD.rab_open_key,OLD.rab_open_digest,OLD.rab_request_id,OLD.rab_supersedes,OLD.rab_expected_quote,OLD.rab_expected_generation) OR NEW.rab_quote_version IS NULL OR
    (NEW.traveler_id,NEW.booking_date,NEW.start_time,NEW.duration_h,NEW.group_size,NEW.city,NEW.category,
     NEW.rab_meeting_label,NEW.rab_zone,NEW.rab_starts_at,NEW.rab_terms_digest) IS DISTINCT FROM
    (OLD.traveler_id,OLD.booking_date,OLD.start_time,OLD.duration_h,OLD.group_size,OLD.city,OLD.category,
     OLD.rab_meeting_label,OLD.rab_zone,OLD.rab_starts_at,OLD.rab_terms_digest) THEN
    RAISE EXCEPTION 'immutable_appointment_terms';
  END IF;
  IF (NEW.buddy_id,NEW.package_id,NEW.total_usd,NEW.reviewed_total_minor,NEW.trip_id,NEW.country_code,
      NEW.payment_mode,NEW.expires_at) IS DISTINCT FROM
     (OLD.buddy_id,OLD.package_id,OLD.total_usd,OLD.reviewed_total_minor,OLD.trip_id,OLD.country_code,
      OLD.payment_mode,OLD.expires_at) THEN RAISE EXCEPTION 'immutable_appointment_terms'; END IF;
  IF NEW.rab_quote_version<>OLD.rab_quote_version THEN
    NEW.rab_quote_version := OLD.rab_quote_version+1;
    NEW.rab_accepted_version := NULL;
  END IF;
  IF OLD.status NOT IN ('scheduled','confirmed','in_progress') AND NEW.status IN ('scheduled','confirmed','in_progress') THEN
    IF NEW.rab_accepted_version IS DISTINCT FROM NEW.rab_quote_version OR NOT EXISTS (
      SELECT FROM public.rab_action_receipts r WHERE r.booking_id=NEW.id AND r.buddy_id=NEW.buddy_id
      AND r.actor_id=NEW.traveler_id AND r.action='confirm' AND r.quote_version=NEW.rab_quote_version
      AND r.generation=OLD.rab_generation) THEN RAISE EXCEPTION 'traveler_consent_required'; END IF;
  END IF;
  IF OLD.status IN ('scheduled','confirmed') AND NEW.status='cancelled_by_buddy' AND NOT EXISTS(
    SELECT FROM public.rab_action_receipts r WHERE r.booking_id=OLD.id AND r.buddy_id=OLD.buddy_id
    AND r.generation=OLD.rab_generation AND r.action='release'
  ) THEN RAISE EXCEPTION 'appointment_action_required'; END IF;
  RETURN NEW;
END;
$$;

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

CREATE OR REPLACE FUNCTION public.rab_guard_late_rescue() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE b public.rent_buddy_bookings; c public.rab_late_rescues; stamp timestamptz;
BEGIN
  IF NEW.rab_quote_version IS NULL AND NEW.rab_rescue_of IS NULL THEN RETURN NEW; END IF;
  IF TG_OP='UPDATE' AND (NEW.rab_rescue_of,NEW.rab_rescue_revision) IS DISTINCT FROM
    (OLD.rab_rescue_of,OLD.rab_rescue_revision) THEN RAISE EXCEPTION 'immutable_appointment_terms'; END IF;
  IF TG_OP='UPDATE' AND NEW.status IS DISTINCT FROM OLD.status AND OLD.status IN ('scheduled','confirmed') AND NEW.status NOT IN ('disputed') AND
     EXISTS(SELECT FROM public.rab_late_rescues WHERE offer_id=OLD.id AND outcome='waiting' AND NOT withdrawn) THEN
    -- Only the rescue transaction can end the delayed assignment. Service was
    -- never verified, and a one-sided start cannot attest to a meetup.
    RAISE EXCEPTION 'rescue_review_required';
  END IF;
  IF TG_OP='INSERT' AND NEW.rab_supersedes IS NOT NULL AND EXISTS(
    SELECT FROM public.rent_buddy_bookings WHERE id=NEW.rab_supersedes AND rab_rescue_of IS NOT NULL AND confirmed_at IS NULL)
    THEN RAISE EXCEPTION 'rescue_changed'; END IF;
  IF TG_OP='UPDATE' AND OLD.status='requested' AND NEW.status IN ('scheduled','confirmed') AND
    NEW.rab_supersedes IS NOT NULL AND EXISTS(SELECT FROM public.rab_late_rescues previous JOIN public.rent_buddy_bookings q ON q.id=previous.offer_id
      WHERE q.rab_request_id=NEW.rab_request_id AND previous.withdrawn AND (previous.outcome='closed' OR previous.outcome='waiting' AND previous.cutoff<=public.rab_rescue_now()))
    THEN RAISE EXCEPTION 'rescue_changed'; END IF;
  IF NEW.rab_rescue_of IS NULL THEN RETURN NEW; END IF;
  IF TG_OP='UPDATE' AND NOT (OLD.status='requested' AND
    (NEW.status IN ('scheduled','confirmed') OR NEW.rab_accepted_version IS DISTINCT FROM OLD.rab_accepted_version AND NEW.rab_accepted_version IS NOT NULL))
    THEN RETURN NEW; END IF;
  SELECT * INTO b FROM public.rent_buddy_bookings WHERE id=NEW.rab_rescue_of AND traveler_id=NEW.traveler_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'rescue_changed'; END IF;
  SELECT * INTO c FROM public.rab_late_rescues WHERE offer_id=b.id FOR UPDATE;
  stamp:=public.rab_rescue_now();
  IF NOT FOUND OR c.outcome<>'waiting' OR c.revision IS DISTINCT FROM NEW.rab_rescue_revision OR
    c.generation<>b.rab_generation OR b.started_at IS NOT NULL OR (b.status NOT IN ('scheduled','confirmed') AND NOT(c.withdrawn AND b.status IN ('cancelled','cancelled_by_buddy'))) OR
    NEW.expires_at<=stamp OR stamp<b.rab_starts_at OR stamp>=c.cutoff OR NEW.rab_starts_at<=stamp OR NEW.rab_starts_at>c.cutoff OR
    NEW.rab_starts_at+NEW.duration_h*interval '1 hour'>c.hard_return_at OR
    NEW.duration_h>b.duration_h OR NEW.rab_terms_digest IS NULL OR NEW.rab_quote_version IS NULL OR
    NEW.rab_supersedes IS NOT NULL OR
    (NEW.trip_id,NEW.country_code,NEW.group_size,NEW.city,NEW.category,NEW.rab_meeting_label,NEW.rab_zone)
    IS DISTINCT FROM (b.trip_id,b.country_code,b.group_size,b.city,b.category,b.rab_meeting_label,b.rab_zone)
    OR NOT EXISTS(SELECT FROM public.rab_inventory_batches orig JOIN public.rab_inventory_batches alt
      ON alt.viewer_id=orig.viewer_id WHERE orig.viewer_id=b.traveler_id AND orig.terms_digest=b.rab_terms_digest
      AND alt.terms_digest=NEW.rab_terms_digest AND orig.terms-'start'-'end'=alt.terms-'start'-'end')
    OR EXISTS(SELECT FROM public.rent_buddy_bookings q JOIN public.rab_action_receipts r ON r.booking_id=q.id
      WHERE q.rab_request_id=b.rab_request_id AND q.id<>NEW.id AND r.action='confirm' AND r.buddy_id=NEW.buddy_id)
    THEN RAISE EXCEPTION 'rescue_changed'; END IF;
  IF TG_OP='INSERT' THEN
    NEW.expires_at:=least(NEW.expires_at,NEW.rab_starts_at,to_timestamp(NEW.rab_proof_expires));
    NEW.rab_request_id:=b.rab_request_id; NEW.rab_generation:=b.rab_generation+1;
    NEW.rab_quote_version:=public.rab_next_quote_version(b.rab_request_id,NEW.buddy_id);
  ELSIF EXISTS (SELECT FROM public.rent_buddy_bookings newer
      WHERE newer.rab_request_id=NEW.rab_request_id AND newer.buddy_id=NEW.buddy_id
        AND newer.rab_quote_version>NEW.rab_quote_version) THEN
    RAISE EXCEPTION 'rescue_changed';
  ELSIF NEW.status IN ('scheduled','confirmed') THEN
    PERFORM public.rab_end_unserved(b,'replaced',NEW.id,'replacement_confirmed');
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.rab_recovery_snapshot(p_viewer uuid, p_offer uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public AS $$
DECLARE
  logical_request uuid;
  current_offer public.rent_buddy_bookings;
  inventory jsonb;
  candidates jsonb;
  mode text;
BEGIN
  SELECT rab_request_id INTO logical_request FROM public.rent_buddy_bookings
    WHERE id=p_offer AND traveler_id=p_viewer;
  IF logical_request IS NULL THEN RETURN NULL; END IF;
  SELECT current.* INTO STRICT current_offer FROM public.rent_buddy_bookings current
    WHERE current.rab_request_id=logical_request AND current.traveler_id=p_viewer
      AND (current.rab_rescue_of IS NULL OR current.confirmed_at IS NOT NULL)
      AND NOT EXISTS (SELECT FROM public.rent_buddy_bookings successor
        WHERE successor.rab_supersedes=current.id
           OR (successor.rab_rescue_of=current.id AND successor.confirmed_at IS NOT NULL));
  IF current_offer.id<>p_offer THEN RETURN jsonb_build_object('currentOfferId',current_offer.id); END IF;

  IF current_offer.rab_starts_at > statement_timestamp() THEN
    IF current_offer.status IN ('scheduled','confirmed') THEN mode:='preview';
    ELSIF current_offer.status IN ('requested','declined','expired','cancelled_by_buddy') THEN mode:='review';
    END IF;
  END IF;
  IF mode IS NULL THEN RETURN jsonb_build_object('currentOfferId',p_offer,'mode','closed'); END IF;

  inventory:=public.rab_read_inventory(p_viewer,current_offer.rab_terms_digest);
  IF inventory IS NOT NULL THEN
    SELECT coalesce(jsonb_agg(c ORDER BY c->>'id'),'[]'::jsonb) INTO candidates
    FROM jsonb_array_elements(inventory->'candidates') c
    WHERE NOT EXISTS (
      SELECT FROM public.rent_buddy_bookings b JOIN public.rab_action_receipts r ON r.booking_id=b.id
      WHERE b.rab_request_id=logical_request AND r.action='confirm' AND r.buddy_id=(c->>'id')::uuid
    );
    inventory:=jsonb_set(inventory,'{candidates}',candidates);
  END IF;
  RETURN jsonb_build_object('currentOfferId',p_offer,'mode',mode,
    'termsDigest',current_offer.rab_terms_digest,'quoteVersion',current_offer.rab_quote_version,
    'generation',current_offer.rab_generation,'zone',current_offer.rab_zone,
    'meetingLabel',current_offer.rab_meeting_label,'inventory',inventory);
END;
$$;

COMMIT;
