BEGIN;
CREATE FUNCTION public.trip_confirm_reviewed_reservation(actor uuid,target uuid,item uuid,p jsonb,expected_trip bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE r public.trip_reservations; i public.trip_plan_items; result jsonb; payload jsonb; kind text; v bigint;
BEGIN
 SELECT version INTO v FROM public.trips WHERE id=target FOR UPDATE;
 SELECT * INTO r FROM public.trip_reservations WHERE id=item AND trip_id=target FOR UPDATE;
 IF NOT FOUND OR NOT EXISTS(SELECT FROM public.trip_members m WHERE m.trip_id=target AND m.user_id=actor AND m.status='accepted'
   AND m.permissions->>'access' IS DISTINCT FROM 'retained_record_only' AND (actor=r.user_id OR m.role IN ('owner','co_host')))
 THEN RETURN '{"error":"forbidden"}'; END IF;
 IF r.status='cancelled' OR r.version IS DISTINCT FROM (p->>'version')::bigint OR (expected_trip IS NOT NULL AND expected_trip<>v)
 OR NOT EXISTS(SELECT FROM public.feature_flags WHERE flag='trip_kernel_enabled' AND enabled) THEN RETURN '{"error":"conflict"}'; END IF;
 BEGIN
   SELECT * INTO STRICT i FROM public.trip_plan_items WHERE trip_id=target AND source_type='manual' AND source_id=item::text AND removed_at IS NULL FOR UPDATE;
 EXCEPTION WHEN no_data_found THEN NULL; WHEN too_many_rows THEN RETURN '{"error":"conflict"}'; END;
 UPDATE public.trip_reservations SET status='confirmed',title=p->>'title',type=p->>'type',starts_at=(p->>'startsAt')::timestamptz,
 ends_at=(p->>'endsAt')::timestamptz,updated_at=statement_timestamp() WHERE id=item RETURNING * INTO r;
 IF i.id IS NULL THEN
   kind:='ADD_PLAN';payload:=jsonb_build_object('title',r.title,'status','confirmed','source_type','manual','source_id',item,
    'category',CASE r.type WHEN 'stay' THEN 'accommodation' WHEN 'flight' THEN 'transport' WHEN 'transport' THEN 'transport' WHEN 'activity' THEN 'activity' ELSE 'other' END,
    'starts_at',r.starts_at,'ends_at',r.ends_at,'day_date',(r.starts_at AT TIME ZONE 'UTC')::date,'location_name',r.location_name,
    'location_is_private',false,'sort_order',0,'lock_type',CASE WHEN r.starts_at IS NULL THEN 'flexible' ELSE 'fixed' END,'visibility','members');
 ELSIF (i.starts_at,i.ends_at) IS DISTINCT FROM (r.starts_at,r.ends_at) THEN
   kind:='MOVE_PLAN';payload:=jsonb_build_object('item_id',i.id,'expected_plan_version',i.version,'patch',jsonb_build_object(
    'starts_at',r.starts_at,'ends_at',r.ends_at,'day_date',(r.starts_at AT TIME ZONE 'UTC')::date));
 END IF;
 IF kind IS NOT NULL THEN
  result:=public.trip_kernel_execute(jsonb_build_object('command_id',gen_random_uuid(),'actor_user_id',actor,'trip_id',target,
   'expected_trip_version',v,'type',kind,'idempotency_key','reservation-sync:'||item||':'||r.version,'payload',payload));
  IF result->>'ok' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'plan synchronization refused' USING ERRCODE='P4122';END IF;
  v:=(result->>'version')::bigint;
  SELECT * INTO STRICT i FROM public.trip_plan_items WHERE trip_id=target AND source_type='manual' AND source_id=item::text AND removed_at IS NULL;
 END IF;
 RETURN jsonb_build_object('reservation',to_jsonb(r),'planItem',to_jsonb(i),'tripVersion',v);
EXCEPTION WHEN SQLSTATE 'P4122' THEN RETURN '{"error":"conflict"}';
END; $$;
REVOKE ALL ON FUNCTION public.trip_confirm_reviewed_reservation(uuid,uuid,uuid,jsonb,bigint) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.trip_confirm_reviewed_reservation(uuid,uuid,uuid,jsonb,bigint) TO service_role;
COMMIT;
