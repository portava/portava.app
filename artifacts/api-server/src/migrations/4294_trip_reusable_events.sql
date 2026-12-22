BEGIN;
-- A portable activity contains only the current public listing and occurrence ID.
-- Its participants, booking, private annotations and coordinates stay with the source.
CREATE FUNCTION public.trip_reusable_items(actor uuid,target uuid,selected uuid[],after_id uuid DEFAULT NULL)
RETURNS TABLE(item uuid, facts jsonb)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 SELECT r.item,to_jsonb(r) FROM public.trip_reusable_places(actor,target,selected,after_id) r
 UNION ALL
 SELECT i.id,jsonb_build_object('item',i.id,'source_type','event','source_id',e.id,
  'name',e.title,'city',e.city,'source_updated',e.updated_at)
 FROM public.trip_plan_items i JOIN public.events e ON i.source_type='event' AND i.source_id=e.id::text
 WHERE i.trip_id=target AND i.removed_at IS NULL AND i.location_is_private IS FALSE
 AND i.visibility IN ('members','public') AND i.plan_scope='all_crew' AND i.privacy_scope IN ('crew','trip','public')
 AND coalesce(i.status,'') NOT IN ('cancelled','canceled') AND e.visibility='public' AND e.state='open'
 AND EXISTS(SELECT FROM public.profiles u WHERE u.id=e.host_id AND u.account_status='active')
 AND NOT EXISTS(SELECT FROM public.user_account_states st WHERE st.user_id=e.host_id AND st.state IN ('banned','suspended')
   AND (st.expires_at IS NULL OR st.expires_at>statement_timestamp()))
 AND e.host_id IS NOT NULL AND e.trip_id IS NULL AND e.circle_id IS NULL AND e.ends_at>statement_timestamp()
 AND e.starts_at<e.ends_at AND NOT e.rsvp_closed AND e.age_min IS NULL AND e.age_max IS NULL
 AND coalesce(e.trust_score_min,0)=0 AND NOT e.verified_only
 AND NOT EXISTS(SELECT FROM public.blocks b WHERE (b.blocker_id,b.blocked_id) IN ((actor,e.host_id),(e.host_id,actor)))
 AND NOT EXISTS(SELECT FROM public.event_roles b WHERE b.event_id=e.id AND b.user_id=actor AND b.role='banned')
 AND EXISTS(SELECT FROM public.trip_members m WHERE m.trip_id=target AND m.user_id=actor AND m.status='accepted'
   AND m.permissions->>'access' IS DISTINCT FROM 'retained_record_only')
 AND (after_id IS NULL OR i.id>after_id) AND (selected IS NULL OR i.id=ANY(selected))
 ORDER BY 1 LIMIT 101;
$$;
REVOKE ALL ON FUNCTION public.trip_reusable_items(uuid,uuid,uuid[],uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.trip_reusable_items(uuid,uuid,uuid[],uuid) TO service_role;
CREATE OR REPLACE FUNCTION public.trip_place_snapshot(actor uuid,target uuid,expected bigint,selected uuid[],command uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE tr public.trips; previous public.trip_place_copy_receipts; rows jsonb; dest uuid; result jsonb; entry jsonb; v bigint;
BEGIN
 SELECT * INTO tr FROM public.trips WHERE id=target FOR SHARE;
 IF NOT FOUND OR NOT EXISTS(SELECT FROM public.trip_members m WHERE m.trip_id=target AND m.user_id=actor AND m.status='accepted'
  AND m.permissions->>'access' IS DISTINCT FROM 'retained_record_only') THEN RETURN '{"error":"forbidden"}'; END IF;
 IF selected IS NULL OR cardinality(selected) NOT BETWEEN 1 AND 100 OR cardinality(selected)<>(SELECT count(DISTINCT x) FROM unnest(selected)x)
 THEN RETURN '{"error":"invalid"}'; END IF;
 IF command IS NOT NULL THEN
  IF NOT EXISTS(SELECT FROM public.feature_flags WHERE flag='trip_kernel_enabled' AND enabled) THEN RETURN '{"error":"unavailable"}'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(actor::text||command::text,4115));
  SELECT * INTO previous FROM public.trip_place_copy_receipts r WHERE r.actor=$1 AND r.command=$5;
  IF FOUND THEN
    IF previous.source<>target OR previous.source_version<>expected OR previous.selection<>to_jsonb(selected) THEN RETURN '{"error":"conflict"}'; END IF;
    RETURN jsonb_build_object('trip',previous.destination,'replayed',true);
  END IF;
 END IF;
 IF tr.version IS DISTINCT FROM expected THEN RETURN '{"error":"conflict"}'; END IF;
 SELECT jsonb_agg(r.facts ORDER BY array_position(selected,r.item)) INTO rows
 FROM public.trip_reusable_items(actor,target,selected) r;
 IF rows IS NULL OR jsonb_array_length(rows)<>cardinality(selected) THEN RETURN '{"error":"conflict"}'; END IF;
 IF command IS NULL THEN
  RETURN jsonb_build_object('created_at',statement_timestamp(),'timezone',coalesce(nullif(tr.timezone,''),'UTC'),
   'trip_version',tr.version,'scope',CASE WHEN EXISTS(SELECT FROM jsonb_array_elements(rows) a WHERE a?'source_type') THEN 'selected_public_activities' ELSE 'selected_public_places' END,'source_state','visible_at_export','places',
    (SELECT jsonb_agg(value-'item' ORDER BY ord) FROM jsonb_array_elements(rows) WITH ORDINALITY a(value,ord)));
 END IF;
 dest:=gen_random_uuid();
 result:=public.trip_kernel_execute(jsonb_build_object('command_id',gen_random_uuid(),'trip_id',dest,'actor_user_id',actor,'type','CREATE_TRIP',
  'idempotency_key',command::text,'payload',jsonb_build_object('title','Copied itinerary','destination_city',coalesce(rows->0->>'city',tr.destination_city),'visibility','private','status','draft')));
 IF result->>'ok' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION '%',result->>'reason' USING ERRCODE='P4115'; END IF;
 v:=(result->>'version')::bigint;
 FOR entry IN SELECT value FROM jsonb_array_elements(rows) LOOP
  result:=public.trip_kernel_execute(jsonb_build_object('command_id',gen_random_uuid(),'trip_id',dest,'actor_user_id',actor,'type','ADD_PLAN',
   'expected_trip_version',v,'idempotency_key',command::text||':'||(entry->>'item'),'payload',
   jsonb_build_object('title',entry->'name','source_type',coalesce(entry->>'source_type','place'),'source_id',coalesce(entry->'source_id',entry->'place'),'place_id',entry->'place','category','activity','status','tentative',
    'city',entry->'city','sort_order',v,'location_is_private',false)));
  IF result->>'ok' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION '%',result->>'reason' USING ERRCODE='P4115'; END IF;
  v:=(result->>'version')::bigint;
 END LOOP;
 INSERT INTO public.trip_place_copy_receipts VALUES(actor,command,target,expected,to_jsonb(selected),dest);
 RETURN jsonb_build_object('trip',dest,'replayed',false);
EXCEPTION WHEN SQLSTATE 'P4115' THEN RETURN jsonb_build_object('error','conflict','reason',SQLERRM);
END; $$;
CREATE OR REPLACE FUNCTION public.trip_continuity_view(actor uuid,target uuid,after_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 SELECT jsonb_build_object('version',tr.version,'organizer',tr.owner_id,'status',tr.status,'places',coalesce(
 (SELECT jsonb_agg(r.facts ORDER BY r.item) FROM public.trip_reusable_items(actor,target,NULL,after_id) r),'[]'),
 'successors',CASE WHEN tr.owner_id=actor THEN coalesce((SELECT jsonb_agg(jsonb_build_object('id',m.user_id,'name',coalesce(p.display_name,p.name)) ORDER BY m.user_id)
 FROM public.trip_members m JOIN public.profiles p ON p.id=m.user_id WHERE m.trip_id=target AND m.user_id<>actor AND m.status='accepted'
 AND m.role IN ('member','co_host') AND m.permissions->>'access' IS DISTINCT FROM 'retained_record_only'
 AND NOT EXISTS(SELECT FROM public.blocks b WHERE (b.blocker_id,b.blocked_id) IN ((actor,m.user_id),(m.user_id,actor)))),'[]') ELSE '[]'::jsonb END,
 'pending',(SELECT jsonb_build_object('offer',o.offer,'successor',o.successor) FROM public.trip_organizer_offers o
 JOIN public.trip_members m ON m.trip_id=o.trip AND m.user_id=o.successor AND to_jsonb(m)=o.membership
 WHERE o.trip=target AND o.organizer=tr.owner_id AND o.version=tr.version AND actor IN (o.organizer,o.successor)))
 FROM public.trips tr WHERE tr.id=target AND EXISTS(SELECT FROM public.trip_members m WHERE m.trip_id=target AND m.user_id=actor
 AND m.status='accepted' AND m.permissions->>'access' IS DISTINCT FROM 'retained_record_only');
$$;
COMMIT;
