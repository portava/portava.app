BEGIN;
-- Preserve 4275 source, membership and device checks while permitting a group leg with zero riders.
CREATE OR REPLACE FUNCTION public.trail_itinerary_binding(target uuid,ctx uuid,plan_id uuid,layout_id uuid,crew uuid[],payers uuid[],t bigint,stop_attendees jsonb,leg_passengers jsonb)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 WITH scope AS MATERIALIZED (
 SELECT c.*,l.places,l.trail,l.trail_updated,plan.updated_at plan_updated,tr.version trip_version
 FROM public.event_menu_contexts c JOIN public.trips tr ON tr.id=target AND lower(tr.destination_city)=lower(c.city)
 JOIN public.route_plans plan ON plan.id=plan_id AND plan.owner_user_id=c.viewer AND (plan.trip_id IS NULL OR plan.trip_id=target)
 JOIN public.trail_itinerary_layouts l ON l.id=layout_id AND l.current
 JOIN public.trails trail ON trail.id=l.trail AND trail.updated_at=l.trail_updated AND trail.review_state='approved'
 AND trail.lifecycle_status='active' AND (trail.destination IS NULL OR lower(trail.destination)=lower(c.city))
 WHERE c.id=ctx AND (c.trip IS NULL OR c.trip=target) AND plan.status IN ('draft','active') AND c.observed_s<=t
 AND t<least(c.until_s,c.ends_s) AND c.party=cardinality(crew) AND c.viewer=ANY(crew)
 AND (stop_attendees IS NULL OR plan.is_approximated IS FALSE)
 AND ((stop_attendees IS NULL AND leg_passengers IS NULL) OR
   (jsonb_array_length(stop_attendees)=cardinality(l.places) AND jsonb_array_length(leg_passengers)=cardinality(l.places)+1
    AND stop_attendees IS NOT NULL AND leg_passengers IS NOT NULL
    AND NOT EXISTS(SELECT FROM jsonb_array_elements(stop_attendees) a WHERE jsonb_array_length(a)=0)
    AND NOT EXISTS(SELECT FROM jsonb_array_elements(stop_attendees||leg_passengers) row
      WHERE jsonb_array_length(row)>16 OR EXISTS(
        SELECT FROM jsonb_array_elements_text(row) member GROUP BY member HAVING count(*)<>1 OR NOT member::uuid=ANY(crew)))
    AND NOT EXISTS(SELECT FROM unnest(crew) member WHERE NOT EXISTS(
      SELECT FROM jsonb_array_elements(stop_attendees||leg_passengers) row WHERE row ? member::text))))
 AND EXISTS(SELECT FROM public.profiles author WHERE author.id=trail.created_by AND author.account_status='active')
 AND NOT EXISTS(SELECT FROM public.user_account_states st WHERE st.user_id=trail.created_by AND st.state IN ('banned','suspended')
   AND (st.expires_at IS NULL OR st.expires_at>to_timestamp(t)))
 AND NOT c.origin=ANY(c.hidden_ids)
 AND NOT EXISTS(SELECT FROM public.hidden_gems g WHERE public.roam_gem_place_key(g)=c.origin AND g.sensitivity_level IS DISTINCT FROM 'public')
 AND NOT l.trail=ANY(c.hidden_ids) AND NOT EXISTS(SELECT FROM unnest(l.places) pl WHERE pl=ANY(c.hidden_ids))
 AND NOT EXISTS(SELECT FROM unnest(crew||payers) m WHERE EXISTS(SELECT FROM public.blocks b WHERE
   (b.blocker_id,b.blocked_id) IN ((m,trail.created_by),(trail.created_by,m))))
 AND NOT EXISTS(SELECT FROM unnest(l.places) pl WHERE public.trip_group_review_members_ok(target,pl,crew||payers) IS NOT TRUE
    OR EXISTS(SELECT FROM public.events e WHERE e.id=pl))
 ), ordered AS MATERIALIZED (
 SELECT s.*,row_number() OVER(ORDER BY order_index) AS pos,count(*) OVER(PARTITION BY order_index) AS ties
 FROM public.route_stops s WHERE s.route_plan_id=plan_id
 ), visits AS (
 SELECT s.pos,jsonb_build_object('stop',s.id,'place',pl.id,'name',pl.name,'stop_version',s.updated_at,
  'source_revision',v.revision,'source_receipt',v.terms->'receipt','place_version',pl.updated_at,
  'start',floor(extract(epoch FROM s.planned_arrival_time))::bigint,'duration',v.terms->'duration_s',
  'window',jsonb_build_array(v.terms->'available_from_s',v.terms->'available_until_s'),
  'price',v.terms->'cost_minor','capacity',v.terms->'capacity','access',v.terms->'requirements',
  'until',v.terms->'until_s') AS facts
 FROM scope c JOIN ordered s ON s.pos BETWEEN 2 AND cardinality(c.places)+1
 JOIN public.places pl ON pl.id=c.places[(s.pos-1)::int] AND s.source_type='place' AND s.source_id=pl.id::text
 JOIN public.discovery_menu_visits v ON v.kind='place' AND v.object_id=pl.id AND v.place_version=pl.updated_at
 WHERE lower(pl.city)=lower(c.city) AND s.planned_arrival_time IS NOT NULL AND s.ties=1 AND s.checkpoint_status='pending'
 AND v.terms->>'currency'=c.currency AND (v.terms->>'party')::int=coalesce(jsonb_array_length(stop_attendees->((s.pos-2)::int)),c.party) AND (v.terms->>'observed_s')::bigint<=t
 AND t<(v.terms->>'until_s')::bigint AND v.terms->>'availability'='PASS' AND v.terms->>'safety'='PASS'
 AND jsonb_typeof(v.terms->'capacity')='number'
 ), material AS (
 SELECT jsonb_agg(facts ORDER BY pos) stops,count(*) n FROM visits
 )
 SELECT jsonb_build_object('layout',layout_id,'trail',c.trail,'trail_version',c.trail_updated,'plan',plan_id,'plan_version',c.plan_updated,
   'trip_version',c.trip_version,'origin',c.origin,'origin_stop',o.id,'origin_version',o.updated_at,
   'return_stop',last.id,'return_version',last.updated_at,'context',c.id,'surface',c.surface,'ready',c.starts_s,
   'deadline',c.ends_s,'until',least(c.ends_s,c.until_s),'party',c.party,'currency',c.currency,
   'budget_minor',c.budget_minor,'requirements',c.requirements,'stops',m.stops)
   || CASE WHEN stop_attendees IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('stop_attendees',stop_attendees,'leg_passengers',leg_passengers) END
 FROM scope c CROSS JOIN material m JOIN ordered o ON o.pos=1 JOIN ordered last ON last.pos=cardinality(c.places)+2
 JOIN public.places origin ON origin.id=c.origin AND origin.status='active' AND origin.merged_into_place_id IS NULL
 WHERE public.canonical_place_is_visible(origin.id) AND o.source_type='place' AND o.source_id=c.origin::text
 AND last.source_type='place' AND last.source_id=c.origin::text AND o.ties=1 AND last.ties=1
 AND o.checkpoint_status='pending' AND last.checkpoint_status='pending' AND m.n=cardinality(c.places)
 AND (SELECT count(*) FROM ordered)=cardinality(c.places)+2
 AND NOT EXISTS(SELECT FROM visits a JOIN visits b ON b.pos=a.pos+1 WHERE (a.facts->>'start')::bigint>=(b.facts->>'start')::bigint);
$$;

-- Quote only the missing connections within the reviewed Trail. Every additional quote is for one
-- named traveler. Equal endpoints for two travelers do not authorize sharing a fare or a vehicle.
CREATE FUNCTION public.trail_review_detours(binding jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE STRICT SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 WITH stops AS (
   SELECT ord::int pos, stop->>'stop' id, binding->'stop_attendees'->(ord::int-1) attendees
   FROM jsonb_array_elements(binding->'stops') WITH ORDINALITY s(stop,ord)
 ), members AS (
   SELECT DISTINCT jsonb_array_elements_text(attendees) person FROM stops
 ), visits AS (
   SELECT person,0 pos,binding->>'origin_stop' id FROM members
   UNION ALL SELECT m.person,s.pos,s.id FROM members m JOIN stops s ON s.attendees ? m.person
   UNION ALL SELECT person,jsonb_array_length(binding->'stops')+1,binding->>'return_stop' FROM members
 ), path AS (
   SELECT person,lag(pos) OVER w prev,pos,lag(id) OVER w origin,id FROM visits
   WINDOW w AS (PARTITION BY person ORDER BY pos)
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object('from_index',prev,'to_index',pos,'from_stop',origin,'to_stop',id,
    'passengers',jsonb_build_array(person)) ORDER BY prev,pos,person),'[]')
 FROM path WHERE prev IS NOT NULL AND (pos<>prev+1 OR NOT (binding->'leg_passengers'->prev ? person))
 -- A rider visiting another waypoint in between needs that reviewed movement resolved first.
 AND NOT EXISTS(SELECT FROM generate_series(prev,pos-1) j WHERE pos>prev+1 AND binding->'leg_passengers'->j ? person);
$$;
REVOKE ALL ON FUNCTION public.trail_review_detours(jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.trail_review_detours(jsonb) TO service_role;

-- A group leg with no riders has no price, provider or allocation line.
CREATE FUNCTION public.trail_adjacent_routes(binding jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE STRICT SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 WITH stops AS (SELECT jsonb_build_array(binding->'origin_stop') ||
   (SELECT jsonb_agg(s->'stop' ORDER BY ord) FROM jsonb_array_elements(binding->'stops') WITH ORDINALITY e(s,ord))
   || jsonb_build_array(binding->'return_stop') AS ids)
 SELECT coalesce(jsonb_agg(jsonb_build_object('from_index',i,'to_index',i+1,'from_stop',ids->i,'to_stop',ids->(i+1),
   'passengers',binding->'leg_passengers'->i) ORDER BY i),'[]')
 FROM stops CROSS JOIN LATERAL generate_series(0,jsonb_array_length(ids)-2) i
 WHERE NOT binding ? 'leg_passengers' OR jsonb_array_length(binding->'leg_passengers'->i)>0;
$$;
REVOKE ALL ON FUNCTION public.trail_adjacent_routes(jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.trail_adjacent_routes(jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.pending_trail_fares(after_id uuid) RETURNS SETOF jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 SELECT jsonb_build_object('request',r.id,'plan',r.plan,'layout',r.layout,'origin_stop',r.binding->'origin_stop','return_stop',r.binding->'return_stop',
  'origin',r.binding->'origin','stops',(SELECT jsonb_agg(jsonb_build_object('stop',s->'stop','place',s->'place','start',s->'start') ORDER BY ord)
   FROM jsonb_array_elements(r.binding->'stops') WITH ORDINALITY e(s,ord)),
  'ready',r.binding->'ready','deadline',r.binding->'deadline','party',r.binding->'party','currency',r.binding->'currency','replaces',q.id)
 || CASE WHEN r.binding ? 'leg_passengers' THEN jsonb_build_object('leg_passengers',r.binding->'leg_passengers','additional_legs',d.routes,'adjacent_legs',d.adjacent) ELSE '{}'::jsonb END
 FROM public.trail_itinerary_requests r LEFT JOIN public.trail_itinerary_quotes q ON q.request=r.id AND q.current
 CROSS JOIN LATERAL (SELECT public.trail_review_detours(r.binding) routes,public.trail_adjacent_routes(r.binding) adjacent) d
 WHERE (after_id IS NULL OR r.id>after_id) AND public.trail_request_current(r,floor(extract(epoch FROM statement_timestamp()))::bigint)
 AND (q.id IS NULL OR jsonb_array_length(q.legs)<jsonb_array_length(d.adjacent)+jsonb_array_length(d.routes) OR EXISTS(SELECT FROM jsonb_array_elements(q.legs) leg WHERE (leg->>'until')::bigint<=extract(epoch FROM statement_timestamp())))
 ORDER BY r.id LIMIT 50;
$$;

CREATE OR REPLACE FUNCTION public.publish_trail_fares(plan_id uuid,p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE r public.trail_itinerary_requests; prior public.trail_itinerary_quotes; old uuid; stops jsonb; leg jsonb;
 idx int:=0; source_idx int; target_idx int; backbone int; expected_party jsonb; adjacent jsonb; detours jsonb; detour jsonb; places jsonb; lo bigint; hi bigint; t bigint:=floor(extract(epoch FROM statement_timestamp()));
BEGIN
 SELECT * INTO r FROM public.trail_itinerary_requests WHERE id=(p->>'request')::uuid AND plan=plan_id FOR UPDATE;
 IF NOT FOUND OR public.trail_request_current(r,t) IS NOT TRUE THEN RETURN '{"error":"conflict"}'; END IF;
 SELECT * INTO prior FROM public.trail_itinerary_quotes WHERE id=(p->>'id')::uuid;
 IF FOUND THEN
  IF prior.request=r.id AND prior.legs=p->'legs' AND prior.previous IS NOT DISTINCT FROM (p->>'replaces')::uuid
   THEN RETURN jsonb_build_object('quote',prior.id,'current',prior.current); END IF;
  RETURN '{"error":"conflict"}';
 END IF;
 SELECT id INTO old FROM public.trail_itinerary_quotes WHERE request=r.id AND current;
 IF old IS DISTINCT FROM (p->>'replaces')::uuid THEN RETURN '{"error":"conflict"}'; END IF;
 stops:=jsonb_build_array(r.binding->'origin_stop')||
  (SELECT jsonb_agg(s->'stop' ORDER BY ord) FROM jsonb_array_elements(r.binding->'stops') WITH ORDINALITY e(s,ord))||
  jsonb_build_array(r.binding->'return_stop');
 places:=jsonb_build_array(r.binding->'origin')||
  (SELECT jsonb_agg(s->'place' ORDER BY ord) FROM jsonb_array_elements(r.binding->'stops') WITH ORDINALITY e(s,ord))||
  jsonb_build_array(r.binding->'origin');
 adjacent:=public.trail_adjacent_routes(r.binding);
 backbone:=jsonb_array_length(adjacent);
 detours:=public.trail_review_detours(r.binding);
 IF jsonb_array_length(p->'legs') NOT IN (backbone,backbone+jsonb_array_length(detours)) THEN RETURN '{"error":"conflict"}'; END IF;
 FOR leg IN SELECT value FROM jsonb_array_elements(p->'legs') LOOP
  detour:=CASE WHEN idx<backbone THEN adjacent->idx ELSE detours->(idx-backbone) END;
  source_idx:=(detour->>'from_index')::int; target_idx:=(detour->>'to_index')::int;
  expected_party:=NULLIF(detour->'passengers','null'::jsonb);
  lo:=(leg->>'observed')::bigint; hi:=(leg->>'until')::bigint;
  IF leg->'from_stop' IS DISTINCT FROM stops->source_idx OR leg->'to_stop' IS DISTINCT FROM stops->target_idx
    OR (leg->>'party')::int<>coalesce(jsonb_array_length(expected_party),(r.binding->>'party')::int)
    OR (r.binding ? 'leg_passengers' AND (leg->'passengers' IS DISTINCT FROM expected_party
      OR (leg->>'capacity') IS NULL OR (leg->>'capacity')::int<(leg->>'party')::int))
    OR (NOT r.binding ? 'leg_passengers' AND (leg ? 'passengers' OR leg ? 'capacity'))
    OR (places->source_idx=places->target_idx AND ((leg->>'seconds')::bigint<>0 OR (leg->>'fare')::bigint<>0 OR (leg->>'walking')::bigint<>0))
    OR (places->source_idx<>places->target_idx AND (leg->>'seconds')::bigint=0)
    OR leg->'currency'<>r.binding->'currency' OR lo>t OR hi<=t OR EXISTS(
     SELECT FROM public.route_stops s WHERE s.id IN ((leg->>'from_stop')::uuid,(leg->>'to_stop')::uuid)
     AND floor(extract(epoch FROM s.updated_at))>lo)
    OR floor(extract(epoch FROM (r.binding->>'plan_version')::timestamptz))>lo THEN RETURN '{"error":"conflict"}'; END IF;
  idx:=idx+1;
 END LOOP;
 UPDATE public.trail_itinerary_quotes SET current=false WHERE id=old;
 INSERT INTO public.trail_itinerary_quotes(id,request,previous,legs) VALUES((p->>'id')::uuid,r.id,old,p->'legs');
 RETURN jsonb_build_object('quote',p->'id','current',true);
END; $$;


-- All review readers, including previous mobile builds, see the passengers on the actual quoted leg.
ALTER FUNCTION public.trail_review_action(uuid,uuid,uuid,uuid,text,jsonb) RENAME TO trail_review_action_4097;
CREATE FUNCTION public.trail_review_action(actor uuid,device uuid,target uuid,request_id uuid,op text,p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE result jsonb;
BEGIN
 result:=public.trail_review_action_4097(actor,device,target,request_id,op,p);
 IF op='read' AND result->>'scope'='whole_trail' THEN
  SELECT result||jsonb_build_object('origin_stop',r.binding->'origin_stop','return_stop',r.binding->'return_stop')
  INTO result FROM public.trail_itinerary_requests r WHERE r.id=request_id AND r.trip=target;
 END IF;
 IF op='read' AND jsonb_typeof(result->'stop_attendees')='array' AND jsonb_typeof(result->'legs')='array' THEN
  result:=jsonb_set(result,'{leg_passengers}',(SELECT jsonb_agg(leg->'passengers' ORDER BY ord) FROM jsonb_array_elements(result->'legs') WITH ORDINALITY l(leg,ord)));
 END IF;
 RETURN result;
END; $$;
REVOKE ALL ON FUNCTION public.trail_review_action(uuid,uuid,uuid,uuid,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.trail_review_action(uuid,uuid,uuid,uuid,text,jsonb) TO service_role;
CREATE FUNCTION public.ready_whole_trail(actor uuid,device uuid,item uuid,version_id uuid,t bigint,supports_named_parties boolean,supports_detours boolean)
RETURNS SETOF jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 SELECT jsonb_build_object('version',v.id,'generation',v.generation,'quote',q.id,'request',r.id,'trip',r.trip,
   'binding',r.binding,'attendees',r.attendees,'legs',q.legs,'allocations',v.allocations,'people',personal.people)
 FROM public.trail_itinerary_versions v JOIN public.trail_itinerary_quotes q ON q.id=v.quote AND q.current
 JOIN public.trail_itinerary_requests r ON r.id=q.request AND r.active AND r.viewer=actor
 JOIN public.event_menu_contexts c ON c.id=r.context_id AND c.device_session=device AND c.viewer=actor
 CROSS JOIN LATERAL (SELECT jsonb_agg(jsonb_build_object('id',x.person,'facts',x.facts,'calendar',x.calendar) ORDER BY x.person) people,
   bool_and(x.facts IS NOT NULL AND x.approved IS NOT DISTINCT FROM v.generation
    AND x.calendar IS NOT DISTINCT FROM public.trail_person_calendar(r,x.person,x.facts)) ok
   FROM public.trail_itinerary_contributions x WHERE x.version=v.id) personal
 WHERE r.binding->>'trail'=item::text AND v.current AND (version_id IS NULL OR v.id=version_id)
 AND (supports_named_parties OR NOT (r.binding ? 'stop_attendees'))
 AND (supports_detours OR (jsonb_array_length(q.legs)=jsonb_array_length(r.binding->'stops')+1
   AND NOT EXISTS(SELECT FROM jsonb_array_elements(r.binding->'leg_passengers') assigned(members) WHERE jsonb_array_length(assigned.members)=0)))
 AND personal.ok AND public.trail_request_current(r,t)
 AND NOT EXISTS(SELECT FROM jsonb_array_elements(q.legs) leg WHERE (leg->>'until')::bigint<=t)
 ORDER BY r.id;
$$;
REVOKE ALL ON FUNCTION public.ready_whole_trail(uuid,uuid,uuid,uuid,bigint,boolean,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.ready_whole_trail(uuid,uuid,uuid,uuid,bigint,boolean,boolean) TO service_role;


CREATE OR REPLACE FUNCTION public.ready_whole_trail(actor uuid,device uuid,item uuid,version_id uuid,t bigint,supports_named_parties boolean)
RETURNS SETOF jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 SELECT * FROM public.ready_whole_trail(actor,device,item,version_id,t,supports_named_parties,false);
$$;
COMMIT;
