-- 4322_rab_passport_service_reviews_auto_approved.sql — rollback: db/rollback/2026-12-16-4322-rab-passport-service-reviews-auto-approved-rollback.sql
--
-- Passport review totals count what disclosure publishes. Disclosure
-- (rab_refresh_review_release, the rb_review_own policy and
-- rent_buddy_profiles.review_count, 4310) treats moderation_status IN
-- ('approved','auto_approved') as published; 4210's rab_passport_service_reviews
-- counted 'approved' only, so a published auto_approved review appeared on the
-- profile but not in the Passport. Only the moderation set changes: the
-- is_public, blind_until<=now() and rab_served_until IS NOT NULL gates are kept.
-- Same signature, so callers and the 4210 capability contract are unaffected.
BEGIN;
CREATE OR REPLACE FUNCTION public.rab_passport_service_reviews(p_subject uuid) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT jsonb_build_object('asBuddy',count(*) FILTER(WHERE role='traveler'),
    'asTraveler',count(*) FILTER(WHERE role='buddy'),'averageAsBuddy',round(avg(rating) FILTER(WHERE role='traveler'),2),
    'averageAsTraveler',round(avg(rating) FILTER(WHERE role='buddy'),2))
  FROM public.rent_buddy_reviews WHERE reviewee_id=p_subject AND is_public AND blind_until<=now()
    AND moderation_status IN ('approved','auto_approved') AND rab_served_until IS NOT NULL;
$$;
REVOKE ALL ON FUNCTION public.rab_passport_service_reviews(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_passport_service_reviews(uuid) TO service_role;
COMMIT;
