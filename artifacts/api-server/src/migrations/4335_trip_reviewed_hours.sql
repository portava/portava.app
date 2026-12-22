BEGIN;
-- Read access and hours from the same reviewed place version in one statement.
-- 4319 owns canonical visibility, safety, current revisions and review expiry.
-- No slot, nearby business or unreviewed raw tag supplies opening hours.
CREATE VIEW public.trip_opportunity_place_reviews WITH (security_invoker=true) AS
 SELECT a.place_id,a.verified,a.party,a.starts_s,a.ends_s,
   (v.terms->>'observed_s')::bigint AS observed_s,(v.terms->>'until_s')::bigint AS until_s,
   v.terms->'opening_hours' AS opening_hours
 FROM public.trip_opportunity_place_access a
 JOIN public.discovery_menu_visits v ON v.kind='place' AND v.object_id=a.place_id AND v.place_id=a.place_id;

REVOKE ALL ON public.trip_opportunity_place_reviews FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.trip_opportunity_place_reviews TO service_role;
COMMIT;
