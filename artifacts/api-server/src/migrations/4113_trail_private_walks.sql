BEGIN;
-- These are private, independently measured links. Payer allocations remain with
-- the group quote. A free walking link can connect the traveler's actual calendar.
CREATE FUNCTION public.trail_private_walks(person uuid,target uuid,unit text)
RETURNS TABLE(walk jsonb) LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 WITH clock AS (SELECT floor(extract(epoch FROM statement_timestamp()))::bigint t)
 SELECT jsonb_build_object('key',d.command_id::text||':'||p.direction,'from',a.id,'to',b.id,
  'from_name',a.name,'to_name',b.name,'seconds',(p.leg->>'seconds')::int,
  'walking',p.leg->'walking_meters','depart_from',p.leg->'depart_from','depart_until',p.leg->'depart_until','access',coalesce(p.leg->'access','{}'::jsonb),
  'observed',(p.leg->>'observed_s')::bigint,'until',least(c.ends_s,c.until_s,q.until_s,(p.leg->>'until_s')::bigint))
 FROM public.event_menu_contexts c JOIN public.event_menu_route_terms q ON q.context_id=c.id
 JOIN public.route_plan_completed_quotes d ON d.plan_id=q.quote_plan AND d.binding->>'context'=c.id::text
 AND d.binding->>'place'=q.place_id::text AND d.terms->>'receipt'=q.receipt
 AND (d.binding->>'plan_revision')::timestamptz=q.plan_updated_at
 AND (d.binding->>'origin_stop')::uuid=q.origin_stop AND (d.binding->>'visit_stop')::uuid=q.visit_stop
 AND (d.binding->>'origin_revision')::timestamptz=q.origin_revision AND (d.binding->>'visit_revision')::timestamptz=q.visit_revision
 AND least((d.terms->'outbound'->>'observed_s')::bigint,(d.terms->'inbound'->>'observed_s')::bigint)=q.observed_s
 AND (d.terms->'outbound'->>'seconds')::int=q.out_seconds AND (d.terms->'inbound'->>'seconds')::int=q.return_seconds
 AND (d.terms->'outbound'->>'fare_minor')::bigint+(d.terms->'inbound'->>'fare_minor')::bigint=q.cost_minor
 JOIN public.route_plan_quote_requests req ON req.id::text=d.terms->>'request' AND req.binding=d.binding
 CROSS JOIN clock CROSS JOIN LATERAL (VALUES ('outbound',d.terms->'outbound',c.origin,q.place_id),
  ('inbound',d.terms->'inbound',q.place_id,c.origin)) p(direction,leg,src,dst)
 JOIN public.places a ON a.id=p.src JOIN public.places b ON b.id=p.dst
 WHERE c.viewer=person AND c.trip=target AND c.surface='trip_planning' AND c.party=1 AND c.currency=unit
 AND c.observed_s<=t AND least(c.ends_s,c.until_s,q.until_s)>t
 AND a.status='active' AND b.status='active' AND a.merged_into_place_id IS NULL AND b.merged_into_place_id IS NULL
 AND public.canonical_place_is_visible(a.id) AND public.canonical_place_is_visible(b.id)
 AND NOT EXISTS(SELECT FROM public.hidden_gems g WHERE public.roam_gem_place_key(g) IN (a.id,b.id) AND g.sensitivity_level IS DISTINCT FROM 'public')
 AND EXISTS(SELECT FROM public.event_menu_quoted_routes(c) current WHERE current.place_id=q.place_id)
 AND p.leg->>'walking_meters' IS NOT NULL AND (p.leg->>'depart_from')::bigint<(p.leg->>'depart_until')::bigint
 AND p.leg->>'mode'='walk' AND p.leg->>'fare_minor'='0' AND p.leg->>'party'='1' AND p.leg->>'currency'=unit
 AND p.leg->'is_approximated'='false' AND (p.leg->>'seconds')::int>0 AND (p.leg->>'observed_s')::bigint<=t;
$$;
ALTER FUNCTION public.trail_person_calendar(public.trail_itinerary_requests,uuid,jsonb) RENAME TO trail_person_calendar_base;
CREATE FUNCTION public.trail_person_calendar(r public.trail_itinerary_requests,actor uuid,f jsonb)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT public.trail_person_calendar_base(r,actor,f) || CASE WHEN jsonb_array_length(coalesce(f->'private_walks','[]'))>0
 THEN jsonb_build_object('private_walks',coalesce((SELECT jsonb_agg(walk ORDER BY walk->>'key') FROM public.trail_private_walks(actor,r.trip,r.binding->>'currency')
  WHERE f->'private_walks' ? (walk->>'key')),'[]'::jsonb)) ELSE '{}'::jsonb END;
$$;
ALTER FUNCTION public.trail_review_detail(uuid,uuid,uuid,uuid) RENAME TO trail_review_detail_base;
CREATE FUNCTION public.trail_review_detail(actor uuid,device uuid,target uuid,request_id uuid)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 WITH detail AS MATERIALIZED (SELECT public.trail_review_detail_base(actor,device,target,request_id) v)
 SELECT CASE WHEN v->>'scope'='whole_trail' AND (v->>'attending')::boolean THEN
 v||jsonb_build_object('private_walk_options',coalesce((SELECT jsonb_agg(walk ORDER BY walk->>'key')
 FROM public.trail_private_walks(actor,target,v->>'currency')),'[]'::jsonb)) ELSE v END FROM detail;
$$;
REVOKE ALL ON FUNCTION public.trail_private_walks(uuid,uuid,text),public.trail_person_calendar(public.trail_itinerary_requests,uuid,jsonb),
 public.trail_review_detail(uuid,uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.trail_private_walks(uuid,uuid,text),public.trail_person_calendar(public.trail_itinerary_requests,uuid,jsonb),
 public.trail_review_detail(uuid,uuid,uuid,uuid) TO service_role;
COMMIT;
