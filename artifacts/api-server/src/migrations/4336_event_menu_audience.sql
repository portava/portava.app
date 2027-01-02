BEGIN;
-- 4263 owns both menu receipts and actions. Keep existing receipts immutable.
-- Old responses have no source proof and require a fresh list for new actions.
ALTER TABLE public.event_menu_legacy_responses ADD COLUMN source_bindings jsonb;

-- Recheck the native audience in one bounded read. The route still owns the
-- specialist trust/age gates. Bind the exact source those gates inspected.
CREATE FUNCTION public.event_menu_current_sources(actor uuid,wanted uuid[])
RETURNS TABLE(item uuid,binding jsonb)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 SELECT e.id,jsonb_build_array(e.host_id,
   to_char(e.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
   e.visibility,s.revision::text)
 FROM public.events e
 JOIN public.profiles host ON host.id=e.host_id AND host.account_status='active'
 JOIN public.profiles viewer ON viewer.id=actor AND viewer.account_status='active'
 LEFT JOIN public.event_menu_source_terms s ON s.event_id=e.id
 WHERE cardinality(wanted) BETWEEN 1 AND 256 AND e.id=ANY(wanted) AND e.updated_at IS NOT NULL
 AND e.state NOT IN ('draft','cancelled','archived')
 AND (e.visibility='public' OR (e.visibility='friends_only' AND (actor=e.host_id OR EXISTS(
   SELECT FROM public.user_friendships f WHERE (f.user_a,f.user_b) IN ((actor,e.host_id),(e.host_id,actor))))))
 AND NOT EXISTS(SELECT FROM public.blocks b WHERE (b.blocker_id,b.blocked_id) IN ((actor,e.host_id),(e.host_id,actor)))
 AND NOT EXISTS(SELECT FROM public.event_roles r WHERE r.event_id=e.id AND r.user_id=actor AND r.role='banned')
 AND NOT EXISTS(SELECT FROM public.user_account_states st WHERE st.user_id IN (actor,e.host_id)
   AND st.state IN ('suspended','banned') AND (st.expires_at IS NULL OR st.expires_at>statement_timestamp()))
$$;
REVOKE ALL ON FUNCTION public.event_menu_current_sources(uuid,uuid[]) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.event_menu_current_sources(uuid,uuid[]) TO service_role;

-- Stop if the installation differs from the reviewed owners. Preserve the
-- existing function identities, permissions, replay and private hide rules.
DO $verify$
DECLARE target regprocedure; expected text;
BEGIN
 FOR target,expected IN SELECT * FROM (VALUES
   ('public.event_menu_legacy_list(uuid,uuid,text,uuid,text,uuid[])'::regprocedure,'659eb9a96043f4c3ffd613cc0ef74b5543c777f5266c18effe99836efdf4e4e3'),
   ('public.event_menu_legacy_action(uuid,uuid,uuid,uuid,text,uuid,uuid,timestamptz)'::regprocedure,'7164b61f5365f8812da9f47e809acbe9553bd21ed9523ddbdfaee69a903e9ebf'),
   ('public.check_event_menu_binding(uuid,uuid,uuid,uuid,uuid)'::regprocedure,'b7d2d542a55ed590899f4574257397a91e05d750011a3b4bb1f28cf95435e794')
 ) AS bodies(proc,digest) LOOP
   IF (SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') FROM pg_proc WHERE oid=target AND NOT prosecdef)
      IS DISTINCT FROM expected THEN RAISE EXCEPTION 'Unexpected event menu owner %',target; END IF;
 END LOOP;
END $verify$;

CREATE OR REPLACE FUNCTION public.event_menu_legacy_list(v uuid,d uuid,s text,tr uuid,c text,ids uuid[]) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE t timestamptz:=statement_timestamp(); ctx public.event_menu_contexts; batch uuid:=gen_random_uuid(); shown uuid[]; bindings jsonb; deadline timestamptz;
BEGIN
 IF d IS NULL OR s NOT IN ('pulse','trip_planning') OR (s='pulse')<>(tr IS NULL) OR c IS NULL
   OR cardinality(ids)>256 OR cardinality(ids)<>(SELECT count(DISTINCT id) FROM unnest(ids) id)
   OR NOT EXISTS(SELECT FROM public.profiles WHERE id=v AND account_status='active') THEN RETURN NULL; END IF;
 IF tr IS NOT NULL AND NOT EXISTS(SELECT FROM public.trips a JOIN public.trip_members m ON m.trip_id=a.id
   WHERE a.id=tr AND lower(a.destination_city)=lower(c) AND m.user_id=v AND m.status='accepted' AND m.role IN ('owner','member')
   AND m.permissions->>'access' IS DISTINCT FROM 'retained_record_only') THEN RETURN NULL; END IF;
 SELECT coalesce(array_agg(i ORDER BY ord),'{}'),coalesce(jsonb_object_agg(i,binding),'{}')
 INTO shown,bindings FROM unnest(ids) WITH ORDINALITY e(i,ord)
 JOIN public.event_menu_current_sources(v,ids) current_items ON item=i
 WHERE NOT EXISTS(SELECT FROM public.event_menu_private_hides h WHERE h.viewer=v AND h.event=i);
 BEGIN
   SELECT * INTO STRICT ctx FROM public.event_menu_contexts WHERE viewer=v AND device_session=d AND surface=s
   AND trip IS NOT DISTINCT FROM tr AND lower(city)=lower(c) AND observed_s<=extract(epoch FROM t)
   AND least(ends_s,until_s)>extract(epoch FROM t);
 EXCEPTION WHEN no_data_found THEN NULL;
 WHEN too_many_rows THEN RETURN jsonb_build_object('items',shown,'checked',bindings,'response',NULL); END;
 deadline:=least(t+interval '5 minutes',to_timestamp(least(ctx.ends_s,ctx.until_s)));
 IF cardinality(shown)>0 THEN
   INSERT INTO public.event_menu_legacy_responses VALUES(batch,v,d,coalesce(ctx.session_id,batch),s,tr,c,shown,t,deadline,
     EXISTS(SELECT FROM public.event_menu_evidence_actors a WHERE a.viewer=v AND a.qualified),bindings);
 ELSE batch:=NULL; END IF;
 RETURN jsonb_build_object('items',shown,'checked',bindings,'response',batch);
END; $$;

CREATE OR REPLACE FUNCTION public.event_menu_legacy_action(v uuid,d uuid,b uuid,i uuid,k text,target_trip uuid,plan_item uuid,action_at timestamptz) RETURNS text
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE r public.event_menu_legacy_responses; t timestamptz:=clock_timestamp(); prior public.event_menu_legacy_actions;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(b::text,4086));
 -- Owner commands have already inserted a bookmark or plan row. A revoked
 -- binding after their write wait must abort that transaction, even when
 -- the viewer is unqualified or attribution has expired.
 IF k IN ('save','trip_add') AND action_at IS NOT NULL THEN
   PERFORM public.check_event_menu_binding(v,d,b,i,target_trip);
 END IF;
 t:=coalesce(action_at,clock_timestamp());
 SELECT * INTO r FROM public.event_menu_legacy_responses WHERE id=b AND viewer=v AND device=d;
 IF NOT FOUND OR NOT (i=ANY(r.items)) OR NOT EXISTS(SELECT FROM public.profiles WHERE id=v AND account_status='active')
   OR k NOT IN ('visible_impression','save','trip_add','hide') THEN RETURN 'refused'; END IF;
 IF r.trip IS NOT NULL AND NOT EXISTS(SELECT FROM public.trip_members WHERE trip_id=r.trip AND user_id=v AND status='accepted'
   AND role IN ('owner','member') AND permissions->>'access' IS DISTINCT FROM 'retained_record_only') THEN RETURN 'refused'; END IF;
 IF k='trip_add' AND (plan_item IS NULL OR target_trip IS NULL OR (r.trip IS NOT NULL AND target_trip<>r.trip)) THEN RETURN 'refused'; END IF;
 IF NOT EXISTS(SELECT FROM public.event_menu_current_sources(v,ARRAY[i]) source
   WHERE source.binding=r.source_bindings->(i::text)) THEN RETURN 'refused'; END IF;
 IF NOT r.qualified_at_issue OR NOT EXISTS(SELECT FROM public.event_menu_evidence_actors WHERE viewer=v AND qualified) THEN
   IF k<>'hide' OR t<r.issued OR t>=r.expires THEN RETURN 'refused'; END IF;
   INSERT INTO public.event_menu_private_hides VALUES(v,i,t) ON CONFLICT DO NOTHING;
   PERFORM public.check_event_menu_binding(v,d,b,i,NULL);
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
 -- An action insert can block on a concurrent write. Re-read after waiting.
 PERFORM public.check_event_menu_binding(v,d,b,i,target_trip);
 RETURN 'accepted';
END; $$;

CREATE OR REPLACE FUNCTION public.check_event_menu_binding(v uuid,d uuid,b uuid,i uuid,destination uuid) RETURNS void
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(b::text,4086));
 IF NOT EXISTS(SELECT FROM public.event_menu_legacy_responses r JOIN public.profiles p ON p.id=r.viewer
   WHERE r.id=b AND r.viewer=v AND r.device=d AND i=ANY(r.items)
   AND EXISTS(SELECT FROM public.event_menu_current_sources(v,ARRAY[i]) source
     WHERE source.binding=r.source_bindings->(i::text))
   AND p.account_status='active'
   AND (r.trip IS NULL OR ((destination IS NULL OR r.trip=destination) AND EXISTS(SELECT FROM public.trip_members m
     WHERE m.trip_id=r.trip AND m.user_id=v AND m.status='accepted' AND m.role IN ('owner','member')
       AND m.permissions->>'access' IS DISTINCT FROM 'retained_record_only')))) THEN
   RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Event list is unavailable';
 END IF;
END; $$;

COMMIT;
