-- Return one scalar so PostgREST's row cap cannot truncate a type or its history.
BEGIN;
CREATE OR REPLACE FUNCTION public.creator_type_coverage_snapshot()
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  WITH types(creator_type) AS (VALUES ('discovery_creator'), ('trail_builder'), ('local_expert'),
    ('itinerary_creator'), ('experience_host'), ('travel_partner')),
  attributions AS (
    SELECT creator_type, count(*) AS total, count(*) FILTER (WHERE attribution_basis='recorded_value_event') AS observed
    FROM public.creator_attributions GROUP BY creator_type
  ), earnings AS (
    SELECT creator_type, count(*) AS total FROM public.creator_earning_entries GROUP BY creator_type
  )
  SELECT jsonb_object_agg(t.creator_type, jsonb_build_object(
    'ruleVersionInForce', (SELECT v.rule_version FROM public.creator_rule_versions v
      WHERE v.creator_type=t.creator_type AND v.effective_from <= statement_timestamp()
      ORDER BY v.effective_from DESC LIMIT 1),
    'attributionsRecorded', coalesce(a.total, 0), 'attributionsWithValueEvent', coalesce(a.observed, 0),
    'earningEntriesRecorded', coalesce(e.total, 0)))
  FROM types t LEFT JOIN attributions a USING (creator_type) LEFT JOIN earnings e USING (creator_type)
$$;
REVOKE ALL ON FUNCTION public.creator_type_coverage_snapshot() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.creator_type_coverage_snapshot() TO service_role;
COMMENT ON COLUMN public.creator_attributions.subject_id IS
  'Subjects by kind: discovery_places.id, trails.id, intel_claims.id, rent_buddy_package_itineraries.package_id, events.id, or rent_buddy_bookings.id. Historical seam rows are unverified references. Previewing or booking a tour does not establish itinerary adoption.';
COMMIT;
