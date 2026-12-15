BEGIN;
-- Evidence for delivered legacy lists only. One opaque response plus event id
-- identifies an item. Its 1-based position is its ordinal in the immutable array.
-- Qualification is explicitly assigned by the trusted evidence owner. An
-- active login alone never qualifies an actor for behavioral evidence.
CREATE TABLE public.event_menu_evidence_actors (
 viewer uuid PRIMARY KEY REFERENCES public.profiles ON DELETE CASCADE, qualified boolean NOT NULL
);
CREATE TABLE public.event_menu_private_hides (
 viewer uuid REFERENCES public.profiles ON DELETE CASCADE, event uuid REFERENCES public.events ON DELETE CASCADE,
 occurred timestamptz NOT NULL, PRIMARY KEY(viewer,event)
);
ALTER TABLE public.event_menu_evidence_actors ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.event_menu_private_hides ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.event_menu_evidence_actors,public.event_menu_private_hides FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT,UPDATE ON public.event_menu_evidence_actors TO service_role;
GRANT SELECT,INSERT ON public.event_menu_private_hides TO service_role;
CREATE TABLE public.event_menu_legacy_responses (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), viewer uuid NOT NULL REFERENCES public.profiles ON DELETE CASCADE,
 device uuid NOT NULL, session_id uuid NOT NULL, surface text NOT NULL CHECK (surface IN ('pulse','trip_planning')),
 trip uuid, city text NOT NULL, items uuid[] NOT NULL,
 issued timestamptz NOT NULL, expires timestamptz NOT NULL CHECK (expires>issued), qualified_at_issue boolean NOT NULL
);
CREATE TABLE public.event_menu_legacy_actions (
 response uuid NOT NULL REFERENCES public.event_menu_legacy_responses ON DELETE CASCADE,
 event uuid NOT NULL REFERENCES public.events ON DELETE CASCADE, kind text NOT NULL CHECK(kind IN ('visible_impression','save','trip_add','hide')),
 occurred timestamptz NOT NULL, owner_item uuid, PRIMARY KEY(response,event,kind)
);
CREATE UNIQUE INDEX event_menu_added_item_once ON public.event_menu_legacy_actions(owner_item) WHERE kind='trip_add';
CREATE INDEX event_menu_response_by_actor ON public.event_menu_legacy_responses(viewer,device,session_id);
ALTER TABLE public.event_menu_legacy_responses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.event_menu_legacy_actions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.event_menu_legacy_responses,public.event_menu_legacy_actions FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT ON public.event_menu_legacy_responses,public.event_menu_legacy_actions TO service_role;

CREATE FUNCTION public.event_menu_legacy_list(v uuid,d uuid,s text,tr uuid,c text,ids uuid[]) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE t timestamptz:=statement_timestamp(); ctx public.event_menu_contexts; batch uuid:=gen_random_uuid(); shown uuid[]; deadline timestamptz;
BEGIN
 IF d IS NULL OR s NOT IN ('pulse','trip_planning') OR (s='pulse')<>(tr IS NULL) OR c IS NULL
   OR cardinality(ids)>256 OR cardinality(ids)<>(SELECT count(DISTINCT id) FROM unnest(ids) id)
   OR NOT EXISTS(SELECT FROM public.profiles WHERE id=v AND account_status='active') THEN RETURN NULL; END IF;
 IF tr IS NOT NULL AND NOT EXISTS(SELECT FROM public.trips a JOIN public.trip_members m ON m.trip_id=a.id
   WHERE a.id=tr AND lower(a.destination_city)=lower(c) AND m.user_id=v AND m.status='accepted' AND m.role IN ('owner','member')
   AND m.permissions->>'access' IS DISTINCT FROM 'retained_record_only') THEN RETURN NULL; END IF;
 SELECT coalesce(array_agg(i ORDER BY ord),'{}') INTO shown FROM unnest(ids) WITH ORDINALITY e(i,ord)
 WHERE NOT EXISTS(SELECT FROM public.event_menu_private_hides h WHERE h.viewer=v AND h.event=i);
 BEGIN
   SELECT * INTO STRICT ctx FROM public.event_menu_contexts WHERE viewer=v AND device_session=d AND surface=s
   AND trip IS NOT DISTINCT FROM tr AND lower(city)=lower(c) AND observed_s<=extract(epoch FROM t)
   AND least(ends_s,until_s)>extract(epoch FROM t);
 EXCEPTION WHEN no_data_found THEN NULL;
 WHEN too_many_rows THEN RETURN jsonb_build_object('items',shown,'response',NULL); END;
 deadline:=least(t+interval '5 minutes',to_timestamp(least(ctx.ends_s,ctx.until_s)));
 IF cardinality(shown)>0 THEN
   INSERT INTO public.event_menu_legacy_responses VALUES(batch,v,d,coalesce(ctx.session_id,batch),s,tr,c,shown,t,deadline,
     EXISTS(SELECT FROM public.event_menu_evidence_actors a WHERE a.viewer=v AND a.qualified));
 ELSE batch:=NULL; END IF;
 RETURN jsonb_build_object('items',shown,'response',batch);
END; $$;

CREATE FUNCTION public.event_menu_legacy_action(v uuid,d uuid,b uuid,i uuid,k text,target_trip uuid,plan_item uuid,action_at timestamptz) RETURNS text
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE r public.event_menu_legacy_responses; t timestamptz:=clock_timestamp(); prior public.event_menu_legacy_actions;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(b::text,4086));
 t:=coalesce(action_at,clock_timestamp());
 SELECT * INTO r FROM public.event_menu_legacy_responses WHERE id=b AND viewer=v AND device=d;
 IF NOT FOUND OR NOT (i=ANY(r.items)) OR NOT EXISTS(SELECT FROM public.profiles WHERE id=v AND account_status='active')
   OR k NOT IN ('visible_impression','save','trip_add','hide') THEN RETURN 'refused'; END IF;
 IF r.trip IS NOT NULL AND NOT EXISTS(SELECT FROM public.trip_members WHERE trip_id=r.trip AND user_id=v AND status='accepted'
   AND role IN ('owner','member') AND permissions->>'access' IS DISTINCT FROM 'retained_record_only') THEN RETURN 'refused'; END IF;
 IF k='trip_add' AND (plan_item IS NULL OR target_trip IS NULL OR (r.trip IS NOT NULL AND target_trip<>r.trip)) THEN RETURN 'refused'; END IF;
 IF NOT r.qualified_at_issue OR NOT EXISTS(SELECT FROM public.event_menu_evidence_actors WHERE viewer=v AND qualified) THEN
   IF k<>'hide' OR t<r.issued OR t>=r.expires THEN RETURN 'refused'; END IF;
   INSERT INTO public.event_menu_private_hides VALUES(v,i,t) ON CONFLICT DO NOTHING;
   RETURN 'private_hidden';
 END IF;
 SELECT * INTO prior FROM public.event_menu_legacy_actions WHERE response=b AND event=i AND kind=k;
 IF FOUND THEN RETURN CASE WHEN prior.owner_item IS NOT DISTINCT FROM plan_item THEN 'replayed' ELSE 'refused' END; END IF;
 IF t>clock_timestamp() OR clock_timestamp()-t>interval '24 hours' OR t<r.issued OR t>=r.expires THEN RETURN 'expired'; END IF;
 IF k IN ('save','trip_add') AND NOT EXISTS(SELECT FROM public.event_menu_legacy_actions WHERE response=b AND event=i
   AND kind='visible_impression' AND occurred<=t) THEN RETURN 'visible_required'; END IF;
 INSERT INTO public.event_menu_legacy_actions VALUES(b,i,k,t,plan_item) ON CONFLICT DO NOTHING;
 IF NOT FOUND THEN RETURN 'refused'; END IF;
 IF k='hide' THEN INSERT INTO public.event_menu_private_hides VALUES(v,i,t) ON CONFLICT DO NOTHING; END IF;
 RETURN 'accepted';
END; $$;

-- An attributed owner command must belong to this actor/device/item even
-- when an expired receipt can no longer earn behavioral evidence.
CREATE FUNCTION public.check_event_menu_binding(v uuid,d uuid,b uuid,i uuid,destination uuid) RETURNS void
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT EXISTS(SELECT FROM public.event_menu_legacy_responses r JOIN public.profiles p ON p.id=r.viewer
   WHERE r.id=b AND r.viewer=v AND r.device=d AND i=ANY(r.items) AND p.account_status='active'
   AND (r.trip IS NULL OR ((destination IS NULL OR r.trip=destination) AND EXISTS(SELECT FROM public.trip_members m
     WHERE m.trip_id=r.trip AND m.user_id=v AND m.status='accepted' AND m.role IN ('owner','member')
       AND m.permissions->>'access' IS DISTINCT FROM 'retained_record_only')))) THEN
   RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Event list is unavailable';
 END IF;
END; $$;
REVOKE ALL ON FUNCTION public.check_event_menu_binding(uuid,uuid,uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.check_event_menu_binding(uuid,uuid,uuid,uuid,uuid) TO service_role;

-- The owner writes a new bookmark and its optional attribution together.
CREATE FUNCTION public.event_menu_owned_save(v uuid,d uuid,b uuid,i uuid) RETURNS text
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE t timestamptz:=statement_timestamp();
BEGIN
 PERFORM public.check_event_menu_binding(v,d,b,i,NULL);
 INSERT INTO public.event_saves(event_id,user_id,saved_at) VALUES(i,v,t) ON CONFLICT(event_id,user_id) DO NOTHING;
 IF NOT FOUND THEN RETURN 'already_saved'; END IF;
 RETURN public.event_menu_legacy_action(v,d,b,i,'save',NULL,NULL,t);
END; $$;
REVOKE ALL ON FUNCTION public.event_menu_owned_save(uuid,uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.event_menu_owned_save(uuid,uuid,uuid,uuid) TO service_role;

-- The receipt belongs to private evidence and never enters a shared command,
-- plan row or outbox payload. A failed transaction can be retried by its owner.
CREATE FUNCTION public.event_menu_kernel_add(p_command jsonb,d uuid,b uuid,action_at timestamptz) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE result jsonb;
BEGIN
 IF p_command->>'type' IS DISTINCT FROM 'ADD_PLAN' OR p_command#>>'{payload,source_type}' IS DISTINCT FROM 'event'
   THEN RAISE EXCEPTION 'Expected an event itinerary add'; END IF;
 PERFORM public.check_event_menu_binding((p_command->>'actor_user_id')::uuid,d,b,(p_command#>>'{payload,source_id}')::uuid,(p_command->>'trip_id')::uuid);
 result:=public.trip_kernel_execute(p_command);
 IF (result->>'ok')::boolean AND NOT coalesce((result->>'duplicate')::boolean,false) THEN
   PERFORM public.event_menu_legacy_action((p_command->>'actor_user_id')::uuid,d,b,(p_command#>>'{payload,source_id}')::uuid,
     'trip_add',(p_command->>'trip_id')::uuid,(result#>>'{result,id}')::uuid,action_at);
 END IF;
 RETURN result;
END; $$;

CREATE FUNCTION public.event_menu_legacy_add(v uuid,d uuid,b uuid,action_at timestamptz,p_item jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE row_data public.trip_plan_items; result public.trip_plan_items;
BEGIN
 row_data:=jsonb_populate_record(NULL::public.trip_plan_items,p_item);
 IF row_data.source_type IS DISTINCT FROM 'event' THEN RAISE EXCEPTION 'Expected an event itinerary add'; END IF;
 PERFORM public.check_event_menu_binding(v,d,b,row_data.source_id::uuid,row_data.trip_id);
 INSERT INTO public.trip_plan_items(trip_id,creator_id,title,category,status,source_type,source_id,starts_at,ends_at,location_name,lat,lng,sort_order)
 VALUES(row_data.trip_id,v,row_data.title,row_data.category,row_data.status,row_data.source_type,row_data.source_id,row_data.starts_at,
   row_data.ends_at,row_data.location_name,row_data.lat,row_data.lng,row_data.sort_order) RETURNING * INTO result;
 PERFORM public.event_menu_legacy_action(v,d,b,result.source_id::uuid,'trip_add',result.trip_id,result.id,action_at);
 RETURN to_jsonb(result);
END; $$;
REVOKE ALL ON FUNCTION public.event_menu_kernel_add(jsonb,uuid,uuid,timestamptz), public.event_menu_legacy_add(uuid,uuid,uuid,timestamptz,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.event_menu_kernel_add(jsonb,uuid,uuid,timestamptz), public.event_menu_legacy_add(uuid,uuid,uuid,timestamptz,jsonb) TO service_role;

-- Retire the legacy served-as-seen projection, including its 2048-row refusal.
DO $migration$
DECLARE f text; old text;
BEGIN
 SELECT pg_get_functiondef('public.publish_event_menu(text,uuid,uuid,uuid,jsonb)'::regprocedure) INTO f;
 old:=substring(f FROM '(?s)seen:=ARRAY\(SELECT DISTINCT item_id::uuid.*?IF cardinality\(seen\)>2048 THEN RETURN ''invalid''; END IF;');
 IF old IS NULL THEN RAISE EXCEPTION 'session publisher changed'; END IF;
 EXECUTE replace(f,old,'seen:=ARRAY[]::uuid[];');
END; $migration$;

ALTER FUNCTION public.read_event_menu_shadow(uuid,uuid,text,uuid,text,uuid[],jsonb,bigint) RENAME TO read_event_menu_owner_4085;
CREATE FUNCTION public.read_event_menu_shadow(p_viewer uuid,p_device uuid,p_surface text,p_trip uuid,p_city text,p_events uuid[],p_versions jsonb,p_now bigint)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
WITH snapshot AS MATERIALIZED (SELECT public.read_event_menu_owner_4085(p_viewer,p_device,p_surface,p_trip,p_city,p_events,p_versions,p_now) j),
seen AS (SELECT DISTINCT a.event FROM snapshot JOIN public.event_menu_legacy_responses r ON r.viewer=p_viewer
 JOIN public.event_menu_legacy_actions a ON a.response=r.id WHERE a.event=ANY(p_events) AND a.kind='visible_impression'
 AND a.occurred<to_timestamp(p_now+1) AND r.device=p_device AND r.surface=p_surface AND r.trip IS NOT DISTINCT FROM p_trip
 AND lower(r.city)=j#>>'{context,city_id}' AND r.session_id=(j#>>'{context,session_id}')::uuid)
SELECT jsonb_set(jsonb_set(j,'{context,seen_ids}',coalesce((SELECT jsonb_agg(event ORDER BY event) FROM seen),'[]')),
 '{context,hidden_ids}',coalesce((SELECT jsonb_agg(id ORDER BY id) FROM
 (SELECT jsonb_array_elements_text(j#>'{context,hidden_ids}') id INTERSECT SELECT unnest(p_events)::text
 UNION SELECT event::text FROM public.event_menu_private_hides WHERE viewer=p_viewer AND event=ANY(p_events)
 AND occurred<to_timestamp(p_now+1)) u),'[]')) FROM snapshot;
$$;
REVOKE ALL ON FUNCTION public.read_event_menu_shadow(uuid,uuid,text,uuid,text,uuid[],jsonb,bigint),public.event_menu_legacy_list(uuid,uuid,text,uuid,text,uuid[]),public.event_menu_legacy_action(uuid,uuid,uuid,uuid,text,uuid,uuid,timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.read_event_menu_shadow(uuid,uuid,text,uuid,text,uuid[],jsonb,bigint),public.event_menu_legacy_list(uuid,uuid,text,uuid,text,uuid[]),public.event_menu_legacy_action(uuid,uuid,uuid,uuid,text,uuid,uuid,timestamptz) TO service_role;
COMMIT;
