BEGIN;
-- No live release window is seeded. An owner-approved version applies to both
-- directions on the same booking. Historical review rows retain their identity.
CREATE TABLE public.rab_review_policies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), market text NOT NULL, service text NOT NULL,
  effective_from timestamptz NOT NULL, effective_until timestamptz, version text NOT NULL,
  approval_reference text NOT NULL CHECK(length(trim(approval_reference))>0),
  release_on_pair boolean NOT NULL, delay_seconds integer CHECK(delay_seconds>0),
  CHECK(release_on_pair OR delay_seconds IS NOT NULL), CHECK(effective_until>effective_from),
  UNIQUE(market,service,version), EXCLUDE USING gist(market WITH =, service WITH =,
    tstzrange(effective_from,effective_until,'[)') WITH &&)
);
ALTER TABLE public.rab_review_policies ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rab_review_policies FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.rab_review_policies TO service_role;
ALTER TABLE public.rent_buddy_reviews
  ADD COLUMN rab_served_from timestamptz, ADD COLUMN rab_served_until timestamptz,
  ADD COLUMN rab_policy_id uuid REFERENCES public.rab_review_policies(id);
CREATE TABLE public.rab_review_appeals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), review_id uuid NOT NULL REFERENCES public.rent_buddy_reviews(id),
  appellant uuid NOT NULL, reason text NOT NULL CHECK(length(trim(reason)) BETWEEN 1 AND 2000),
  opened_at timestamptz NOT NULL DEFAULT now(), decided_at timestamptz, decided_by uuid,
  disposition text CHECK(disposition IN ('upheld','removed')), decision_reason text,
  UNIQUE(review_id,appellant)
);
CREATE INDEX rab_review_appeal_queue ON public.rab_review_appeals(opened_at) WHERE decided_at IS NULL;
ALTER TABLE public.rab_review_appeals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rab_review_appeals FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT,UPDATE ON public.rab_review_appeals TO service_role;
CREATE INDEX rab_released_reviews_subject ON public.rent_buddy_reviews(reviewee_id,role) WHERE is_public;
CREATE INDEX rab_pending_review_release ON public.rent_buddy_reviews(blind_until,booking_id)
  WHERE NOT is_public AND moderation_status IN ('approved','auto_approved');

CREATE FUNCTION public.rab_review_right(p_actor uuid,p_booking uuid)
RETURNS TABLE(subject_id uuid,direction text,began_at timestamptz,ended_at timestamptz)
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT CASE WHEN p_actor=b.traveler_id THEN bp.user_id ELSE b.traveler_id END,
    CASE WHEN p_actor=b.traveler_id THEN 'traveler' ELSE 'buddy' END, meet.verified_at,coalesce(s.ended_at,b.completed_at)
  FROM public.rent_buddy_bookings b JOIN public.rent_buddy_profiles bp ON bp.id=b.buddy_id
  JOIN public.rab_rescue_meetups meet ON meet.offer_id=b.id AND meet.generation=b.rab_generation AND meet.verified_at=b.started_at
  LEFT JOIN public.rab_served_segments s ON s.booking_id=b.id AND s.buddy_id=b.buddy_id AND s.began_at=meet.verified_at
  WHERE b.id=p_booking AND p_actor IN (bp.user_id,b.traveler_id) AND bp.user_id<>b.traveler_id
    AND b.status IN ('completed','completed_pending_traveler_confirmation','disputed')
    AND coalesce(s.ended_at,b.completed_at)>meet.verified_at;
$$;
CREATE FUNCTION public.rab_bind_review() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE right_row record; policy public.rab_review_policies; b public.rent_buddy_bookings;
BEGIN
  SELECT * INTO STRICT b FROM public.rent_buddy_bookings WHERE id=NEW.booking_id FOR UPDATE;
  SELECT * INTO right_row FROM public.rab_review_right(NEW.reviewer_id,NEW.booking_id);
  IF NOT FOUND OR (right_row.subject_id,right_row.direction) IS DISTINCT FROM (NEW.reviewee_id,NEW.role)
    THEN RAISE EXCEPTION 'verified_segment_required'; END IF;
  SELECT * INTO policy FROM public.rab_review_policies
    WHERE market=b.city AND service=b.category AND tstzrange(effective_from,effective_until,'[)') @> right_row.ended_at;
  NEW.rab_served_from:=right_row.began_at; NEW.rab_served_until:=right_row.ended_at; NEW.rab_policy_id:=policy.id;
  NEW.is_public:=false; NEW.moderation_status:='pending_moderation';
  NEW.blind_until:=coalesce(right_row.ended_at+make_interval(secs=>policy.delay_seconds),'infinity'::timestamptz);
  RETURN NEW;
END $$;
CREATE TRIGGER rab_bind_review BEFORE INSERT ON public.rent_buddy_reviews FOR EACH ROW EXECUTE FUNCTION public.rab_bind_review();

CREATE FUNCTION public.rab_refresh_review_release(p_booking uuid) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE b public.rent_buddy_bookings; policy public.rab_review_policies; paired boolean; changed integer;
BEGIN
  SELECT * INTO STRICT b FROM public.rent_buddy_bookings WHERE id=p_booking FOR UPDATE;
  PERFORM 1 FROM public.rent_buddy_profiles WHERE id=b.buddy_id FOR UPDATE;
  SELECT count(DISTINCT role)=2 INTO paired FROM public.rent_buddy_reviews
    WHERE booking_id=p_booking AND rab_served_until IS NOT NULL;
  -- An approval received later may explicitly cover the original service date.
  UPDATE public.rent_buddy_reviews r SET rab_policy_id=p.id,
    blind_until=coalesce(r.rab_served_until+make_interval(secs=>p.delay_seconds),'infinity'::timestamptz)
    FROM public.rab_review_policies p WHERE r.booking_id=p_booking AND r.rab_policy_id IS NULL
    AND p.market=b.city AND p.service=b.category AND tstzrange(p.effective_from,p.effective_until,'[)') @> r.rab_served_until;
  WITH eligible AS (
    SELECT r.id,r.moderation_status IN ('approved','auto_approved') AND NOT EXISTS(
        SELECT FROM public.rab_review_appeals a WHERE a.review_id=r.id AND (a.decided_at IS NULL OR a.disposition='removed'))
      AND CASE WHEN r.rab_served_until IS NULL THEN r.blind_until<=now()
        ELSE p.id IS NOT NULL AND ((p.release_on_pair AND paired) OR r.blind_until<=now()) END AS visible
    FROM public.rent_buddy_reviews r LEFT JOIN public.rab_review_policies p ON p.id=r.rab_policy_id WHERE r.booking_id=p_booking
  ) UPDATE public.rent_buddy_reviews r SET is_public=coalesce(e.visible,false),
    blind_until=CASE WHEN e.visible THEN least(now(),r.blind_until) ELSE r.blind_until END
    FROM eligible e WHERE r.id=e.id AND r.is_public IS DISTINCT FROM coalesce(e.visible,false);
  SELECT count(*) INTO changed FROM public.rent_buddy_reviews WHERE booking_id=p_booking;
  IF changed>0 THEN
    UPDATE public.rent_buddy_profiles bp SET average_rating=q.avg,review_count=q.n FROM (
      SELECT coalesce(round(avg(rating),2),0) avg,count(*) n FROM public.rent_buddy_reviews r
      JOIN public.rent_buddy_profiles owner ON owner.user_id=r.reviewee_id
      WHERE owner.id=b.buddy_id AND r.role='traveler' AND r.is_public AND r.blind_until<=now()
      AND r.moderation_status IN ('approved','auto_approved')) q WHERE bp.id=b.buddy_id;
  END IF;
END $$;
CREATE FUNCTION public.rab_review_changed() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN PERFORM public.rab_refresh_review_release(NEW.booking_id); RETURN NULL; END $$;
CREATE TRIGGER rab_review_changed AFTER INSERT OR UPDATE OF moderation_status ON public.rent_buddy_reviews
  FOR EACH ROW EXECUTE FUNCTION public.rab_review_changed();
-- Remove the broad definer-view read path. Only permitted rows may reach callers.
ALTER VIEW public.buddy_reviews SET (security_invoker=true);
CREATE FUNCTION public.rab_appeal_review(p_actor uuid,p_review uuid,p_reason text) RETURNS uuid LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE r public.rent_buddy_reviews; result uuid;
BEGIN
  SELECT * INTO r FROM public.rent_buddy_reviews WHERE id=p_review;
  IF NOT FOUND OR p_actor IS NULL OR p_actor NOT IN (r.reviewer_id,r.reviewee_id)
    OR (p_actor=r.reviewee_id AND NOT r.is_public AND NOT EXISTS(SELECT FROM public.rab_review_appeals WHERE review_id=p_review AND appellant=p_actor))
    THEN RAISE EXCEPTION 'review_unavailable'; END IF;
  PERFORM 1 FROM public.rent_buddy_bookings WHERE id=r.booking_id FOR UPDATE;
  INSERT INTO public.rab_review_appeals(review_id,appellant,reason) VALUES(p_review,p_actor,p_reason)
    ON CONFLICT(review_id,appellant) DO NOTHING;
  SELECT id INTO STRICT result FROM public.rab_review_appeals WHERE review_id=p_review AND appellant=p_actor;
  PERFORM public.rab_refresh_review_release(r.booking_id); RETURN result;
END $$;
CREATE FUNCTION public.rab_decide_review_appeal(p_actor uuid,p_appeal uuid,p_keep boolean,p_reason text) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE a public.rab_review_appeals; booking uuid;
BEGIN
  SELECT r.booking_id INTO STRICT booking FROM public.rab_review_appeals x JOIN public.rent_buddy_reviews r ON r.id=x.review_id WHERE x.id=p_appeal;
  PERFORM 1 FROM public.rent_buddy_bookings WHERE id=booking FOR UPDATE;
  SELECT * INTO STRICT a FROM public.rab_review_appeals WHERE id=p_appeal FOR UPDATE;
  IF p_actor IS NULL OR p_keep IS NULL OR nullif(trim(p_reason),'') IS NULL THEN RAISE EXCEPTION 'invalid_decision'; END IF;
  IF a.decided_at IS NOT NULL THEN
    IF a.disposition=(CASE WHEN p_keep THEN 'upheld' ELSE 'removed' END) AND a.decision_reason=p_reason THEN RETURN; END IF;
    RAISE EXCEPTION 'decision_conflict';
  END IF;
  UPDATE public.rab_review_appeals SET decided_at=now(),decided_by=p_actor,decision_reason=p_reason,
    disposition=CASE WHEN p_keep THEN 'upheld' ELSE 'removed' END WHERE id=a.id;
  PERFORM public.rab_refresh_review_release(booking);
END $$;
CREATE FUNCTION public.rab_release_due_reviews() RETURNS integer LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE row record; n integer:=0;
BEGIN
  FOR row IN SELECT b.id FROM public.rent_buddy_bookings b WHERE EXISTS(
    SELECT FROM public.rent_buddy_reviews r WHERE r.booking_id=b.id AND NOT r.is_public AND r.moderation_status IN ('approved','auto_approved')
    AND (r.blind_until<=now() OR r.rab_served_until IS NOT NULL AND r.rab_policy_id IS NULL AND EXISTS(
      SELECT FROM public.rab_review_policies p WHERE p.market=b.city AND p.service=b.category AND tstzrange(p.effective_from,p.effective_until,'[)') @> r.rab_served_until))
    AND NOT EXISTS(SELECT FROM public.rab_review_appeals a WHERE a.review_id=r.id AND (a.decided_at IS NULL OR a.disposition='removed')))
    ORDER BY b.id LIMIT 50 FOR UPDATE OF b SKIP LOCKED LOOP
    PERFORM public.rab_refresh_review_release(row.id); n:=n+1;
  END LOOP; RETURN n;
END $$;
REVOKE ALL ON FUNCTION public.rab_review_right(uuid,uuid),public.rab_bind_review(),public.rab_review_changed(),public.rab_refresh_review_release(uuid),
  public.rab_release_due_reviews(),public.rab_appeal_review(uuid,uuid,text),public.rab_decide_review_appeal(uuid,uuid,boolean,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_review_right(uuid,uuid),public.rab_bind_review(),public.rab_review_changed(),public.rab_refresh_review_release(uuid),
  public.rab_release_due_reviews(),public.rab_appeal_review(uuid,uuid,text),public.rab_decide_review_appeal(uuid,uuid,boolean,text) TO service_role;
CREATE FUNCTION public.rab_passport_service_reviews(p_subject uuid) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT jsonb_build_object('asBuddy',count(*) FILTER(WHERE role='traveler'),
    'asTraveler',count(*) FILTER(WHERE role='buddy'),'averageAsBuddy',round(avg(rating) FILTER(WHERE role='traveler'),2),
    'averageAsTraveler',round(avg(rating) FILTER(WHERE role='buddy'),2))
  FROM public.rent_buddy_reviews WHERE reviewee_id=p_subject AND is_public AND blind_until<=now()
    AND moderation_status='approved' AND rab_served_until IS NOT NULL;
$$;
REVOKE ALL ON FUNCTION public.rab_passport_service_reviews(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_passport_service_reviews(uuid) TO service_role;
COMMIT;
