BEGIN;
-- Only the canonical public place can travel into a new itinerary. Never read
-- notes, coordinates, reservations, payment IDs, attendance or calendar data.
CREATE FUNCTION public.trip_reusable_places(actor uuid,target uuid,selected uuid[],after_id uuid DEFAULT NULL)
RETURNS TABLE(item uuid,place uuid,name text,city text,source_updated timestamptz)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 SELECT i.id,p.id,p.name,p.city,p.updated_at FROM public.trip_plan_items i
 JOIN public.places p ON i.source_type='place' AND i.source_id=p.id::text AND (i.place_id IS NULL OR i.place_id=p.id)
 WHERE i.trip_id=target AND i.removed_at IS NULL AND i.location_is_private IS FALSE
 AND i.visibility IN ('members','public') AND i.plan_scope='all_crew' AND i.privacy_scope IN ('crew','trip','public') AND coalesce(i.status,'') NOT IN ('cancelled','canceled')
 AND p.status='active' AND p.merged_into_place_id IS NULL AND public.canonical_place_is_visible(p.id)
 AND NOT EXISTS(SELECT FROM public.hidden_gems g WHERE public.roam_gem_place_key(g)=p.id AND g.sensitivity_level IS DISTINCT FROM 'public')
 AND EXISTS(SELECT FROM public.trip_members m WHERE m.trip_id=target AND m.user_id=actor AND m.status='accepted'
   AND m.permissions->>'access' IS DISTINCT FROM 'retained_record_only')
 AND (after_id IS NULL OR i.id>after_id) AND (selected IS NULL OR i.id=ANY(selected))
 ORDER BY i.id LIMIT 101;
$$;

CREATE TABLE public.trip_place_copy_receipts(
 actor uuid NOT NULL, command uuid NOT NULL, source uuid NOT NULL, source_version bigint NOT NULL,
 selection jsonb NOT NULL, destination uuid NOT NULL REFERENCES public.trips ON DELETE CASCADE,
 PRIMARY KEY(actor,command)
);
ALTER TABLE public.trip_place_copy_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.trip_place_copy_receipts FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.trip_place_snapshot(actor uuid,target uuid,expected bigint,selected uuid[],command uuid DEFAULT NULL)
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
 SELECT jsonb_agg(to_jsonb(r) ORDER BY array_position(selected,r.item)) INTO rows
 FROM public.trip_reusable_places(actor,target,selected) r;
 IF rows IS NULL OR jsonb_array_length(rows)<>cardinality(selected) THEN RETURN '{"error":"conflict"}'; END IF;
 IF command IS NULL THEN
  RETURN jsonb_build_object('created_at',statement_timestamp(),'timezone',coalesce(nullif(tr.timezone,''),'UTC'),
   'trip_version',tr.version,'scope','selected_public_places','source_state','visible_at_export','places',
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
   jsonb_build_object('title',entry->'name','source_type','place','source_id',entry->'place','place_id',entry->'place','category','activity','status','tentative',
    'city',entry->'city','sort_order',v,'location_is_private',false)));
  IF result->>'ok' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION '%',result->>'reason' USING ERRCODE='P4115'; END IF;
  v:=(result->>'version')::bigint;
 END LOOP;
 INSERT INTO public.trip_place_copy_receipts VALUES(actor,command,target,expected,to_jsonb(selected),dest);
 RETURN jsonb_build_object('trip',dest,'replayed',false);
EXCEPTION WHEN SQLSTATE 'P4115' THEN RETURN jsonb_build_object('error','conflict','reason',SQLERRM);
END; $$;
REVOKE ALL ON FUNCTION public.trip_reusable_places(uuid,uuid,uuid[],uuid),public.trip_place_snapshot(uuid,uuid,bigint,uuid[],uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.trip_reusable_places(uuid,uuid,uuid[],uuid),public.trip_place_snapshot(uuid,uuid,bigint,uuid[],uuid) TO service_role;
CREATE FUNCTION public.trip_continuity_view(actor uuid,target uuid,after_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 SELECT jsonb_build_object('version',tr.version,'organizer',tr.owner_id,'status',tr.status,'places',coalesce(
 (SELECT jsonb_agg(to_jsonb(r) ORDER BY r.item) FROM public.trip_reusable_places(actor,target,NULL,after_id) r),'[]'),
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
REVOKE ALL ON FUNCTION public.trip_continuity_view(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.trip_continuity_view(uuid,uuid,uuid) TO service_role;
COMMIT;
