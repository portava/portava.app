BEGIN;
-- Preserve the reviewed route calculation. Only a trip that is open for planning
-- can issue new terms or revalidate a previous request for collection.
ALTER FUNCTION public.trail_itinerary_binding(uuid,uuid,uuid,uuid,uuid[],uuid[],bigint,jsonb,jsonb)
 RENAME TO trail_route_binding_material;
REVOKE ALL ON FUNCTION public.trail_route_binding_material(uuid,uuid,uuid,uuid,uuid[],uuid[],bigint,jsonb,jsonb) FROM PUBLIC,anon,authenticated;
CREATE FUNCTION public.trail_itinerary_binding(target uuid,ctx uuid,plan_id uuid,layout_id uuid,crew uuid[],payers uuid[],t bigint,
 stop_attendees jsonb,leg_passengers jsonb) RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 SELECT public.trail_route_binding_material(target,ctx,plan_id,layout_id,crew,payers,t,stop_attendees,leg_passengers)
 FROM public.trips tr WHERE tr.id=target AND tr.status::text IN ('draft','planning','upcoming','active');
$$;
REVOKE ALL ON FUNCTION public.trail_itinerary_binding(uuid,uuid,uuid,uuid,uuid[],uuid[],bigint,jsonb,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.trail_itinerary_binding(uuid,uuid,uuid,uuid,uuid[],uuid[],bigint,jsonb,jsonb) TO service_role;
COMMIT;
