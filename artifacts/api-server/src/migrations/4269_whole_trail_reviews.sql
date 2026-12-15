BEGIN;

-- An authored sequence of canonical visits. A themed Trail's content membership is unordered.
CREATE TABLE public.trail_itinerary_layouts (
 id uuid PRIMARY KEY, trail uuid NOT NULL REFERENCES public.trails ON DELETE CASCADE,
 author_id uuid NOT NULL, trail_updated timestamptz NOT NULL, places uuid[] NOT NULL,
 previous uuid, current boolean NOT NULL DEFAULT true,
 CHECK (cardinality(places) BETWEEN 2 AND 16)
);
CREATE UNIQUE INDEX trail_current_layout ON public.trail_itinerary_layouts(trail) WHERE current;
CREATE TABLE public.trail_itinerary_requests (
 id uuid PRIMARY KEY, layout uuid NOT NULL REFERENCES public.trail_itinerary_layouts ON DELETE CASCADE,
 context_id uuid NOT NULL REFERENCES public.event_menu_contexts ON DELETE CASCADE,
 plan uuid NOT NULL REFERENCES public.route_plans ON DELETE CASCADE, trip uuid NOT NULL REFERENCES public.trips ON DELETE CASCADE,
 viewer uuid NOT NULL, attendees uuid[] NOT NULL, payers uuid[] NOT NULL, binding jsonb NOT NULL,
 previous uuid, active boolean NOT NULL DEFAULT true
);
CREATE INDEX trail_requests_scope ON public.trail_itinerary_requests(context_id,layout) WHERE active;
CREATE TABLE public.trail_itinerary_quotes (
 id uuid PRIMARY KEY, request uuid NOT NULL REFERENCES public.trail_itinerary_requests ON DELETE CASCADE,
 previous uuid, legs jsonb NOT NULL, current boolean NOT NULL DEFAULT true
);
CREATE UNIQUE INDEX trail_current_quote ON public.trail_itinerary_quotes(request) WHERE current;
CREATE TABLE public.trail_itinerary_versions (
 id uuid PRIMARY KEY, quote uuid NOT NULL REFERENCES public.trail_itinerary_quotes ON DELETE CASCADE,
 previous uuid, allocations jsonb NOT NULL, current boolean NOT NULL DEFAULT true, generation int NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX trail_current_split ON public.trail_itinerary_versions(quote) WHERE current;
CREATE TABLE public.trail_itinerary_contributions (
 version uuid NOT NULL REFERENCES public.trail_itinerary_versions ON DELETE CASCADE, person uuid NOT NULL,
 revision int NOT NULL DEFAULT 0, facts jsonb, calendar jsonb, approved int, PRIMARY KEY(version,person)
);
CREATE TABLE public.trail_itinerary_decisions (
 version uuid NOT NULL REFERENCES public.trail_itinerary_versions ON DELETE CASCADE, person uuid NOT NULL, revision int NOT NULL,
 generation int NOT NULL, action text NOT NULL CHECK(action IN ('share','approve','withdraw')), quote uuid NOT NULL,
 currency text NOT NULL, amount numeric, decided_at timestamptz NOT NULL DEFAULT statement_timestamp(),
 PRIMARY KEY(version,person,revision)
);
ALTER TABLE public.trail_itinerary_decisions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.trail_itinerary_decisions FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT ON public.trail_itinerary_decisions TO service_role;
ALTER TABLE public.trail_itinerary_layouts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trail_itinerary_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trail_itinerary_quotes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trail_itinerary_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trail_itinerary_contributions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.trail_itinerary_layouts, public.trail_itinerary_requests,public.trail_itinerary_quotes,
 public.trail_itinerary_versions,public.trail_itinerary_contributions FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT,UPDATE ON public.trail_itinerary_layouts,public.trail_itinerary_requests,public.trail_itinerary_quotes,
 public.trail_itinerary_versions,public.trail_itinerary_contributions TO service_role;

CREATE FUNCTION public.publish_trail_layout(actor uuid,item uuid,p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE tr public.trails; old uuid; ids uuid[]; prior public.trail_itinerary_layouts;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(item::text,4092));
 SELECT * INTO tr FROM public.trails WHERE id=item AND review_state='approved' AND lifecycle_status='active';
 IF NOT FOUND OR NOT EXISTS(SELECT FROM public.profiles WHERE id=actor AND account_status='active' AND (id=tr.created_by OR role='admin'))
 THEN RETURN '{"error":"forbidden"}'; END IF;
 IF tr.updated_at<>(p->>'trail_version')::timestamptz THEN RETURN '{"error":"conflict"}'; END IF;
 SELECT array_agg(value::uuid ORDER BY ord) INTO ids FROM jsonb_array_elements_text(p->'places') WITH ORDINALITY e(value,ord);
 SELECT * INTO prior FROM public.trail_itinerary_layouts WHERE id=(p->>'id')::uuid;
 IF FOUND THEN
  IF prior.trail=item AND prior.author_id=actor AND prior.places=ids AND prior.trail_updated=tr.updated_at
    AND prior.previous IS NOT DISTINCT FROM (p->>'replaces')::uuid THEN RETURN jsonb_build_object('layout',prior.id,'current',prior.current); END IF;
  RETURN '{"error":"conflict"}';
 END IF;
 SELECT id INTO old FROM public.trail_itinerary_layouts WHERE trail=item AND current;
 IF old IS DISTINCT FROM (p->>'replaces')::uuid OR EXISTS(SELECT FROM unnest(ids) place WHERE NOT EXISTS(
   SELECT FROM public.places pl WHERE pl.id=place AND pl.status='active' AND pl.merged_into_place_id IS NULL AND public.canonical_place_is_visible(pl.id))
   OR EXISTS(SELECT FROM public.hidden_gems g WHERE public.roam_gem_place_key(g)=place AND g.sensitivity_level IS DISTINCT FROM 'public'))
 THEN RETURN '{"error":"conflict"}'; END IF;
 UPDATE public.trail_itinerary_layouts SET current=false WHERE id=old;
 INSERT INTO public.trail_itinerary_layouts(id,trail,author_id,trail_updated,places,previous)
 VALUES((p->>'id')::uuid,item,actor,tr.updated_at,ids,old);
 RETURN jsonb_build_object('layout',p->'id','current',true);
END; $$;

-- Reconstruct the material from owners on every authorization and final selection read.
CREATE FUNCTION public.trail_itinerary_binding(target uuid,ctx uuid,plan_id uuid,layout_id uuid,crew uuid[],payers uuid[],t bigint)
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
 AND v.terms->>'currency'=c.currency AND (v.terms->>'party')::int=c.party AND (v.terms->>'observed_s')::bigint<=t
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
 FROM scope c CROSS JOIN material m JOIN ordered o ON o.pos=1 JOIN ordered last ON last.pos=cardinality(c.places)+2
 JOIN public.places origin ON origin.id=c.origin AND origin.status='active' AND origin.merged_into_place_id IS NULL
 WHERE public.canonical_place_is_visible(origin.id) AND o.source_type='place' AND o.source_id=c.origin::text
 AND last.source_type='place' AND last.source_id=c.origin::text AND o.ties=1 AND last.ties=1
 AND o.checkpoint_status='pending' AND last.checkpoint_status='pending' AND m.n=cardinality(c.places)
 AND (SELECT count(*) FROM ordered)=cardinality(c.places)+2
 AND NOT EXISTS(SELECT FROM visits a JOIN visits b ON b.pos=a.pos+1 WHERE (a.facts->>'start')::bigint>=(b.facts->>'start')::bigint);
$$;
CREATE FUNCTION public.trail_request_current(r public.trail_itinerary_requests,t bigint) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 SELECT r.active AND r.binding=public.trail_itinerary_binding(r.trip,r.context_id,r.plan,r.layout,r.attendees,r.payers,t);
$$;

CREATE FUNCTION public.open_trail_itinerary(actor uuid,device uuid,target uuid,p jsonb) RETURNS jsonb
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
 material:=public.trail_itinerary_binding(target,c.id,(p->>'plan')::uuid,layout.id,crew,payers,t);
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

CREATE FUNCTION public.pending_trail_fares(after_id uuid) RETURNS SETOF jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 SELECT jsonb_build_object('request',r.id,'plan',r.plan,'layout',r.layout,'origin_stop',r.binding->'origin_stop','return_stop',r.binding->'return_stop',
  'origin',r.binding->'origin','stops',(SELECT jsonb_agg(jsonb_build_object('stop',s->'stop','place',s->'place','start',s->'start') ORDER BY ord)
   FROM jsonb_array_elements(r.binding->'stops') WITH ORDINALITY e(s,ord)),
  'ready',r.binding->'ready','deadline',r.binding->'deadline','party',r.binding->'party','currency',r.binding->'currency','replaces',q.id)
 FROM public.trail_itinerary_requests r LEFT JOIN public.trail_itinerary_quotes q ON q.request=r.id AND q.current
 WHERE (after_id IS NULL OR r.id>after_id) AND public.trail_request_current(r,floor(extract(epoch FROM statement_timestamp()))::bigint)
 AND (q.id IS NULL OR EXISTS(SELECT FROM jsonb_array_elements(q.legs) leg WHERE (leg->>'until')::bigint<=extract(epoch FROM statement_timestamp())))
 ORDER BY r.id LIMIT 50;
$$;

CREATE FUNCTION public.publish_trail_fares(plan_id uuid,p jsonb) RETURNS jsonb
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
  IF leg->'from_stop'<>stops->idx OR leg->'to_stop'<>stops->(idx+1) OR leg->'party'<>r.binding->'party'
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

CREATE FUNCTION public.trail_person_calendar(r public.trail_itinerary_requests,actor uuid,f jsonb) RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 SELECT public.trip_group_native_calendar(r.trip,actor,least((r.binding->>'ready')::bigint,(f->>'ready_at')::bigint),
   greatest((r.binding->>'deadline')::bigint,(f->>'deadline')::bigint));
$$;

CREATE FUNCTION public.trail_review_action(actor uuid,device uuid,target uuid,request_id uuid,op text,p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE r public.trail_itinerary_requests; q public.trail_itinerary_quotes; v public.trail_itinerary_versions; old uuid;
 mine public.trail_itinerary_contributions; charges jsonb; split jsonb; costs jsonb; idx int:=0; amount numeric;
 t bigint:=floor(extract(epoch FROM statement_timestamp())); conflict jsonb:='{"error":"conflict"}';
BEGIN
 SELECT * INTO r FROM public.trail_itinerary_requests WHERE id=request_id AND trip=target AND actor=ANY(attendees||payers) FOR UPDATE;
 IF NOT FOUND THEN RETURN '{"error":"forbidden"}'; END IF;
 SELECT * INTO q FROM public.trail_itinerary_quotes WHERE request=r.id AND current;
 SELECT * INTO v FROM public.trail_itinerary_versions WHERE quote=q.id AND current;
 SELECT * INTO mine FROM public.trail_itinerary_contributions WHERE version=v.id AND person=actor;
 IF op='withdraw' AND v.id=(p->>'version')::uuid AND mine.revision=(p->>'expected')::int THEN
  UPDATE public.trail_itinerary_contributions SET facts=NULL,calendar=NULL,approved=NULL,revision=revision+1 WHERE version=v.id AND person=actor;
  UPDATE public.trail_itinerary_versions SET generation=generation+1 WHERE id=v.id;
  INSERT INTO public.trail_itinerary_decisions(version,person,revision,generation,action,quote,currency)
   VALUES(v.id,actor,mine.revision+1,v.generation+1,op,q.id,r.binding->>'currency');
  RETURN jsonb_build_object('withdrawn',true,'revision',mine.revision+1);
 END IF;
 IF public.trail_request_current(r,t) IS NOT TRUE THEN RETURN conflict; END IF;
 IF q.id IS NOT NULL AND EXISTS(SELECT FROM jsonb_array_elements(q.legs) leg WHERE (leg->>'until')::bigint<=t) THEN RETURN conflict; END IF;
 IF op='allocate' THEN
  IF actor<>r.viewer OR NOT EXISTS(SELECT FROM public.event_menu_contexts WHERE id=r.context_id AND device_session=device) THEN RETURN '{"error":"forbidden"}'; END IF;
  IF q.id IS NULL OR q.id<>(p->>'quote')::uuid THEN RETURN conflict; END IF;
  IF v.id=(p->>'id')::uuid AND v.allocations=p->'allocations' AND v.previous IS NOT DISTINCT FROM (p->>'replaces')::uuid
   THEN RETURN jsonb_build_object('version',v.id); END IF;
  IF v.id IS DISTINCT FROM (p->>'replaces')::uuid OR EXISTS(SELECT FROM public.trail_itinerary_versions WHERE id=(p->>'id')::uuid) THEN RETURN conflict; END IF;
  SELECT jsonb_agg(s->'price' ORDER BY ord) INTO costs FROM jsonb_array_elements(r.binding->'stops') WITH ORDINALITY e(s,ord);
  SELECT costs||jsonb_agg(s->'fare' ORDER BY ord) INTO costs FROM jsonb_array_elements(q.legs) WITH ORDINALITY e(s,ord);
  IF jsonb_array_length(costs)<>jsonb_array_length(p->'allocations') THEN RETURN conflict; END IF;
  FOR split IN SELECT value FROM jsonb_array_elements(p->'allocations') LOOP
   IF EXISTS(SELECT FROM jsonb_object_keys(split) k WHERE NOT k::uuid=ANY(r.payers)) OR
     (SELECT coalesce(sum(value::numeric),0) FROM jsonb_each_text(split))<>(costs->>idx)::numeric THEN RETURN conflict; END IF;
   idx:=idx+1;
  END LOOP;
  IF EXISTS(SELECT FROM jsonb_array_elements(p->'allocations') x CROSS JOIN LATERAL jsonb_each_text(x) share
   GROUP BY share.key HAVING sum(share.value::numeric)>9007199254740991) THEN RETURN conflict; END IF;
  UPDATE public.trail_itinerary_versions SET current=false WHERE id=v.id;
  INSERT INTO public.trail_itinerary_versions(id,quote,previous,allocations) VALUES((p->>'id')::uuid,q.id,v.id,p->'allocations');
  INSERT INTO public.trail_itinerary_contributions(version,person) SELECT DISTINCT (p->>'id')::uuid,m FROM unnest(r.attendees||r.payers) m;
  RETURN jsonb_build_object('version',p->'id');
 END IF;
 SELECT coalesce(jsonb_agg(coalesce(s->actor::text,'0') ORDER BY ord),'[]'),
   coalesce(sum((s->>actor::text)::numeric),0) INTO charges,amount FROM jsonb_array_elements(v.allocations) WITH ORDINALITY e(s,ord);
 IF op='read' THEN
  RETURN jsonb_build_object('request',r.id,'scope','whole_trail','layout',r.layout,'version',v.id,'generation',v.generation,
   'trail',r.binding->'trail','origin',r.binding->'origin','ready',r.binding->'ready','deadline',r.binding->'deadline',
   'currency',r.binding->'currency','quote',q.id,'stops',(SELECT jsonb_agg(s-'source_receipt' ORDER BY ord) FROM jsonb_array_elements(r.binding->'stops') WITH ORDINALITY e(s,ord)),
   'legs',(SELECT jsonb_agg(l-'receipt' ORDER BY ord) FROM jsonb_array_elements(q.legs) WITH ORDINALITY e(l,ord)),'attendees',r.attendees,
   'my_shares',charges,'my_amount',amount,'revision',mine.revision,'approved',coalesce(mine.approved=v.generation,false));
 END IF;
 IF v.id IS NULL OR v.id<>(p->>'version')::uuid OR mine.revision<>(p->>'expected')::int THEN RETURN conflict; END IF;
 IF op='share' THEN
  IF actor=r.viewer AND ((p#>>'{facts,ready_at}')::bigint<>(r.binding->>'ready')::bigint OR
     (p#>>'{facts,deadline}')::bigint<>(r.binding->>'deadline')::bigint OR
     (p#>>'{facts,budget_minor}')::bigint-(p#>>'{facts,reserve_minor}')::bigint<>(r.binding->>'budget_minor')::bigint OR
     NOT ((p#>'{facts,requirements}') @> (r.binding->'requirements') AND (r.binding->'requirements') @> (p#>'{facts,requirements}'))) THEN RETURN conflict; END IF;
  IF jsonb_array_length(p#>'{facts,stop_coverage}')<>jsonb_array_length(r.binding->'stops') THEN RETURN conflict; END IF;
  UPDATE public.trail_itinerary_contributions SET facts=p->'facts',calendar=public.trail_person_calendar(r,actor,p->'facts'),
   approved=NULL,revision=revision+1 WHERE version=v.id AND person=actor;
  UPDATE public.trail_itinerary_versions SET generation=generation+1 WHERE id=v.id;
 ELSIF op='approve' THEN
  IF v.generation<>(p->>'generation')::int OR q.id<>(p->>'quote')::uuid OR r.binding->>'currency'<>p->>'currency'
    OR amount<>(p->>'amount')::numeric OR EXISTS(SELECT FROM public.trail_itinerary_contributions x WHERE x.version=v.id
     AND (x.facts IS NULL OR x.calendar IS DISTINCT FROM public.trail_person_calendar(r,x.person,x.facts))) THEN RETURN conflict; END IF;
  UPDATE public.trail_itinerary_contributions SET approved=v.generation,revision=revision+1 WHERE version=v.id AND person=actor;
 ELSE RETURN conflict; END IF;
 INSERT INTO public.trail_itinerary_decisions(version,person,revision,generation,action,quote,currency,amount)
  VALUES(v.id,actor,mine.revision+1,v.generation+CASE WHEN op='share' THEN 1 ELSE 0 END,op,q.id,r.binding->>'currency',
    CASE WHEN op='approve' THEN amount END);
 RETURN jsonb_build_object('revision',mine.revision+1);
END; $$;
CREATE FUNCTION public.ready_whole_trail(actor uuid,device uuid,item uuid,version_id uuid,t bigint)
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
 AND personal.ok AND public.trail_request_current(r,t)
 AND NOT EXISTS(SELECT FROM jsonb_array_elements(q.legs) leg WHERE (leg->>'until')::bigint<=t)
 ORDER BY r.id;
$$;

CREATE FUNCTION public.list_trail_reviews(actor uuid,target uuid) RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 SELECT jsonb_build_object('requests',coalesce(jsonb_agg(jsonb_build_object('request',r.id,'context',r.context_id,'trail',r.binding->'trail',
   'layout',r.layout,'current',public.trail_request_current(r,floor(extract(epoch FROM statement_timestamp()))::bigint)) ORDER BY r.id),'[]'))
 FROM public.trail_itinerary_requests r WHERE r.trip=target AND r.active AND actor=ANY(r.attendees||r.payers)
 AND EXISTS(SELECT FROM public.trip_members m WHERE m.trip_id=target AND m.user_id=actor AND m.status='accepted' AND m.role IN ('owner','member')
 AND m.permissions->>'access' IS DISTINCT FROM 'retained_record_only')
 AND (r.viewer=actor OR public.trail_request_current(r,floor(extract(epoch FROM statement_timestamp()))::bigint));
$$;
CREATE FUNCTION public.read_trail_layout(actor uuid,item uuid) RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 SELECT jsonb_build_object('layout',l.id,'trail_version',tr.updated_at,
   'places',CASE WHEN visible.ok AND l.trail_updated=tr.updated_at THEN l.places END)
 FROM public.trails tr JOIN public.profiles viewer ON viewer.id=actor AND viewer.account_status='active'
 JOIN public.profiles author ON author.id=tr.created_by AND author.account_status='active'
 LEFT JOIN public.trail_itinerary_layouts l ON l.trail=tr.id AND l.current
 CROSS JOIN LATERAL (SELECT NOT EXISTS(SELECT FROM unnest(l.places) stop WHERE
    public.canonical_place_is_visible(stop) IS NOT TRUE OR EXISTS(SELECT FROM public.hidden_gems g
    WHERE public.roam_gem_place_key(g)=stop AND g.sensitivity_level IS DISTINCT FROM 'public')) AS ok) visible
 WHERE tr.id=item AND tr.review_state='approved' AND tr.lifecycle_status='active'
 AND NOT EXISTS(SELECT FROM public.user_account_states st WHERE st.user_id IN (actor,tr.created_by) AND st.state IN ('banned','suspended')
    AND (st.expires_at IS NULL OR st.expires_at>statement_timestamp()))
 AND NOT EXISTS(SELECT FROM public.blocks WHERE (blocker_id,blocked_id) IN ((actor,tr.created_by),(tr.created_by,actor)))
 AND (visible.ok OR tr.created_by=actor OR viewer.role='admin');
$$;
REVOKE ALL ON FUNCTION public.list_trail_reviews(uuid,uuid),public.read_trail_layout(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.list_trail_reviews(uuid,uuid),public.read_trail_layout(uuid,uuid) TO service_role;

CREATE FUNCTION public.retire_member_trail_reviews() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public AS $$
BEGIN
 IF TG_OP='UPDATE' THEN
  IF NEW.trip_id=OLD.trip_id AND NEW.user_id=OLD.user_id AND NEW.status='accepted' AND NEW.role IN ('owner','member')
   AND NEW.permissions->>'access' IS DISTINCT FROM 'retained_record_only' THEN RETURN NULL; END IF;
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(OLD.trip_id::text,4090));
 UPDATE public.trail_itinerary_requests SET active=false WHERE active AND trip=OLD.trip_id AND OLD.user_id=ANY(attendees||payers);
 RETURN NULL;
END; $$;
CREATE TRIGGER retire_member_trail_reviews AFTER DELETE OR UPDATE OF trip_id,user_id,status,role,permissions ON public.trip_members
 FOR EACH ROW EXECUTE FUNCTION public.retire_member_trail_reviews();
REVOKE ALL ON FUNCTION public.retire_member_trail_reviews() FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.publish_trail_layout(uuid,uuid,jsonb), public.trail_itinerary_binding(uuid,uuid,uuid,uuid,uuid[],uuid[],bigint),
 public.trail_request_current(public.trail_itinerary_requests,bigint),public.open_trail_itinerary(uuid,uuid,uuid,jsonb),
 public.pending_trail_fares(uuid),public.publish_trail_fares(uuid,jsonb),public.trail_person_calendar(public.trail_itinerary_requests,uuid,jsonb),
 public.trail_review_action(uuid,uuid,uuid,uuid,text,jsonb),public.ready_whole_trail(uuid,uuid,uuid,uuid,bigint) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.publish_trail_layout(uuid,uuid,jsonb), public.trail_itinerary_binding(uuid,uuid,uuid,uuid,uuid[],uuid[],bigint),
 public.trail_request_current(public.trail_itinerary_requests,bigint),public.open_trail_itinerary(uuid,uuid,uuid,jsonb),
 public.pending_trail_fares(uuid),public.publish_trail_fares(uuid,jsonb),public.trail_person_calendar(public.trail_itinerary_requests,uuid,jsonb),
 public.trail_review_action(uuid,uuid,uuid,uuid,text,jsonb),public.ready_whole_trail(uuid,uuid,uuid,uuid,bigint) TO service_role;
COMMIT;
