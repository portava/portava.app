BEGIN;
ALTER FUNCTION public.trip_reusable_items(uuid,uuid,uuid[],uuid) RENAME TO trip_reusable_places_and_events;
CREATE FUNCTION public.trip_reusable_activity(actor uuid,plan_item public.trip_plan_items)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE src uuid; data jsonb;
BEGIN
 IF plan_item.source_type NOT IN ('trail','roam') OR plan_item.source_id !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
 OR plan_item.removed_at IS NOT NULL OR plan_item.location_is_private IS DISTINCT FROM false
 OR coalesce(plan_item.visibility,'') NOT IN ('members','public') OR plan_item.plan_scope IS DISTINCT FROM 'all_crew'
 OR coalesce(plan_item.privacy_scope,'') NOT IN ('crew','trip','public') OR coalesce(plan_item.status,'') IN ('cancelled','canceled')
 OR NOT EXISTS(SELECT FROM public.trip_members m WHERE m.trip_id=plan_item.trip_id AND m.user_id=actor AND m.status='accepted'
 AND m.permissions->>'access' IS DISTINCT FROM 'retained_record_only') THEN RETURN NULL; END IF;
 src:=plan_item.source_id::uuid;
 IF plan_item.source_type='trail' THEN
   SELECT jsonb_build_object('name',t.title,'city',pl.city,'place',pl.id,'source_updated',t.updated_at) INTO data
   FROM public.trails t JOIN public.places pl ON pl.id=t.place_scope JOIN public.profiles u ON u.id=t.created_by AND u.account_status='active'
   WHERE t.id=src AND t.review_state='approved' AND t.lifecycle_status='active' AND t.merged_into_trail_id IS NULL
   AND (plan_item.place_id IS NULL OR plan_item.place_id=pl.id) AND public.trip_calendar_public_place(pl.id)
   AND NOT EXISTS(SELECT FROM public.blocks b WHERE (b.blocker_id,b.blocked_id) IN ((actor,t.created_by),(t.created_by,actor)))
   AND NOT EXISTS(SELECT FROM public.user_account_states st WHERE st.user_id=t.created_by AND st.state IN ('suspended','banned')
     AND (st.expires_at IS NULL OR st.expires_at>statement_timestamp()));
 ELSE
   SELECT jsonb_build_object('name','Outing at '||pl.name,'city',pl.city,'place',pl.id,'source_updated',r.version) INTO data
   FROM public.discovery_roam_visit(src,actor,floor(extract(epoch FROM statement_timestamp()))::bigint) r
   JOIN public.places pl ON pl.id=r.place_id WHERE public.trip_calendar_public_place(pl.id)
   AND (plan_item.place_id IS NULL OR plan_item.place_id=pl.id);
 END IF;
 RETURN data||jsonb_build_object('source_type',plan_item.source_type,'source_id',src,'item',plan_item.id);
END; $$;
-- Only the bounded, membership-checked reader may call the composite-row helper.
REVOKE ALL ON FUNCTION public.trip_reusable_activity(uuid,public.trip_plan_items) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.trip_reusable_items(actor uuid,target uuid,selected uuid[],after_id uuid DEFAULT NULL)
RETURNS TABLE(item uuid,facts jsonb) LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT r.item,r.facts FROM public.trip_reusable_places_and_events(actor,target,selected,after_id) r
 UNION ALL
 SELECT i.id,a.facts FROM public.trip_plan_items i
 CROSS JOIN LATERAL (SELECT public.trip_reusable_activity(actor,i) facts OFFSET 0) a
 WHERE i.trip_id=target AND i.source_type IN ('trail','roam') AND i.removed_at IS NULL AND a.facts IS NOT NULL
 AND (selected IS NULL OR i.id=ANY(selected)) AND (after_id IS NULL OR i.id>after_id)
 ORDER BY 1 LIMIT 101;
$$;
REVOKE ALL ON FUNCTION public.trip_reusable_items(uuid,uuid,uuid[],uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.trip_reusable_items(uuid,uuid,uuid[],uuid) TO service_role;
COMMIT;
