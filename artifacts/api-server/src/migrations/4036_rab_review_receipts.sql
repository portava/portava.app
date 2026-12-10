BEGIN;
CREATE FUNCTION public.rab_review_receipts(p_actor uuid,p_booking uuid) RETURNS TABLE
  (id uuid, authored boolean, rating integer, body text, appeal_state text)
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT r.id,r.reviewer_id=p_actor,r.rating::integer,r.body,a.disposition
    FROM public.rent_buddy_reviews r
    LEFT JOIN LATERAL (SELECT coalesce(disposition,'pending') AS disposition
      FROM public.rab_review_appeals WHERE review_id=r.id AND appellant=p_actor) a ON true
    WHERE r.booking_id=p_booking AND (r.reviewer_id=p_actor OR (r.reviewee_id=p_actor AND
      (a.disposition IS NOT NULL OR (r.is_public AND r.blind_until<=now() AND r.moderation_status IN ('approved','auto_approved')))))
    ORDER BY r.created_at,r.id;
$$;
REVOKE ALL ON FUNCTION public.rab_review_receipts(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_review_receipts(uuid,uuid) TO service_role;
-- Repair counts from the previous moderation path without fabricating service
-- evidence for historical reviews or changing their recorded blind deadlines.
WITH withheld AS (
  UPDATE public.rent_buddy_reviews SET is_public=false WHERE is_public AND
    (blind_until>now() OR moderation_status NOT IN ('approved','auto_approved'))
  RETURNING reviewee_id,role
), counts AS (
  SELECT b.id,coalesce(round(avg(r.rating),2),0) AS stars,count(r.id) AS n
  FROM public.rent_buddy_profiles b LEFT JOIN public.rent_buddy_reviews r
    ON r.reviewee_id=b.user_id AND r.role='traveler' AND r.is_public AND r.blind_until<=now()
    AND r.moderation_status IN ('approved','auto_approved')
  WHERE EXISTS(SELECT FROM withheld WHERE reviewee_id=b.user_id AND role='traveler')
  GROUP BY b.id
)
UPDATE public.rent_buddy_profiles b SET average_rating=c.stars,review_count=c.n FROM counts c
  WHERE b.id=c.id AND (b.average_rating,b.review_count) IS DISTINCT FROM (c.stars,c.n)
    AND (b.review_count>0 OR c.n>0 OR b.average_rating>0);
COMMIT;
