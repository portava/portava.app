-- Rollback for 4382_rab_passport_service_reviews_auto_approved.sql: restores
-- 4210's definition (approved only). Passport totals then omit published
-- auto_approved reviews again; no rows change.
BEGIN;
CREATE OR REPLACE FUNCTION public.rab_passport_service_reviews(p_subject uuid) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT jsonb_build_object('asBuddy',count(*) FILTER(WHERE role='traveler'),
    'asTraveler',count(*) FILTER(WHERE role='buddy'),'averageAsBuddy',round(avg(rating) FILTER(WHERE role='traveler'),2),
    'averageAsTraveler',round(avg(rating) FILTER(WHERE role='buddy'),2))
  FROM public.rent_buddy_reviews WHERE reviewee_id=p_subject AND is_public AND blind_until<=now()
    AND moderation_status='approved' AND rab_served_until IS NOT NULL;
$$;
REVOKE ALL ON FUNCTION public.rab_passport_service_reviews(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_passport_service_reviews(uuid) TO service_role;
DELETE FROM public.schema_migration_ledger WHERE filename='4382_rab_passport_service_reviews_auto_approved.sql';
COMMIT;
