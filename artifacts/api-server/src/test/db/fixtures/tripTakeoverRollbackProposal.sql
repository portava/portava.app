-- PROPOSAL for review: undo of tripTakeoverProposal.sql. Loaded only into disposable databases.
-- Who took a trip over stays its organizer. Events and receipts stay. An offer that nobody has answered stays in its
-- table and cannot be answered any more: the server says that this is not available. Asking again after a new
-- installation replaces it. The snapshot fold keeps the names of the four events, so replays stay exact.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $undo$
DECLARE body text:=pg_get_functiondef('public.trip_kernel_execute(jsonb)'::regprocedure); part record;
BEGIN
  IF to_regprocedure('public.trip_takeover_offer(uuid,uuid)') IS NULL THEN RAISE EXCEPTION 'The takeover of a trip is not installed'; END IF;
  FOR part IN SELECT * FROM (VALUES
    ($new$WHEN 'ADMIN_OFFER_ORGANIZER' THEN 'admin' WHEN 'TAKE_OVER_TRIP' THEN 'crew' WHEN 'ORGANIZER_HANDOVER' THEN 'crew'$new$,
     $old$WHEN 'ORGANIZER_HANDOVER' THEN 'crew'$old$),
    ($new$ WHEN 'ADMIN_OFFER_ORGANIZER' THEN
   -- Somebody who is on the trip is asked, or asked no longer. The reason is the administrator's and stays out of
   -- the event, which the crew can read: it is in admin_access_log.
   v_subject:=(v_payload->>'successor')::uuid;
   IF v_subject IS NULL OR v_payload->>'action' IS NULL OR v_payload->>'action' NOT IN ('offer','withdraw')
      OR jsonb_typeof(v_payload->'offer') IS DISTINCT FROM 'string'
      OR (v_payload-ARRAY['offer','successor','action'])<>'{}'::jsonb THEN
     RETURN jsonb_build_object('ok',false,'reason','TRIP_COMMAND_MALFORMED','contract_version',2);
   END IF;
   IF NOT public.trip_lacks_organizer(v_trip_id) THEN
     RETURN jsonb_build_object('ok',false,'reason','TRIP_HAS_ORGANIZER','contract_version',2); END IF;
   IF v_payload->>'action'='offer' THEN
     IF v_subject=v_actor THEN RETURN jsonb_build_object('ok',false,'reason','TRIP_TAKEOVER_OWN_CASE','contract_version',2); END IF;
     SELECT * INTO v_member FROM public.trip_members WHERE trip_id=v_trip_id AND user_id=v_subject FOR UPDATE;
     IF NOT public.trip_takeover_candidate(v_trip_id,v_subject) THEN
       RETURN jsonb_build_object('ok',false,'reason','TRIP_TAKEOVER_NOT_ELIGIBLE','contract_version',2); END IF;
     INSERT INTO public.trip_organizer_offers VALUES(v_trip_id,(v_payload->>'offer')::uuid,v_actor,v_subject,v_current+1,to_jsonb(v_member))
     ON CONFLICT(trip) DO UPDATE SET offer=excluded.offer,organizer=excluded.organizer,successor=excluded.successor,
       version=excluded.version,membership=excluded.membership;
     v_event_type:='trip.takeover_offered';
   ELSE
     DELETE FROM public.trip_organizer_offers WHERE trip=v_trip_id AND offer=(v_payload->>'offer')::uuid AND successor=v_subject;
     IF NOT FOUND THEN RETURN jsonb_build_object('ok',false,'reason','TRIP_TAKEOVER_OFFER_GONE','contract_version',2); END IF;
     v_event_type:='trip.takeover_withdrawn';
   END IF;
   v_family:='admin';
   v_result:=jsonb_build_object('trip_id',v_trip_id,'offer',v_payload->'offer','successor',v_subject);
 WHEN 'TAKE_OVER_TRIP' THEN
   -- Only the person who was asked can answer, and only for themselves.
   IF v_payload->>'action' IS NULL OR v_payload->>'action' NOT IN ('accept','decline')
      OR jsonb_typeof(v_payload->'offer') IS DISTINCT FROM 'string' OR (v_payload-ARRAY['offer','action'])<>'{}'::jsonb THEN
     RETURN jsonb_build_object('ok',false,'reason','TRIP_COMMAND_MALFORMED','contract_version',2);
   END IF;
   IF NOT public.trip_lacks_organizer(v_trip_id) THEN
     RETURN jsonb_build_object('ok',false,'reason','TRIP_HAS_ORGANIZER','contract_version',2); END IF;
   PERFORM FROM public.trip_members WHERE trip_id=v_trip_id AND user_id=v_actor FOR UPDATE;
   IF public.trip_takeover_offer(v_trip_id,v_actor) IS DISTINCT FROM (v_payload->>'offer')::uuid THEN
     RETURN jsonb_build_object('ok',false,'reason','TRIP_TAKEOVER_OFFER_GONE','contract_version',2); END IF;
   DELETE FROM public.trip_organizer_offers WHERE trip=v_trip_id;
   IF v_payload->>'action'='accept' THEN
     UPDATE public.trip_members SET role='owner',permissions_version=coalesce(permissions_version,0)+1,updated_at=statement_timestamp()
      WHERE trip_id=v_trip_id AND user_id=v_actor;
     UPDATE public.trips SET owner_id=v_actor WHERE id=v_trip_id;
     v_event_type:='trip.taken_over';
   ELSE v_event_type:='trip.takeover_declined'; END IF;
   v_family:='participant';
   v_result:=jsonb_build_object('trip_id',v_trip_id,'offer',v_payload->'offer','user_id',v_actor);
$new$,$old$$old$)
  ) edits(needle,replacement) LOOP
    IF length(body)-length(replace(body,part.needle,''))<>length(part.needle) THEN
      RAISE EXCEPTION 'Unexpected Trips kernel near %',left(part.needle,80); END IF;
    body:=replace(body,part.needle,part.replacement);
  END LOOP;
  IF position('TAKE_OVER_TRIP' IN body)>0 THEN RAISE EXCEPTION 'The Trips kernel still knows TAKE_OVER_TRIP'; END IF;
  EXECUTE body;
END
$undo$;
DROP FUNCTION public.trips_without_organizer(uuid);
DROP FUNCTION public.trip_takeover_offer(uuid,uuid);
DROP FUNCTION public.trip_takeover_candidate(uuid,uuid);
DROP FUNCTION public.trip_lacks_organizer(uuid);
COMMIT;
