BEGIN;
-- Named attendance and passengers extend the immutable request. Historical requests keep their exact material.
CREATE FUNCTION public.trail_itinerary_binding(target uuid,ctx uuid,plan_id uuid,layout_id uuid,crew uuid[],payers uuid[],t bigint,stop_attendees jsonb,leg_passengers jsonb)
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
    AND NOT EXISTS(SELECT FROM jsonb_array_elements(stop_attendees||leg_passengers) row
      WHERE jsonb_array_length(row) NOT BETWEEN 1 AND 16 OR EXISTS(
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

CREATE OR REPLACE FUNCTION public.trail_itinerary_binding(target uuid,ctx uuid,plan_id uuid,layout_id uuid,crew uuid[],payers uuid[],t bigint)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 SELECT public.trail_itinerary_binding(target,ctx,plan_id,layout_id,crew,payers,t,NULL,NULL);
$$;

CREATE OR REPLACE FUNCTION public.trail_request_current(r public.trail_itinerary_requests,t bigint) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 SELECT r.active AND r.binding=public.trail_itinerary_binding(r.trip,r.context_id,r.plan,r.layout,r.attendees,r.payers,t,r.binding->'stop_attendees',r.binding->'leg_passengers');
$$;

CREATE OR REPLACE FUNCTION public.open_trail_itinerary(actor uuid,device uuid,target uuid,p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE c public.event_menu_contexts; layout public.trail_itinerary_layouts; previous_id uuid; prior public.trail_itinerary_requests;
 crew uuid[]; payers uuid[]; material jsonb; t bigint:=floor(extract(epoch FROM statement_timestamp()));
BEGIN
 SELECT * INTO c FROM public.event_menu_contexts WHERE id=(p->>'context')::uuid AND viewer=actor AND device_session=device;
 IF NOT FOUND THEN RETURN '{"error":"forbidden"}'; END IF;
 SELECT * INTO layout FROM public.trail_itinerary_layouts WHERE id=(p->>'layout')::uuid AND current;
 IF NOT FOUND THEN RETURN '{"error":"conflict"}'; END IF;
 SELECT array_agg(value::uuid ORDER BY value) INTO crew FROM jsonb_array_elements_text(p->'attendees');
 SELECT coalesce(array_agg(value::uuid ORDER BY value),'{}') INTO payers FROM jsonb_array_elements_text(p->'payers');
 IF (SELECT count(DISTINCT x) FROM unnest(crew||payers) x)>16 THEN RETURN '{"error":"conflict"}'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(target::text,4090));
 PERFORM pg_advisory_xact_lock(hashtextextended(c.id::text||layout.trail::text,4092));
 material:=public.trail_itinerary_binding(target,c.id,(p->>'plan')::uuid,layout.id,crew,payers,t,p->'stop_attendees',p->'leg_passengers');
 IF material IS NULL THEN RETURN '{"error":"conflict"}'; END IF;
 SELECT * INTO prior FROM public.trail_itinerary_requests WHERE id=(p->>'id')::uuid;
 IF FOUND THEN
  IF prior.binding=material AND prior.trip=target AND prior.attendees=crew AND prior.payers=payers AND prior.previous IS NOT DISTINCT FROM (p->>'replaces')::uuid
   THEN RETURN jsonb_build_object('request',prior.id,'active',prior.active); END IF;
  RETURN '{"error":"conflict"}';
 END IF;
 SELECT r.id INTO previous_id FROM public.trail_itinerary_requests r WHERE r.active AND r.context_id=c.id AND r.binding->>'trail'=layout.trail::text;
 IF previous_id IS DISTINCT FROM (p->>'replaces')::uuid THEN RETURN '{"error":"conflict"}'; END IF;
 UPDATE public.trail_itinerary_requests SET active=false WHERE id=previous_id;
 INSERT INTO public.trail_itinerary_requests(id,layout,context_id,plan,trip,viewer,attendees,payers,binding,previous)
 VALUES((p->>'id')::uuid,layout.id,c.id,(p->>'plan')::uuid,target,actor,crew,payers,material,previous_id);
 RETURN jsonb_build_object('request',p->'id','active',true);
END; $$;

CREATE OR REPLACE FUNCTION public.pending_trail_fares(after_id uuid) RETURNS SETOF jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 SELECT jsonb_build_object('request',r.id,'plan',r.plan,'layout',r.layout,'origin_stop',r.binding->'origin_stop','return_stop',r.binding->'return_stop',
  'origin',r.binding->'origin','stops',(SELECT jsonb_agg(jsonb_build_object('stop',s->'stop','place',s->'place','start',s->'start') ORDER BY ord)
   FROM jsonb_array_elements(r.binding->'stops') WITH ORDINALITY e(s,ord)),
  'ready',r.binding->'ready','deadline',r.binding->'deadline','party',r.binding->'party','currency',r.binding->'currency','replaces',q.id)
 || CASE WHEN r.binding ? 'leg_passengers' THEN jsonb_build_object('leg_passengers',r.binding->'leg_passengers') ELSE '{}'::jsonb END
 FROM public.trail_itinerary_requests r LEFT JOIN public.trail_itinerary_quotes q ON q.request=r.id AND q.current
 WHERE (after_id IS NULL OR r.id>after_id) AND public.trail_request_current(r,floor(extract(epoch FROM statement_timestamp()))::bigint)
 AND (q.id IS NULL OR EXISTS(SELECT FROM jsonb_array_elements(q.legs) leg WHERE (leg->>'until')::bigint<=extract(epoch FROM statement_timestamp())))
 ORDER BY r.id LIMIT 50;
$$;

CREATE OR REPLACE FUNCTION public.publish_trail_fares(plan_id uuid,p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE r public.trail_itinerary_requests; prior public.trail_itinerary_quotes; old uuid; stops jsonb; leg jsonb;
 idx int:=0; places jsonb; lo bigint; hi bigint; t bigint:=floor(extract(epoch FROM statement_timestamp()));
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
 IF jsonb_array_length(p->'legs')<>jsonb_array_length(stops)-1 THEN RETURN '{"error":"conflict"}'; END IF;
 FOR leg IN SELECT value FROM jsonb_array_elements(p->'legs') LOOP
  lo:=(leg->>'observed')::bigint; hi:=(leg->>'until')::bigint;
  IF leg->'from_stop'<>stops->idx OR leg->'to_stop'<>stops->(idx+1) OR (leg->>'party')::int<>coalesce(jsonb_array_length(r.binding->'leg_passengers'->idx),(r.binding->>'party')::int)
    OR (r.binding ? 'leg_passengers' AND (leg->'passengers' IS DISTINCT FROM r.binding->'leg_passengers'->idx
      OR (leg->>'capacity') IS NULL OR (leg->>'capacity')::int<(leg->>'party')::int))
    OR (NOT r.binding ? 'leg_passengers' AND (leg ? 'passengers' OR leg ? 'capacity'))
    OR (places->idx=places->(idx+1) AND ((leg->>'seconds')::bigint<>0 OR (leg->>'fare')::bigint<>0 OR (leg->>'walking')::bigint<>0))
    OR (places->idx<>places->(idx+1) AND (leg->>'seconds')::bigint=0)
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

REVOKE ALL ON FUNCTION public.trail_itinerary_binding(uuid,uuid,uuid,uuid,uuid[],uuid[],bigint,jsonb,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.trail_itinerary_binding(uuid,uuid,uuid,uuid,uuid[],uuid[],bigint,jsonb,jsonb) TO service_role;


-- Older evaluator binaries understand a single party for the entire Trail.
CREATE FUNCTION public.ready_whole_trail(actor uuid,device uuid,item uuid,version_id uuid,t bigint,supports_named_parties boolean)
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
 AND personal.ok AND public.trail_request_current(r,t)
 AND NOT EXISTS(SELECT FROM jsonb_array_elements(q.legs) leg WHERE (leg->>'until')::bigint<=t)
 ORDER BY r.id;
$$;
REVOKE ALL ON FUNCTION public.ready_whole_trail(uuid,uuid,uuid,uuid,bigint,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.ready_whole_trail(uuid,uuid,uuid,uuid,bigint,boolean) TO service_role;

CREATE OR REPLACE FUNCTION public.ready_whole_trail(actor uuid,device uuid,item uuid,version_id uuid,t bigint)
RETURNS SETOF jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 SELECT * FROM public.ready_whole_trail(actor,device,item,version_id,t,false);
$$;
COMMIT;
