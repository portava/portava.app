BEGIN;
CREATE TABLE public.trip_group_review_requests (
 id uuid PRIMARY KEY, context_id uuid NOT NULL REFERENCES public.event_menu_contexts ON DELETE CASCADE,
 candidate uuid NOT NULL REFERENCES public.events ON DELETE CASCADE, trip uuid NOT NULL REFERENCES public.trips ON DELETE CASCADE,
 viewer uuid NOT NULL, trip_version bigint NOT NULL, terms jsonb NOT NULL, source jsonb NOT NULL,
 members uuid[] NOT NULL, generation integer NOT NULL DEFAULT 0, active boolean NOT NULL DEFAULT true
);
CREATE UNIQUE INDEX trip_group_review_current ON public.trip_group_review_requests(context_id,candidate) WHERE active;
CREATE INDEX trip_group_review_by_trip ON public.trip_group_review_requests(trip) WHERE active;
CREATE TABLE public.trip_group_review_responses (
 request uuid REFERENCES public.trip_group_review_requests ON DELETE CASCADE, person uuid NOT NULL,
 revision integer NOT NULL DEFAULT 0, facts jsonb, native_calendar jsonb, approved_generation integer,
 PRIMARY KEY(request,person)
);
ALTER TABLE public.trip_group_review_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trip_group_review_responses ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.trip_group_review_requests,public.trip_group_review_responses FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT,UPDATE ON public.trip_group_review_requests,public.trip_group_review_responses TO service_role;
ALTER TABLE public.event_trips_group_reviews ADD COLUMN owner_request uuid REFERENCES public.trip_group_review_requests ON DELETE CASCADE;
CREATE UNIQUE INDEX event_trips_review_owner ON public.event_trips_group_reviews(owner_request);

-- Get current source and exact leg prices from the existing session, Events and Route Plans owners.
CREATE FUNCTION public.trip_group_review_source(ctx uuid,item uuid,t bigint)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 WITH matches AS (SELECT jsonb_build_object('candidate',a-'evidence','route',j->'context'->'routes'->(a->>'place_id'),
   'quote',q.command_id,'outbound',q.terms->'outbound','inbound',q.terms->'inbound',
   'origin',c.origin,'ready',c.starts_s,'deadline',c.ends_s,'currency',c.currency,'party',c.party,
   'until',least(c.until_s,c.ends_s,r.until_s,(a#>>'{source,valid_until_s}')::bigint)) AS payload
 FROM public.event_menu_contexts c
 CROSS JOIN LATERAL public.read_discovery_menu_shadow(c.viewer,c.device_session,c.surface,c.trip,c.city,t) j
 CROSS JOIN LATERAL jsonb_array_elements(j->'candidates') a
 JOIN public.event_menu_route_terms r ON r.context_id=ctx AND r.place_id=(a->>'place_id')::uuid
 JOIN public.route_plan_completed_quotes q ON q.plan_id=r.quote_plan AND q.binding->>'context'=ctx::text
  AND q.binding->>'place'=a->>'place_id' AND q.terms->>'receipt'=r.receipt
 WHERE c.id=ctx AND j#>>'{context,request_id}'=ctx::text AND a->>'candidate_id'=item::text
  AND a->>'kind'='outing' AND j->'context'->'routes' ? (a->>'place_id')
  AND (q.terms#>>'{outbound,seconds}')::bigint=r.out_seconds AND (q.terms#>>'{inbound,seconds}')::bigint=r.return_seconds
  AND (q.terms#>>'{outbound,fare_minor}')::bigint+(q.terms#>>'{inbound,fare_minor}')::bigint=r.cost_minor
  AND least((q.terms#>>'{outbound,until_s}')::bigint,(q.terms#>>'{inbound,until_s}')::bigint)=r.until_s
  AND q.binding->>'origin_stop'=r.origin_stop::text AND q.binding->>'visit_stop'=r.visit_stop::text
  AND (q.binding->>'origin_revision')::timestamptz=r.origin_revision AND (q.binding->>'visit_revision')::timestamptz=r.visit_revision
  AND least((q.terms#>>'{outbound,observed_s}')::bigint,(q.terms#>>'{inbound,observed_s}')::bigint)=r.observed_s
  AND q.command_id=(SELECT pub.command_id FROM public.event_menu_publications pub WHERE pub.kind='fare'
      AND pub.command_id=q.command_id AND pub.source_receipt=r.receipt))
 SELECT payload FROM matches WHERE (SELECT count(*) FROM matches)=1;
$$;

CREATE FUNCTION public.trip_group_review_members_ok(target uuid,event_key uuid,party uuid[])
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 SELECT NOT EXISTS(SELECT FROM unnest(party) person WHERE NOT EXISTS(
  SELECT FROM public.trip_members m JOIN public.profiles u ON u.id=m.user_id AND u.account_status='active'
  JOIN public.events e ON e.id=event_key
  WHERE m.trip_id=target AND m.user_id=person AND m.status='accepted' AND m.role IN ('owner','member')
  AND m.permissions->>'access' IS DISTINCT FROM 'retained_record_only'
  AND (e.visibility='public' OR (e.visibility='friends_only' AND (e.host_id=person OR EXISTS(
    SELECT FROM public.user_friendships f WHERE (f.user_a,f.user_b) IN ((person,e.host_id),(e.host_id,person))))))
  AND NOT EXISTS(SELECT FROM public.event_roles er WHERE er.event_id=e.id AND er.user_id=person AND er.role='banned')
  AND NOT EXISTS(SELECT FROM public.user_account_states s WHERE s.user_id=person AND s.state IN ('banned','suspended')
                 AND (s.expires_at IS NULL OR s.expires_at>statement_timestamp()))
  AND NOT EXISTS(SELECT FROM public.blocks b WHERE
    (b.blocker_id=person AND (b.blocked_id=ANY(party) OR b.blocked_id=e.host_id))
    OR (b.blocked_id=person AND (b.blocker_id=ANY(party) OR b.blocker_id=e.host_id)))) );
$$;

-- Read only this person's own private plans and explicit going attendance.
-- Undated or unresolved commitments withhold completeness for the requested horizon.
CREATE FUNCTION public.trip_group_native_calendar(target uuid,person uuid,lo bigint,hi bigint)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 WITH applicable AS (
 SELECT i.id,CASE WHEN i.creator_id=person OR (
   (i.privacy_scope IN ('crew','trip','public','friends_nearby') OR
     (i.privacy_scope='selected_participants' AND EXISTS(SELECT FROM public.trip_plan_item_audience a
        WHERE a.plan_item_id=i.id AND a.trip_id=target AND a.added_by=i.creator_id AND a.member_id=person)))
   AND (i.location_is_private IS FALSE OR EXISTS(SELECT FROM public.trip_private_anchor_shares s
     WHERE s.plan_item_id=i.id AND s.trip_id=target AND s.owner_id=i.creator_id AND s.member_id=person)))
   THEN i.place_id END AS place_id,floor(extract(epoch FROM i.starts_at))::bigint start_s,
  ceil(extract(epoch FROM i.ends_at))::bigint end_s FROM public.trip_plan_items i
 WHERE i.trip_id=target AND i.removed_at IS NULL AND coalesce(i.status,'') NOT IN ('cancelled','canceled')
 AND ((i.privacy_scope='private' AND i.creator_id=person) OR EXISTS(SELECT FROM public.trip_plan_participants a
    WHERE a.plan_id=i.id AND a.user_id=person AND a.attendance_state='going'))
 AND (i.starts_at IS NULL OR i.starts_at<to_timestamp(hi)) AND (i.ends_at IS NULL OR i.ends_at>to_timestamp(lo))
 ), complete AS (SELECT *,place_id IS NOT NULL AND start_s IS NOT NULL AND end_s>start_s AS ok FROM applicable)
 SELECT jsonb_build_object('complete',NOT EXISTS(SELECT FROM complete WHERE ok IS NOT TRUE),
  -- The kernel's trip-wide rules carry no personal attendance allocation.
  -- Keep a potentially applicable rule unknown instead of assuming that it belongs to everyone or nobody.
  'recurrence_complete',NOT EXISTS(SELECT FROM public.trip_commitment_recurrences rule WHERE rule.trip_id=target
    AND rule.effective_from<=(to_timestamp(hi-1) AT TIME ZONE rule.timezone)::date
    AND rule.effective_until>=(to_timestamp(lo-coalesce(extract(epoch FROM rule.duration),0)::bigint) AT TIME ZONE rule.timezone)::date),
  'unassigned_commitment',EXISTS(SELECT FROM public.trip_commitments cm WHERE cm.trip_id=target
    AND (cm.starts_at IS NULL OR cm.starts_at>=to_timestamp(lo))
    AND (coalesce(cm.required_arrival_at,cm.starts_at) IS NULL OR coalesce(cm.required_arrival_at,cm.starts_at)
         - coalesce(cm.prep_duration,interval '0')<to_timestamp(hi))),
  'commitments',coalesce(jsonb_agg(jsonb_build_object('id','trip:'||id,'place',place_id,'start',start_s,'end',end_s)
   ORDER BY id) FILTER(WHERE ok),'[]'::jsonb)) FROM complete;
$$;

-- Each actor can have a different ready time and firm return.
CREATE FUNCTION public.trip_group_review_calendar(r public.trip_group_review_requests,person uuid,facts jsonb)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 SELECT public.trip_group_native_calendar(r.trip,person,
   least((r.source->>'ready')::bigint,(facts->>'ready_at')::bigint),
   greatest((r.source->>'deadline')::bigint,(facts->>'deadline')::bigint));
$$;

CREATE FUNCTION public.trip_group_review_current(r public.trip_group_review_requests,t bigint)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 SELECT r.active AND t<(r.source->>'until')::bigint
 AND EXISTS(SELECT FROM public.trips WHERE id=r.trip AND version=r.trip_version)
 AND public.trip_group_review_members_ok(r.trip,r.candidate,r.members)
 AND public.trip_group_review_source(r.context_id,r.candidate,t)=r.source;
$$;

-- Publish a new immutable evaluator input only after all personal shares and
-- the exact positive expenditures are current for the same material generation.
CREATE FUNCTION public.publish_trip_group_review(r public.trip_group_review_requests,t bigint)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE
 a jsonb:=r.source->'candidate'; c text:=r.terms->>'currency'; place text:=a->>'place_id';
 origin text:=r.source->>'origin'; ready bigint:=(r.source->>'ready')::bigint; deadline bigint:=(r.source->>'deadline')::bigint;
 people jsonb:='[]'; travel jsonb:='[]'; coverage jsonb:='{}'; costs jsonb:='{}'; all_routes boolean:=true;
 activity jsonb; actor_id uuid; row_data public.trip_group_review_responses; f jsonb; nm jsonb;
 charge bigint; amount bigint; leg jsonb; direction text; attending boolean;
BEGIN
 DELETE FROM public.event_trips_group_reviews WHERE owner_request=r.id;
 FOREACH actor_id IN ARRAY r.members LOOP
  SELECT * INTO row_data FROM public.trip_group_review_responses WHERE request=r.id AND person=actor_id;
  f:=row_data.facts;
  IF f IS NULL THEN RETURN; END IF;
  nm:=public.trip_group_review_calendar(r,actor_id,f);
  IF nm IS DISTINCT FROM row_data.native_calendar THEN RETURN; END IF;
  attending:=(r.terms->'attendees') ? actor_id::text;
  amount:=coalesce((r.terms->'shares'->>actor_id::text)::bigint,0);
  charge:=amount + CASE WHEN actor_id=r.viewer THEN (r.terms->>'fare_minor')::bigint ELSE 0 END;
  IF charge>0 AND row_data.approved_generation IS DISTINCT FROM r.generation THEN RETURN; END IF;
  IF amount>0 THEN costs:=costs||jsonb_build_object(actor_id,jsonb_build_object(c,amount)); END IF;
  IF attending THEN coverage:=coverage||jsonb_build_object(actor_id,f->'coverage'); END IF;
  people:=people||jsonb_build_object('id',actor_id,
    'calendar_complete',(f->>'calendar_complete')::boolean AND (nm->>'complete')::boolean AND NOT (nm->>'unassigned_commitment')::boolean,
    'recurrence_complete',(f->>'recurrence_complete')::boolean AND (nm->>'recurrence_complete')::boolean,'commitments',(nm->'commitments')||(f->'commitments'),
    'origin',jsonb_build_object('place',origin,'ready_at',f->'ready_at','confirmed',f->'origin_confirmed'),
    'endpoint',jsonb_build_object('place',origin,'deadline',f->'deadline','prep',f->'endpoint_prep','access',f->'endpoint_access'),
    'budget',jsonb_build_object(c,f->'budget_minor'),'reserve',jsonb_build_object(c,f->'reserve_minor'),
    'walk_limit',f->'walk_limit','requirements',f->'requirements','modes',f->'modes','goals',f->'goals');
  IF NOT attending THEN CONTINUE; END IF;
  IF NOT (f->>'use_group_route')::boolean THEN all_routes:=false; CONTINUE; END IF;
  FOREACH direction IN ARRAY ARRAY['outbound','inbound'] LOOP
   leg:=r.source->direction;
   travel:=travel||jsonb_build_object('id',actor_id::text||':'||direction,'person',actor_id,
     'from',CASE WHEN direction='outbound' THEN origin ELSE place END,'to',CASE WHEN direction='outbound' THEN place ELSE origin END,
     'duration',leg->'seconds','mode',leg->'mode','depart_from',ready,'depart_until',deadline+1,
     'walking',CASE WHEN direction='outbound' THEN f->'outward_walking' ELSE f->'return_walking' END,
     'access',CASE WHEN direction='outbound' THEN f->'outward_access' ELSE f->'return_access' END,
     'costs',jsonb_build_object(c,CASE WHEN actor_id=r.viewer THEN (leg->>'fare_minor')::bigint ELSE 0 END),
     'valid_until',r.source#>'{route,valid_until_s}');
  END LOOP;
 END LOOP;
 activity:=jsonb_build_object('id',r.candidate,'source_key','pde:'||r.candidate,'place',place,
   'starts',jsonb_build_array(greatest(ready+(r.source#>>'{route,out_s}')::bigint,(a->>'available_from_s')::bigint)),
   'duration',a->'duration_s','attendees',r.terms->'attendees','price',jsonb_build_object(c,a->'cost_minor'),
   'costs',costs,'coverage',coverage,'capacity_required',true,'capacity',a->'capacity',
   'access',coalesce((SELECT jsonb_object_agg(x,'yes'::text) FROM jsonb_array_elements_text(a->'verified_requirements') x),'{}'),
   'open_windows',jsonb_build_array(jsonb_build_array(a->'available_from_s',a->'available_until_s')),
   'valid_until',a#>'{source,valid_until_s}');
 INSERT INTO public.event_trips_group_reviews(context_id,candidate,trip,trip_version,observed_s,expires_s,scenario,owner_request)
 VALUES(r.context_id,r.candidate,r.trip,r.trip_version,t,(r.source->>'until')::bigint,
   jsonb_build_object('id',r.id,'now',t,'horizon',jsonb_build_array(t,deadline),'travel_complete',all_routes,
     'participants',people,'activities',jsonb_build_array(activity),'travel',travel),r.id);
END; $$;

CREATE FUNCTION public.trip_group_review_action(actor uuid,target uuid,device uuid,request_key uuid,operation text,p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE
 t bigint:=floor(extract(epoch FROM statement_timestamp())); r public.trip_group_review_requests;
 ctx public.event_menu_contexts; src jsonb; party uuid[]; old uuid; trip_v bigint;
 mine public.trip_group_review_responses; f jsonb; native jsonb; method text:=p->>'action'; expenditure bigint;
 forbidden jsonb:='{"error":"forbidden"}'; conflict jsonb:='{"error":"conflict"}';
BEGIN
 IF operation IN ('terms','open') THEN
  SELECT * INTO ctx FROM public.event_menu_contexts WHERE id=(p->>'context')::uuid AND viewer=actor AND device_session=device
    AND (trip IS NULL OR trip=target);
  IF NOT FOUND THEN RETURN forbidden; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text,4090));
  PERFORM pg_advisory_xact_lock(hashtextextended(ctx.id::text||(p->>'event'),4090));
  SELECT version INTO trip_v FROM public.trips WHERE id=target AND lower(destination_city)=lower(ctx.city);
  IF NOT FOUND THEN RETURN forbidden; END IF;
  IF NOT public.trip_group_review_members_ok(target,(p->>'event')::uuid,ARRAY[actor]) THEN RETURN forbidden; END IF;
  src:=public.trip_group_review_source(ctx.id,(p->>'event')::uuid,t);
  IF src IS NULL THEN RETURN conflict; END IF;
  IF operation='terms' THEN
   SELECT id INTO old FROM public.trip_group_review_requests WHERE context_id=ctx.id AND candidate=(p->>'event')::uuid AND active;
   RETURN jsonb_build_object('context',ctx.id,'event',p->'event','replaces',old,'currency',src->'currency',
     'source_revision',src#>'{candidate,source,revision}','quote',src->'quote','price_minor',src#>'{candidate,cost_minor}',
     'fare_minor',src#>'{route,cost_minor}','party',ctx.party,'origin',src->'origin','place',src#>'{candidate,place_id}',
     'ready',src->'ready','deadline',src->'deadline','expires',src->'until');
  END IF;
  SELECT array_agg(x ORDER BY x) INTO party FROM (
   SELECT value::uuid x FROM jsonb_array_elements_text(p->'attendees')
   UNION SELECT key::uuid FROM jsonb_object_keys(p->'shares') key) people;
  IF cardinality(party)>16 OR NOT ((p->'attendees') ? actor::text) OR jsonb_array_length(p->'attendees')<>ctx.party
   OR NOT public.trip_group_review_members_ok(target,(p->>'event')::uuid,party) THEN RETURN forbidden; END IF;
  IF src->>'currency'<>p->>'currency' OR src#>'{candidate,cost_minor}'<>p->'price_minor'
    OR src#>'{candidate,source,revision}'<>p->'source_revision' OR src->>'quote'<>p->>'quote'
    OR src#>'{route,cost_minor}'<>p->'fare_minor'
    OR coalesce((p->'shares'->>actor::text)::numeric,0)+(p->>'fare_minor')::numeric>9007199254740991
    OR (SELECT coalesce(sum(value::numeric),0) FROM jsonb_each_text(p->'shares'))<>(p->>'price_minor')::numeric
    THEN RETURN conflict; END IF;
  SELECT id INTO old FROM public.trip_group_review_requests WHERE context_id=ctx.id AND candidate=(p->>'event')::uuid
    AND active FOR UPDATE;
  IF old=(p->>'request')::uuid THEN
   IF EXISTS(SELECT FROM public.trip_group_review_requests WHERE id=old AND terms=p AND trip=target AND trip_version=trip_v AND source=src)
    THEN RETURN jsonb_build_object('request',old); END IF;
   RETURN conflict;
  END IF;
  IF old IS DISTINCT FROM (p->>'replaces')::uuid OR EXISTS(SELECT FROM public.trip_group_review_requests WHERE id=(p->>'request')::uuid)
    THEN RETURN conflict; END IF;
  UPDATE public.trip_group_review_requests SET active=false WHERE id=old;
  -- An older service-issued 4266 receipt has no participant provenance. Retire it on a verified replacement.
  DELETE FROM public.event_trips_group_reviews WHERE owner_request=old OR
    (owner_request IS NULL AND context_id=ctx.id AND candidate=(p->>'event')::uuid);
  UPDATE public.trip_group_review_responses SET facts=NULL,native_calendar=NULL,approved_generation=NULL WHERE request=old;
  INSERT INTO public.trip_group_review_requests(id,context_id,candidate,trip,viewer,trip_version,terms,source,members)
   VALUES((p->>'request')::uuid,ctx.id,(p->>'event')::uuid,target,actor,trip_v,p,src,party) RETURNING * INTO r;
  INSERT INTO public.trip_group_review_responses(request,person) SELECT r.id,person FROM unnest(party) person;
  RETURN jsonb_build_object('request',r.id);
 END IF;
 IF operation='read' AND request_key IS NULL THEN
  RETURN jsonb_build_object('requests',coalesce((SELECT jsonb_agg(id ORDER BY id) FROM public.trip_group_review_requests x
    WHERE x.trip=target AND x.active AND actor=ANY(x.members) AND public.trip_group_review_current(x,t)),'[]'));
 END IF;
 SELECT * INTO r FROM public.trip_group_review_requests WHERE id=request_key AND trip=target AND actor=ANY(members) AND active FOR UPDATE;
 IF NOT FOUND THEN RETURN forbidden; END IF;
 SELECT * INTO STRICT mine FROM public.trip_group_review_responses WHERE request=r.id AND person=actor;
 expenditure:=coalesce((r.terms->'shares'->>actor::text)::bigint,0)+CASE WHEN actor=r.viewer THEN (r.terms->>'fare_minor')::bigint ELSE 0 END;
 IF operation='respond' AND method IN ('withdraw_amount','withdraw_participant') THEN
  IF mine.revision<>(p->>'expected')::int OR (method='withdraw_amount' AND expenditure=0) THEN RETURN conflict; END IF;
  IF method='withdraw_participant' THEN
   UPDATE public.trip_group_review_responses SET facts=NULL,native_calendar=NULL,approved_generation=NULL,revision=revision+1
    WHERE request=r.id AND person=actor;
   UPDATE public.trip_group_review_requests SET generation=generation+1 WHERE id=r.id;
  ELSE
   UPDATE public.trip_group_review_responses SET approved_generation=NULL,revision=revision+1 WHERE request=r.id AND person=actor;
  END IF;
  DELETE FROM public.event_trips_group_reviews WHERE owner_request=r.id;
  RETURN jsonb_build_object('status','withdrawn','revision',mine.revision+1);
 END IF;
 IF public.trip_group_review_current(r,t) IS NOT TRUE THEN RETURN forbidden; END IF;
 IF operation='read' THEN
  RETURN jsonb_build_object('request',r.id,'generation',r.generation,'revision',mine.revision,'event',r.candidate,
   'source_revision',r.terms->'source_revision','quote',r.terms->'quote',
   'attendees',r.terms->'attendees','currency',r.terms->'currency',
   'price_minor',r.terms->'price_minor','fare_minor',r.terms->'fare_minor','my_amount_minor',expenditure,
   'my_activity_minor',coalesce((r.terms->'shares'->>actor::text)::bigint,0),
   'ready',r.source->'ready','deadline',r.source->'deadline','origin',r.source->'origin',
   'place',r.source#>'{candidate,place_id}','duration',r.source#>'{candidate,duration_s}',
   'available_from',r.source#>'{candidate,available_from_s}','available_until',r.source#>'{candidate,available_until_s}',
   'outbound',jsonb_build_object('mode',r.source#>'{outbound,mode}','seconds',r.source#>'{outbound,seconds}','fare_minor',r.source#>'{outbound,fare_minor}'),
   'inbound',jsonb_build_object('mode',r.source#>'{inbound,mode}','seconds',r.source#>'{inbound,seconds}','fare_minor',r.source#>'{inbound,fare_minor}'),'expires',r.source->'until',
   'shared',mine.facts IS NOT NULL,'amount_approved',coalesce(mine.approved_generation=r.generation,false));
 END IF;
 IF operation<>'respond' OR mine.revision<>(p->>'expected')::int THEN RETURN conflict; END IF;
 IF method='share' THEN
  f:=p->'facts';
  IF actor=r.viewer AND ((f->>'ready_at')::bigint<>(r.source->>'ready')::bigint OR
     (f->>'deadline')::bigint<>(r.source->>'deadline')::bigint OR NOT (f->>'use_group_route')::boolean)
     THEN RETURN conflict; END IF;
  native:=public.trip_group_review_calendar(r,actor,f);
  UPDATE public.trip_group_review_responses SET facts=f,native_calendar=native,revision=revision+1 WHERE request=r.id AND person=actor;
  UPDATE public.trip_group_review_requests SET generation=generation+1 WHERE id=r.id RETURNING * INTO r;
 ELSIF method='approve_amount' THEN
  IF r.generation<>(p->>'generation')::int OR r.terms->>'currency'<>p->>'currency' OR expenditure<>(p->>'amount_minor')::bigint
   OR EXISTS(SELECT FROM public.trip_group_review_responses x WHERE x.request=r.id AND
    (x.facts IS NULL OR x.native_calendar IS DISTINCT FROM public.trip_group_review_calendar(r,x.person,x.facts))) THEN RETURN conflict; END IF;
  UPDATE public.trip_group_review_responses SET approved_generation=r.generation,revision=revision+1 WHERE request=r.id AND person=actor;
 ELSE RETURN conflict;
 END IF;
 PERFORM public.publish_trip_group_review(r,t);
 RETURN jsonb_build_object('status','recorded','generation',r.generation,'revision',mine.revision+1);
END; $$;

-- A subsequent invitation starts with fresh consent, including when the trip version is unchanged.
CREATE FUNCTION public.retire_member_group_reviews() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE retired uuid[];
BEGIN
 IF TG_OP='UPDATE' THEN
  IF NEW.trip_id=OLD.trip_id AND NEW.user_id=OLD.user_id AND NEW.status='accepted' AND NEW.role IN ('owner','member')
   AND NEW.permissions->>'access' IS DISTINCT FROM 'retained_record_only' THEN RETURN NULL; END IF;
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(OLD.trip_id::text,4090));
 WITH changed AS (UPDATE public.trip_group_review_requests SET active=false
   WHERE trip=OLD.trip_id AND OLD.user_id=ANY(members) AND active RETURNING id)
 SELECT array_agg(id) INTO retired FROM changed;
 DELETE FROM public.event_trips_group_reviews WHERE owner_request=ANY(retired);
 UPDATE public.trip_group_review_responses SET facts=NULL,native_calendar=NULL,approved_generation=NULL
  WHERE request=ANY(retired);
 RETURN NULL;
END; $$;
REVOKE ALL ON FUNCTION public.retire_member_group_reviews() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER retire_member_group_reviews AFTER DELETE OR UPDATE OF trip_id,user_id,status,role,permissions ON public.trip_members
 FOR EACH ROW EXECUTE FUNCTION public.retire_member_group_reviews();

-- Retained receipts cannot authorize a newly edited native calendar, including
-- an edit after the worker started. The existing handoff performs this read twice.
ALTER FUNCTION public.read_event_trips_proposal(uuid,uuid,uuid,uuid,bigint) RENAME TO read_event_trips_proposal_4089;
CREATE FUNCTION public.read_event_trips_proposal(v uuid,d uuid,b uuid,i uuid,at_s bigint)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 SELECT job FROM public.read_event_trips_proposal_4089(v,d,b,i,at_s) job
 JOIN public.event_trips_group_reviews g ON g.id=(job->>'review')::uuid
 JOIN public.trip_group_review_requests r ON r.id=g.owner_request
 WHERE public.trip_group_review_current(r,at_s)
 AND NOT EXISTS(SELECT FROM public.trip_group_review_responses a WHERE a.request=r.id AND
   a.native_calendar IS DISTINCT FROM public.trip_group_review_calendar(r,a.person,a.facts));
$$;
REVOKE ALL ON FUNCTION public.trip_group_review_source(uuid,uuid,bigint),public.trip_group_review_members_ok(uuid,uuid,uuid[]),
 public.trip_group_native_calendar(uuid,uuid,bigint,bigint),public.trip_group_review_calendar(public.trip_group_review_requests,uuid,jsonb),
 public.trip_group_review_current(public.trip_group_review_requests,bigint),
 public.publish_trip_group_review(public.trip_group_review_requests,bigint),public.trip_group_review_action(uuid,uuid,uuid,uuid,text,jsonb),
 public.read_event_trips_proposal(uuid,uuid,uuid,uuid,bigint) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.trip_group_review_source(uuid,uuid,bigint),public.trip_group_review_members_ok(uuid,uuid,uuid[]),
 public.trip_group_native_calendar(uuid,uuid,bigint,bigint),public.trip_group_review_calendar(public.trip_group_review_requests,uuid,jsonb),
 public.trip_group_review_current(public.trip_group_review_requests,bigint),
 public.publish_trip_group_review(public.trip_group_review_requests,bigint),public.trip_group_review_action(uuid,uuid,uuid,uuid,text,jsonb),
 public.read_event_trips_proposal(uuid,uuid,uuid,uuid,bigint) TO service_role;
COMMIT;
