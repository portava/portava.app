BEGIN;
-- Version-specific behavior preserves the accepted terms of previous policies.
-- Activation is a separate targeted operation. This migration provisions no market.
-- Keep the native public read at the same instant as the owner projections.
ALTER POLICY rb_review_own ON public.rent_buddy_reviews USING (
 auth.uid()=reviewer_id OR (is_public AND blind_until<=now() AND moderation_status IN ('approved','auto_approved'))
);
ALTER TABLE public.rab_review_policies ADD CONSTRAINT rab_review_v1_release_terms
 CHECK(version <> 'rab-review-v1.0' OR (release_on_pair AND delay_seconds IS NOT DISTINCT FROM 604800));
ALTER TABLE public.rab_review_appeals ADD COLUMN hold_basis text
 CHECK(hold_basis IN ('attendance','delivered_segment','eligibility'));
CREATE FUNCTION public.rab_review_under_hold(review uuid,pilot boolean) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT EXISTS(SELECT FROM public.rab_review_appeals a WHERE a.review_id=review
   AND (a.disposition='removed' OR a.decided_at IS NULL AND (NOT pilot OR a.hold_basis IS NOT NULL)))
$$;
CREATE OR REPLACE FUNCTION public.rab_refresh_review_release(p_booking uuid) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE b public.rent_buddy_bookings; paired boolean; cleared_pair boolean; changed integer;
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
  SELECT count(DISTINCT r.role)=2 INTO cleared_pair FROM public.rent_buddy_reviews r
    JOIN public.rab_review_policies p ON p.id=r.rab_policy_id
    WHERE r.booking_id=p_booking AND p.version='rab-review-v1.0'
      AND r.rab_served_until IS NOT NULL AND r.moderation_status IN ('approved','auto_approved')
      AND NOT public.rab_review_under_hold(r.id,true);
  WITH eligible AS (
    SELECT r.id,r.moderation_status IN ('approved','auto_approved')
      AND NOT public.rab_review_under_hold(r.id,coalesce(p.version='rab-review-v1.0',false))
      AND CASE WHEN r.rab_served_until IS NULL THEN r.blind_until<=now()
        ELSE p.id IS NOT NULL AND (r.blind_until<=now() OR p.release_on_pair AND
          CASE WHEN p.version='rab-review-v1.0' THEN cleared_pair ELSE paired END) END AS visible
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
CREATE OR REPLACE FUNCTION public.rab_release_due_reviews() RETURNS integer LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE row record; n integer:=0;
BEGIN
  FOR row IN SELECT b.id FROM public.rent_buddy_bookings b WHERE EXISTS(
    SELECT FROM public.rent_buddy_reviews r WHERE r.booking_id=b.id AND NOT r.is_public AND r.moderation_status IN ('approved','auto_approved')
    AND (r.blind_until<=now() OR r.rab_served_until IS NOT NULL AND r.rab_policy_id IS NULL AND EXISTS(
      SELECT FROM public.rab_review_policies p WHERE p.market=b.city AND p.service=b.category AND tstzrange(p.effective_from,p.effective_until,'[)') @> r.rab_served_until))
    AND NOT public.rab_review_under_hold(r.id,EXISTS(SELECT FROM public.rab_review_policies policy WHERE policy.id=r.rab_policy_id AND policy.version='rab-review-v1.0')))
    ORDER BY b.id LIMIT 50 FOR UPDATE OF b SKIP LOCKED LOOP
    PERFORM public.rab_refresh_review_release(row.id); n:=n+1;
  END LOOP; RETURN n;
END $$;

-- Only the guarded moderation endpoint can open an evidentiary hold. An ordinary
-- participant objection remains in the same appeals queue without hiding a rating.
CREATE FUNCTION public.rab_hold_review(p_actor uuid,p_review uuid,p_basis text,p_reason text) RETURNS uuid
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE booking uuid; held public.rab_review_appeals;
BEGIN
 IF p_actor IS NULL OR p_basis IS NULL OR p_basis NOT IN ('attendance','delivered_segment','eligibility')
    OR nullif(trim(p_reason),'') IS NULL OR length(p_reason)>2000 THEN RAISE EXCEPTION 'invalid_decision'; END IF;
 SELECT b.id INTO STRICT booking FROM public.rent_buddy_reviews r JOIN public.rent_buddy_bookings b ON b.id=r.booking_id
   JOIN public.rab_review_policies p ON p.id=r.rab_policy_id
   WHERE r.id=p_review AND p.version='rab-review-v1.0' FOR UPDATE OF b;
 INSERT INTO public.rab_review_appeals(review_id,appellant,reason,hold_basis)
   VALUES(p_review,p_actor,p_reason,p_basis) ON CONFLICT(review_id,appellant) DO NOTHING;
 SELECT * INTO STRICT held FROM public.rab_review_appeals WHERE review_id=p_review AND appellant=p_actor;
 IF (held.hold_basis,held.reason) IS DISTINCT FROM (p_basis,p_reason) THEN RAISE EXCEPTION 'decision_conflict'; END IF;
 PERFORM public.rab_refresh_review_release(booking);
 RETURN held.id;
END $$;
REVOKE ALL ON FUNCTION public.rab_review_under_hold(uuid,boolean),public.rab_hold_review(uuid,uuid,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_review_under_hold(uuid,boolean),public.rab_hold_review(uuid,uuid,text,text) TO service_role;
COMMIT;
