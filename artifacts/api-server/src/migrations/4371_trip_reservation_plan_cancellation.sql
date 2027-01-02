BEGIN;
-- Existing imports can also be shared plan items. Lock in the same order as
-- trip_confirm_reviewed_reservation and keep both histories in one transaction.
CREATE FUNCTION public.trip_cancel_reviewed_reservation(
 actor uuid,target uuid,item uuid,expected_version bigint,plan_id uuid,expected_plan_version bigint
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE
 t public.trips; r public.trip_reservations; i public.trip_plan_items;
 result jsonb; use_kernel boolean; prior_actor text:=current_setting('portava.actor',true);
BEGIN
 SELECT * INTO t FROM public.trips WHERE id=target FOR UPDATE;
 IF NOT FOUND OR actor IS NULL OR NOT EXISTS (
   SELECT FROM public.feature_flags WHERE flag='reservation_import_enabled' AND enabled
 ) THEN RETURN '{"error":"forbidden"}'; END IF;
 PERFORM 1 FROM public.trip_members m WHERE m.trip_id=target AND m.user_id=actor FOR SHARE;
 SELECT * INTO r FROM public.trip_reservations WHERE trip_id=target AND id=item FOR UPDATE;
 IF NOT FOUND OR NOT public.trip_reservation_participant(actor,target)
    OR (actor IS DISTINCT FROM r.user_id AND actor IS DISTINCT FROM t.owner_id)
 THEN RETURN '{"error":"forbidden"}'; END IF;
 SELECT * INTO i FROM public.trip_plan_items WHERE trip_id=target AND id=plan_id AND removed_at IS NULL
   AND source_type='manual' AND source_id=item::text FOR UPDATE;
 IF NOT FOUND THEN RETURN '{"error":"conflict"}'; END IF;
 IF r.status='cancelled' AND i.status='cancelled' THEN
   RETURN jsonb_build_object('reservation',to_jsonb(r),'tripVersion',t.version,'idempotent',true);
 END IF;
 IF r.version IS DISTINCT FROM expected_version OR i.version IS DISTINCT FROM expected_plan_version
    OR i.status IN ('done','skipped') THEN RETURN '{"error":"conflict"}'; END IF;
 IF i.status IS DISTINCT FROM 'cancelled' THEN
   SELECT enabled INTO use_kernel FROM public.feature_flags WHERE flag='trip_kernel_enabled' FOR SHARE;
   IF use_kernel IS NULL THEN RETURN '{"error":"unavailable"}'; END IF;
   IF use_kernel THEN
     result:=public.trip_kernel_execute(jsonb_build_object('command_id',gen_random_uuid(),'actor_user_id',actor,
       'trip_id',target,'expected_trip_version',t.version,'type','CANCEL_PLAN',
       'idempotency_key','reservation-cancel:'||item||':'||r.version||':'||i.id||':'||i.version,
       'payload',jsonb_build_object('item_id',i.id,'expected_plan_version',i.version,
         'patch',jsonb_build_object('status','cancelled'))));
     IF result->>'ok' IS DISTINCT FROM 'true' OR NOT EXISTS(
       SELECT FROM public.trip_plan_items WHERE id=i.id AND status='cancelled'
     ) THEN RAISE EXCEPTION 'plan cancellation refused' USING ERRCODE='P4371'; END IF;
     t.version:=(result->>'version')::bigint;
   ELSE
     -- Match the pre-kernel plan writer only on an explicitly disabled flag.
     UPDATE public.trip_plan_items SET status='cancelled',version=version+1,updated_at=statement_timestamp() WHERE id=i.id;
   END IF;
 END IF;
 IF r.status IS DISTINCT FROM 'cancelled' THEN
   PERFORM set_config('portava.actor',actor::text,true);
   UPDATE public.trip_reservations SET status='cancelled',cancelled_at=statement_timestamp(),updated_at=statement_timestamp()
     WHERE id=item RETURNING * INTO STRICT r;
   PERFORM set_config('portava.actor',coalesce(prior_actor,''),true);
 END IF;
 RETURN jsonb_build_object('reservation',to_jsonb(r),'tripVersion',t.version);
EXCEPTION WHEN SQLSTATE 'P4371' THEN RETURN '{"error":"conflict"}';
END $$;
REVOKE ALL ON FUNCTION public.trip_cancel_reviewed_reservation(uuid,uuid,uuid,bigint,uuid,bigint)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.trip_cancel_reviewed_reservation(uuid,uuid,uuid,bigint,uuid,bigint) TO service_role;

-- A pre-upgrade cancellation may have left a live source plan. Exclude it
-- before calculating completeness or occupied time, without rewriting history.
DO $calendar$
DECLARE
 definition text:=pg_get_functiondef('public.trip_group_plan_calendar_entries(uuid,uuid,bigint,bigint,uuid[])'::regprocedure);
 original text:=$old$WHERE i.trip_id=target AND NOT (i.id=ANY(excluded)) AND i.removed_at IS NULL$old$;
 replacement text:=$new$WHERE i.trip_id=target AND NOT (i.id=ANY(excluded)) AND i.removed_at IS NULL
 AND NOT (i.source_type IS NOT DISTINCT FROM 'manual' AND EXISTS (
   SELECT FROM public.trip_reservations cancelled WHERE cancelled.trip_id=target
   AND cancelled.id::text=i.source_id AND cancelled.status='cancelled'))$new$;
BEGIN
 IF (length(definition)-length(replace(definition,original,'')))<>length(original) OR strpos(definition,replacement)>0 THEN
   RAISE EXCEPTION '4371 unexpected Trips calendar definition';
 END IF;
 EXECUTE replace(definition,original,replacement);
END $calendar$;
COMMIT;
