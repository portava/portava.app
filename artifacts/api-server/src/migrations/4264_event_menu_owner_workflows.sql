BEGIN;

-- Reviewers open the exact event revision before submitting their decision.
CREATE FUNCTION public.event_source_review_editor(p_event uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 SELECT jsonb_build_object('event',e.id,'event_revision',e.updated_at,'price_type',e.price_type,
   'next_revision',coalesce(s.revision,0)+1,'previous_review',to_jsonb(s))
 FROM public.events e LEFT JOIN public.event_menu_source_terms s ON s.event_id=e.id WHERE e.id=p_event
$$;

-- The plan owner selects a stop pair. The server binds the plan, stops,
-- current session and party before a routing producer can return measurements.
CREATE TABLE public.route_plan_quote_requests (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 plan_id uuid NOT NULL REFERENCES public.route_plans ON DELETE CASCADE,
 context_id uuid NOT NULL REFERENCES public.event_menu_contexts ON DELETE CASCADE,
 binding jsonb NOT NULL UNIQUE
);
ALTER TABLE public.route_plan_quote_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.route_plan_quote_requests FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT ON public.route_plan_quote_requests TO service_role;

CREATE FUNCTION public.request_route_plan_quote(p_plan uuid,p_viewer uuid,p_device uuid,p_origin uuid,p_visit uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE
 t bigint:=floor(extract(epoch FROM statement_timestamp()));
 scope jsonb;
 request_id uuid;
BEGIN
 IF p_origin=p_visit THEN RETURN NULL; END IF;
 SELECT jsonb_build_object('plan',r.id,'plan_revision',r.updated_at,'context',c.id,'place',pl.id,
   'origin_stop',a.id,'origin_revision',a.updated_at,'visit_stop',b.id,'visit_revision',b.updated_at,
   'party',c.party,'currency',c.currency,'until_s',least(c.ends_s,c.until_s)) INTO STRICT scope
 FROM public.route_plans r
 JOIN public.profiles u ON u.id=r.owner_user_id AND u.account_status='active'
 JOIN public.route_stops a ON a.route_plan_id=r.id AND a.id=p_origin
 JOIN public.route_stops b ON b.route_plan_id=r.id AND b.id=p_visit
 JOIN public.event_menu_contexts c ON c.viewer=u.id AND c.device_session=p_device
   AND c.trip IS NOT DISTINCT FROM r.trip_id AND c.surface=CASE WHEN r.trip_id IS NULL THEN 'pulse' ELSE 'trip_planning' END
   AND c.observed_s<=t AND least(c.ends_s,c.until_s)>t AND public.event_menu_stop_matches(a,c.origin,c)
 JOIN public.places origin ON origin.id=c.origin AND origin.status='active' AND origin.merged_into_place_id IS NULL
   AND lower(origin.city)=lower(c.city)
 LEFT JOIN public.trip_plan_items i ON b.source_type='plan_item' AND i.id::text=b.source_id
   AND i.trip_id=c.trip AND i.creator_id=c.viewer AND i.removed_at IS NULL AND i.source_type='place'
 JOIN public.places pl ON pl.id::text=CASE WHEN b.source_type='place' THEN b.source_id ELSE i.source_id END
   AND lower(pl.city)=lower(c.city) AND pl.status='active' AND pl.merged_into_place_id IS NULL
 WHERE r.id=p_plan AND r.owner_user_id=p_viewer AND r.status IN ('draft','active')
   AND (c.trip IS NULL OR EXISTS(SELECT FROM public.trip_members m JOIN public.trips tr ON tr.id=m.trip_id
     WHERE m.trip_id=c.trip AND lower(tr.destination_city)=lower(c.city) AND m.user_id=c.viewer AND m.status='accepted'
     AND m.role IN ('owner','member') AND m.permissions->>'access' IS DISTINCT FROM 'retained_record_only'))
 FOR SHARE OF r,a,b,c;
 PERFORM pg_advisory_xact_lock(hashtextextended(scope::text,4087));
 SELECT id INTO request_id FROM public.route_plan_quote_requests WHERE binding=scope;
 IF NOT FOUND THEN
   INSERT INTO public.route_plan_quote_requests(plan_id,context_id,binding)
   VALUES(p_plan,(scope->>'context')::uuid,scope) RETURNING id INTO request_id;
 END IF;
 RETURN jsonb_build_object('request',request_id,'party',scope->'party','currency',scope->'currency','until_s',scope->'until_s');
EXCEPTION WHEN no_data_found OR too_many_rows THEN RETURN NULL;
END; $$;
REVOKE ALL ON FUNCTION public.request_route_plan_quote(uuid,uuid,uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.request_route_plan_quote(uuid,uuid,uuid,uuid,uuid) TO service_role;

-- The immutable routing-owner receipt preserves the independently priced legs.
-- A successful completion and its private ranking projection commit together.
CREATE TABLE public.route_plan_completed_quotes (
 command_id uuid PRIMARY KEY REFERENCES public.event_menu_publications(command_id) ON DELETE CASCADE,
 plan_id uuid NOT NULL REFERENCES public.route_plans(id) ON DELETE CASCADE,
 binding jsonb NOT NULL,
 terms jsonb NOT NULL
);
ALTER TABLE public.route_plan_completed_quotes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.route_plan_completed_quotes FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT ON public.route_plan_completed_quotes TO service_role;

CREATE FUNCTION public.complete_route_plan_quote(p_plan uuid,p_command uuid,p jsonb) RETURNS text
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE
 outbound jsonb := p->'outbound';
 inbound jsonb := p->'inbound';
 observed bigint := least((outbound->>'observed_s')::bigint,(inbound->>'observed_s')::bigint);
 latest bigint := greatest((outbound->>'observed_s')::bigint,(inbound->>'observed_s')::bigint);
 deadline bigint := least((outbound->>'until_s')::bigint,(inbound->>'until_s')::bigint);
 total numeric := (outbound->>'fare_minor')::numeric+(inbound->>'fare_minor')::numeric;
 status text;
 prior public.route_plan_completed_quotes;
 scope jsonb;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(p_command::text,4084));
 SELECT * INTO prior FROM public.route_plan_completed_quotes WHERE command_id=p_command;
 IF FOUND THEN
   RETURN CASE WHEN prior.plan_id=p_plan AND prior.terms=p THEN 'replayed' ELSE 'conflict' END;
 END IF;
 SELECT q.binding INTO scope FROM public.route_plan_quote_requests q
 JOIN public.event_menu_contexts c ON c.id=q.context_id
 JOIN public.places origin ON origin.id=c.origin AND origin.status='active' AND origin.merged_into_place_id IS NULL
   AND lower(origin.city)=lower(c.city)
 JOIN public.profiles u ON u.id=c.viewer AND u.account_status='active'
 JOIN public.places pl ON pl.id=(q.binding->>'place')::uuid AND pl.status='active'
   AND pl.merged_into_place_id IS NULL AND lower(pl.city)=lower(c.city)
 WHERE q.id=(p->>'request')::uuid AND q.plan_id=p_plan FOR SHARE OF c;
 IF NOT FOUND THEN RETURN 'conflict'; END IF;
 IF outbound->>'from_stop' IS DISTINCT FROM scope->>'origin_stop' OR outbound->>'to_stop' IS DISTINCT FROM scope->>'visit_stop'
 OR inbound->>'from_stop' IS DISTINCT FROM scope->>'visit_stop' OR inbound->>'to_stop' IS DISTINCT FROM scope->>'origin_stop'
 OR outbound->>'currency' IS DISTINCT FROM inbound->>'currency'
 OR outbound->>'party' IS DISTINCT FROM inbound->>'party'
 OR (outbound->>'provider'=inbound->>'provider' AND outbound->>'receipt'=inbound->>'receipt')
 OR latest>floor(extract(epoch FROM statement_timestamp())) OR deadline<=latest OR total>9007199254740991
 THEN RETURN 'invalid'; END IF;

 status:=public.publish_event_menu('fare',NULL,NULL,p_command,jsonb_build_object(
   'plan',p_plan,'context',scope->'context','receipt',p->'receipt','plan_revision',scope->'plan_revision',
   'origin_stop',scope->'origin_stop','visit_stop',scope->'visit_stop','origin_revision',scope->'origin_revision',
   'visit_revision',scope->'visit_revision','place',scope->'place','party',outbound->'party','currency',outbound->'currency',
   'observed_s',observed,'until_s',deadline,'cost_minor',total,
   'outward',outbound,'homeward',inbound));
 IF status='published' THEN
   INSERT INTO public.route_plan_completed_quotes VALUES(p_command,p_plan,scope,p);
 END IF;
 RETURN status;
END; $$;
REVOKE ALL ON FUNCTION public.complete_route_plan_quote(uuid,uuid,jsonb), public.event_source_review_editor(uuid)
 FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.complete_route_plan_quote(uuid,uuid,jsonb), public.event_source_review_editor(uuid)
 TO service_role;
CREATE INDEX route_plan_completed_by_request ON public.route_plan_completed_quotes ((terms->>'request'));
CREATE FUNCTION public.pending_route_plan_quotes(p_after uuid) RETURNS SETOF jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 SELECT (q.binding - 'context') || jsonb_build_object('request',q.id)
 FROM public.route_plan_quote_requests q
 JOIN public.event_menu_contexts c ON c.id=q.context_id
 JOIN public.places origin ON origin.id=c.origin AND origin.status='active' AND origin.merged_into_place_id IS NULL
   AND lower(origin.city)=lower(c.city)
 JOIN public.profiles u ON u.id=c.viewer AND u.account_status='active'
 JOIN public.route_plans r ON r.id=q.plan_id AND r.owner_user_id=c.viewer AND r.trip_id IS NOT DISTINCT FROM c.trip
   AND r.status IN ('draft','active') AND r.updated_at=(q.binding->>'plan_revision')::timestamptz
 JOIN public.route_stops a ON a.id=(q.binding->>'origin_stop')::uuid AND a.route_plan_id=r.id
   AND a.updated_at=(q.binding->>'origin_revision')::timestamptz AND public.event_menu_stop_matches(a,c.origin,c)
 JOIN public.route_stops b ON b.id=(q.binding->>'visit_stop')::uuid AND b.route_plan_id=r.id
   AND b.updated_at=(q.binding->>'visit_revision')::timestamptz AND public.event_menu_stop_matches(b,(q.binding->>'place')::uuid,c)
 JOIN public.places pl ON pl.id=(q.binding->>'place')::uuid AND pl.status='active'
   AND pl.merged_into_place_id IS NULL AND lower(pl.city)=lower(c.city)
 WHERE (p_after IS NULL OR q.id>p_after) AND least(c.ends_s,c.until_s)>extract(epoch FROM statement_timestamp())
   AND (c.trip IS NULL OR EXISTS(SELECT FROM public.trip_members m JOIN public.trips tr ON tr.id=m.trip_id
     WHERE m.trip_id=c.trip AND lower(tr.destination_city)=lower(c.city) AND m.user_id=c.viewer AND m.status='accepted'
     AND m.role IN ('owner','member') AND m.permissions->>'access' IS DISTINCT FROM 'retained_record_only'))
   AND NOT EXISTS(SELECT FROM public.route_plan_completed_quotes done WHERE done.terms->>'request'=q.id::text
     AND least((done.terms#>>'{outbound,until_s}')::bigint,(done.terms#>>'{inbound,until_s}')::bigint)>extract(epoch FROM statement_timestamp()))
 ORDER BY q.id LIMIT 50
$$;
REVOKE ALL ON FUNCTION public.pending_route_plan_quotes(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.pending_route_plan_quotes(uuid) TO service_role;
COMMIT;
