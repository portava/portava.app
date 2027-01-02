BEGIN;
-- A private code records both parties' agreement to the remaining service
-- duration and the frozen total. The booking keeps its original price and
-- reserved end. Only the verified instant starts the paid-service clock.
CREATE TABLE public.rab_rescue_meetups (
  offer_id uuid PRIMARY KEY REFERENCES public.rent_buddy_bookings(id), generation integer NOT NULL,
  case_revision integer NOT NULL, seconds integer NOT NULL CHECK(seconds>0), total_minor bigint NOT NULL,
  code_hash bytea NOT NULL, expires_at timestamptz NOT NULL, failures integer NOT NULL DEFAULT 0,
  verified_at timestamptz
);
ALTER TABLE public.rab_rescue_meetups ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rab_rescue_meetups FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE ON public.rab_rescue_meetups TO service_role;

CREATE FUNCTION public.rab_meetup_terms(p_actor uuid,p_offer uuid,p_generation integer,p_revision integer,p_seconds integer,p_total bigint,p_code text)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE b public.rent_buddy_bookings; c public.rab_late_rescues; m public.rab_rescue_meetups;
  owner_id uuid; stamp timestamptz; expires timestamptz; code text;
BEGIN
  SELECT bk.* INTO b FROM public.rent_buddy_bookings bk JOIN public.rent_buddy_profiles p ON p.id=bk.buddy_id
    WHERE bk.id=p_offer AND ((p_code IS NULL AND bk.traveler_id=p_actor) OR (p_code IS NOT NULL AND p.user_id=p_actor)) FOR UPDATE OF bk;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
  SELECT * INTO c FROM public.rab_late_rescues WHERE offer_id=b.id FOR UPDATE;
  SELECT * INTO m FROM public.rab_rescue_meetups WHERE offer_id=b.id FOR UPDATE;
  IF m.verified_at IS NOT NULL AND p_code IS NOT NULL AND (p_generation,p_revision,p_seconds,p_total)
    IS NOT DISTINCT FROM (m.generation,m.case_revision,m.seconds,m.total_minor) AND m.code_hash=sha256(convert_to(p_code,'UTF8')) THEN
    RETURN jsonb_build_object('verifiedAt',m.verified_at,'seconds',m.seconds); END IF;
  IF b.rab_quote_version IS NULL OR b.status NOT IN ('scheduled','confirmed') OR b.started_at IS NOT NULL OR b.rab_quote_retired
    OR (c.offer_id IS NULL AND b.rab_rescue_of IS NULL AND NOT EXISTS(SELECT FROM public.rab_rescue_policy_at(b.city,b.category,b.rab_starts_at)))
    OR (c.offer_id IS NOT NULL AND (c.outcome<>'waiting' OR c.withdrawn)) OR
    (b.rab_generation,coalesce(c.revision,0),b.reviewed_total_minor) IS DISTINCT FROM (p_generation,p_revision,p_total)
    OR p_seconds IS NULL OR p_seconds<=0 OR p_seconds>b.duration_h*3600 THEN RAISE EXCEPTION 'rescue_changed'; END IF;
  PERFORM public.rab_assert_party_fence(b.traveler_id,b.buddy_id,b.rab_party_fence);
  PERFORM 1 FROM public.rab_provider_evidence WHERE buddy_id=b.buddy_id AND source_version=b.rab_provider_version
    AND expires_at>extract(epoch FROM public.rab_rescue_now()) FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'inventory_refresh_required'; END IF;
  PERFORM 1 FROM public.rab_inventory_batches WHERE viewer_id=b.traveler_id AND terms_digest=b.rab_terms_digest
    AND source_version=b.rab_source_version AND expires_at>extract(epoch FROM public.rab_rescue_now()) AND public.rab_criteria_approved(terms) FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'inventory_refresh_required'; END IF;
  stamp:=public.rab_rescue_now();
  expires:=least(stamp+interval '3 minutes',c.cutoff,least(c.hard_return_at,b.rab_starts_at+b.duration_h*interval '1 hour')-make_interval(secs=>p_seconds)+interval '1 microsecond');
  IF (p_code IS NOT NULL AND stamp<b.rab_starts_at) OR stamp<b.rab_starts_at-interval '3 minutes' OR stamp>=expires THEN RAISE EXCEPTION 'duration_no_longer_fits'; END IF;
  IF p_code IS NULL THEN
    code:=upper(substr(replace(gen_random_uuid()::text,'-',''),1,12));
    INSERT INTO public.rab_rescue_meetups(offer_id,generation,case_revision,seconds,total_minor,code_hash,expires_at)
      VALUES(b.id,p_generation,p_revision,p_seconds,p_total,sha256(convert_to(code,'UTF8')),expires)
      ON CONFLICT(offer_id) DO UPDATE SET generation=excluded.generation,case_revision=excluded.case_revision,
        seconds=excluded.seconds,total_minor=excluded.total_minor,code_hash=excluded.code_hash,expires_at=excluded.expires_at,failures=0;
    RETURN jsonb_build_object('code',code,'expiresAt',expires);
  END IF;
  IF m.offer_id IS NULL OR m.expires_at<=stamp OR m.failures>=5 OR
    (m.generation,m.case_revision,m.seconds,m.total_minor) IS DISTINCT FROM (p_generation,p_revision,p_seconds,p_total)
    THEN RAISE EXCEPTION 'meetup_review_required'; END IF;
  IF m.code_hash<>sha256(convert_to(p_code,'UTF8')) THEN
    UPDATE public.rab_rescue_meetups SET failures=failures+1 WHERE offer_id=b.id;
    RETURN jsonb_build_object('error','invalid_meetup_code');
  END IF;
  UPDATE public.rab_rescue_meetups SET verified_at=stamp WHERE offer_id=b.id;
  UPDATE public.rab_late_rescues SET outcome='met',closed_at=stamp WHERE offer_id=b.id;
  UPDATE public.rent_buddy_bookings SET status='in_progress',started_at=stamp WHERE id=b.id;
  INSERT INTO public.buddy_booking_events(booking_id,actor_user_id,event,from_status,to_status,metadata)
    VALUES(b.id,p_actor,'verified_meetup',b.status,'in_progress',jsonb_build_object('seconds',p_seconds,'totalMinor',p_total,'generation',p_generation));
  RETURN jsonb_build_object('verifiedAt',stamp,'seconds',p_seconds);
END $$;

CREATE FUNCTION public.rab_guard_rescue_start() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF NEW.rab_quote_version IS NULL THEN RETURN NEW; END IF;
  IF (NEW.rab_rescue_of IS NOT NULL OR EXISTS(SELECT FROM public.rab_late_rescues WHERE offer_id=NEW.id)
    OR EXISTS(SELECT FROM public.rab_rescue_policy_at(NEW.city,NEW.category,NEW.rab_starts_at))) AND NOT EXISTS (
      SELECT FROM public.rab_rescue_meetups WHERE offer_id=NEW.id AND generation=NEW.rab_generation AND verified_at=NEW.started_at)
    THEN RAISE EXCEPTION 'meetup_review_required'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER rab_guard_rescue_start BEFORE UPDATE OF status ON public.rent_buddy_bookings
FOR EACH ROW WHEN (NEW.status='in_progress' AND OLD.status IS DISTINCT FROM NEW.status) EXECUTE FUNCTION public.rab_guard_rescue_start();

CREATE FUNCTION public.rab_meetup_summary(p_actor uuid,p_offer uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT jsonb_build_object('available',b.rab_rescue_of IS NOT NULL OR c.offer_id IS NOT NULL OR policy.version IS NOT NULL,
    'seconds',CASE WHEN m.verified_at IS NOT NULL OR (m.expires_at>public.rab_rescue_now() AND m.case_revision=coalesce(c.revision,0) AND m.failures<5) THEN m.seconds END,
    'totalMinor',b.reviewed_total_minor,'expiresAt',m.expires_at,'verifiedAt',m.verified_at)
  FROM public.rent_buddy_bookings b JOIN public.rent_buddy_profiles p ON p.id=b.buddy_id
  LEFT JOIN LATERAL public.rab_rescue_policy_at(b.city,b.category,b.rab_starts_at) policy ON true
  LEFT JOIN public.rab_late_rescues c ON c.offer_id=b.id
  LEFT JOIN public.rab_rescue_meetups m ON m.offer_id=b.id AND m.generation=b.rab_generation
  WHERE b.id=p_offer AND b.rab_quote_version IS NOT NULL AND (b.traveler_id=p_actor OR p.user_id=p_actor);
$$;
REVOKE ALL ON FUNCTION public.rab_meetup_terms(uuid,uuid,integer,integer,integer,bigint,text),public.rab_guard_rescue_start(),
  public.rab_meetup_summary(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_meetup_terms(uuid,uuid,integer,integer,integer,bigint,text),
  public.rab_meetup_summary(uuid,uuid) TO service_role;
COMMIT;
