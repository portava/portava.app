BEGIN;
-- Moving services require a dated arrival place and can only use the connected Trail evaluator.
ALTER TABLE public.discovery_menu_visits ADD CONSTRAINT trail_movement_scope CHECK (
  terms#>'{booking_service,movement}' IS NULL OR
  (kind='place' AND terms->'channels'='[]'::jsonb AND
   (terms#>>'{booking_service,movement,end_place}')::uuid<>place_id AND
   (terms#>>'{booking_service,movement,travel_seconds}')::bigint BETWEEN 1 AND (terms->>'duration_s')::bigint) IS TRUE
);
CREATE OR REPLACE FUNCTION public.trail_itinerary_binding(target uuid,ctx uuid,plan_id uuid,layout_id uuid,crew uuid[],payers uuid[],t bigint,
 stop_attendees jsonb,leg_passengers jsonb) RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 WITH plan AS MATERIALIZED (SELECT public.trail_route_binding_material(target,ctx,plan_id,layout_id,crew,payers,t,stop_attendees,leg_passengers) b
 FROM public.trips tr WHERE tr.id=target AND tr.status::text IN ('draft','planning','upcoming','active'))
 SELECT jsonb_set(b,'{stops}',items.stops)
 FROM plan CROSS JOIN LATERAL (
   SELECT jsonb_agg(s || CASE WHEN v.terms?'booking_service' THEN jsonb_build_object('booking_service',v.terms->'booking_service')
       ELSE '{}'::jsonb END || CASE WHEN m.move IS NOT NULL THEN jsonb_build_object('end_name',dest.name)
       ELSE '{}'::jsonb END ORDER BY ord) stops,
     bool_and(m.move IS NULL OR (dest.id IS NOT NULL AND public.trail_stop_is_public(dest.id)
       AND NOT EXISTS(SELECT FROM public.event_menu_contexts c WHERE c.id=ctx AND dest.id=ANY(c.hidden_ids))
       AND NOT EXISTS(SELECT FROM public.event_menu_private_hides h WHERE h.viewer=ANY(crew||payers) AND h.event=dest.id))) current
   FROM jsonb_array_elements(b->'stops') WITH ORDINALITY a(s,ord)
   JOIN public.discovery_menu_visits v ON v.kind='place' AND v.object_id=(s->>'place')::uuid
     AND v.revision=(s->>'source_revision')::bigint AND v.terms->'receipt'=s->'source_receipt'
   CROSS JOIN LATERAL (SELECT v.terms#>'{booking_service,movement}' move) m
   LEFT JOIN public.places dest ON dest.id=(m.move->>'end_place')::uuid AND dest.updated_at=(m.move->>'end_revision')::timestamptz
     AND floor(extract(epoch FROM dest.updated_at))<=(v.terms->>'observed_s')::bigint
 ) items WHERE items.current AND jsonb_array_length(items.stops)=jsonb_array_length(b->'stops');
$$;

CREATE OR REPLACE FUNCTION public.pending_trail_fares(after_id uuid) RETURNS SETOF jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 SELECT jsonb_build_object('request',r.id,'plan',r.plan,'layout',r.layout,'origin_stop',r.binding->'origin_stop','return_stop',r.binding->'return_stop',
  'origin',r.binding->'origin','stops',(SELECT jsonb_agg(jsonb_build_object('stop',s->'stop','place',s->'place','start',s->'start') || CASE WHEN s?'end_name' THEN jsonb_build_object('end_place',s#>'{booking_service,movement,end_place}') ELSE '{}'::jsonb END ORDER BY ord)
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
 idx int:=0; source_idx int; target_idx int; backbone int; expected_party jsonb; adjacent jsonb; detours jsonb; detour jsonb; places jsonb; departures jsonb; moving boolean; lo bigint; hi bigint; t bigint:=floor(extract(epoch FROM statement_timestamp()));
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
 SELECT jsonb_build_array(r.binding->'origin') ||
    jsonb_agg(coalesce(s#>'{booking_service,movement,end_place}', s->'place') ORDER BY ord) ||
    jsonb_build_array(r.binding->'origin'), bool_or(s#>'{booking_service,movement}' IS NOT NULL)
 INTO departures,moving FROM jsonb_array_elements(r.binding->'stops') WITH ORDINALITY a(s,ord);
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
    OR ((moving OR leg ? 'from_place' OR leg ? 'to_place') AND
       (leg->'from_place' IS DISTINCT FROM departures->source_idx OR leg->'to_place' IS DISTINCT FROM places->target_idx))
    OR (departures->source_idx=places->target_idx AND ((leg->>'seconds')::bigint<>0 OR (leg->>'fare')::bigint<>0 OR (leg->>'walking')::bigint<>0))
    OR (departures->source_idx<>places->target_idx AND (leg->>'seconds')::bigint=0)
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

CREATE OR REPLACE FUNCTION public.trail_group_fare_context(actor uuid,target uuid,request_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE r public.trail_itinerary_requests; q public.trail_itinerary_quotes; v public.trail_itinerary_versions;
 mine public.trail_itinerary_contributions; t bigint:=floor(extract(epoch FROM statement_timestamp())); deadline bigint;
 group_current boolean; version_digest text;
BEGIN
 SELECT * INTO r FROM public.trail_itinerary_requests x WHERE x.id=request_id AND x.trip=target AND actor=ANY(x.payers) FOR UPDATE;
 IF NOT FOUND THEN RETURN '{"error":"forbidden"}'; END IF;
 IF public.trail_request_current(r,t) IS NOT TRUE THEN RETURN '{"error":"conflict"}'; END IF;
 SELECT * INTO q FROM public.trail_itinerary_quotes x WHERE x.request=r.id AND x.current;
 SELECT * INTO v FROM public.trail_itinerary_versions x WHERE x.quote=q.id AND x.current;
 SELECT * INTO mine FROM public.trail_itinerary_contributions x WHERE x.version=v.id AND x.person=actor;
 IF mine.person IS NULL THEN RETURN '{"error":"conflict"}'; END IF;
 SELECT least((r.binding->>'until')::bigint,(r.binding->>'deadline')::bigint,
   (SELECT min((s->>'until')::bigint) FROM jsonb_array_elements(r.binding->'stops') s),
   (SELECT min((l->>'until')::bigint) FROM jsonb_array_elements(q.legs) l)) INTO deadline;
 IF deadline IS NULL OR deadline<=t THEN RETURN '{"error":"conflict"}'; END IF;
 SELECT bool_and(coalesce(x.approved=v.generation,false) AND x.facts IS NOT NULL
   AND x.calendar IS NOT DISTINCT FROM public.trail_person_calendar(r,x.person,x.facts)) INTO group_current
 FROM public.trail_itinerary_contributions x WHERE x.version=v.id;
 version_digest:=encode(sha256(convert_to(jsonb_build_array('trail-review/1',r.trip,r.id,r.binding,q.id,q.legs,v.id,v.generation,v.allocations)::text,'UTF8')),'hex');
 RETURN jsonb_build_object('request',r.id,'version',v.id,'quote',q.id,'generation',v.generation,'revision',mine.revision,
   'can_authorize',coalesce(group_current,false),'valid_until',deadline,'lines',coalesce((
   SELECT jsonb_agg(jsonb_build_object('line',idx,'provider',leg->'provider','locator',jsonb_build_object(
     'trip',target,'request',r.id,'quote',q.id,'line',idx,'receipt',leg->'receipt'),
     'terms',terms,'shares',v.allocations->(jsonb_array_length(r.binding->'stops')+idx),'allocation',jsonb_build_object('trip_id',target,'revision_digest',version_digest,
     'payer',actor,'currency',leg->'currency','amount_minor',share,'quote_digest',
     encode(sha256(convert_to(terms::text,'UTF8')),'hex'))) ORDER BY idx)
   FROM jsonb_array_elements(q.legs) WITH ORDINALITY items(leg,ord)
   CROSS JOIN LATERAL (SELECT ord::int-1 idx,
    (v.allocations->(jsonb_array_length(r.binding->'stops')+ord::int-1)->>actor::text)::bigint share,
    jsonb_build_object('leg',leg,'passengers',coalesce(leg->'passengers',to_jsonb(r.attendees)),
     'origin_stop',r.binding->'origin_stop','return_stop',r.binding->'return_stop','origin',r.binding->'origin',
     'from_place',CASE WHEN leg->'from_stop'=r.binding->'origin_stop' THEN r.binding->'origin' ELSE
       (SELECT coalesce(s#>'{booking_service,movement,end_place}',s->'place') FROM jsonb_array_elements(r.binding->'stops') s WHERE s->'stop'=leg->'from_stop') END,
     'to_place',CASE WHEN leg->'to_stop'=r.binding->'return_stop' THEN r.binding->'origin' ELSE
       (SELECT s->'place' FROM jsonb_array_elements(r.binding->'stops') s WHERE s->'stop'=leg->'to_stop') END) terms) bound
   WHERE share BETWEEN 1 AND 9000000000000000 AND (leg->>'fare')::numeric BETWEEN share AND 9000000000000000),'[]'::jsonb) || coalesce((
  SELECT jsonb_agg(jsonb_build_object('line',idx,'provider',s#>'{booking_service,issuer}',
   'locator',jsonb_build_object('trip',target,'request',r.id,'quote',q.id,'line',idx,'receipt',s->'source_receipt'),
   'terms',terms,'shares',v.allocations->(ord::int-1),'allocation',jsonb_build_object('trip_id',target,'revision_digest',version_digest,
    'payer',actor,'currency',r.binding->'currency','amount_minor',share,'quote_digest',encode(sha256(convert_to(terms::text,'UTF8')),'hex'))) ORDER BY ord)
  FROM jsonb_array_elements(r.binding->'stops') WITH ORDINALITY a(s,ord)
  CROSS JOIN LATERAL (SELECT jsonb_array_length(q.legs)+ord::int-1 idx,(v.allocations->(ord::int-1)->>actor::text)::bigint share,
    jsonb_build_object('service',s->'booking_service','stop',s->'stop','place',s->'place','start',s->'start',
     'end',(s->>'start')::bigint+(s->>'duration')::bigint,'currency',r.binding->'currency','price',s->'price',
     'passengers',coalesce(r.binding->'stop_attendees'->(ord::int-1),to_jsonb(r.attendees)),
     'source_revision',s->'source_revision','source_receipt',s->'source_receipt') terms) material
  WHERE s?'booking_service' AND share BETWEEN 1 AND 9000000000000000 AND (s->>'price')::numeric>=share
 ),'[]'::jsonb));
END; $$;
COMMIT;
