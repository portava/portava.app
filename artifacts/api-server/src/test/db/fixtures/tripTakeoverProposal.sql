-- PROPOSAL for review. Not a migration: it gets its number and its ledger entry when it is accepted.
-- Loaded only into disposable databases by tripTakeover.db.test.ts.
--
-- A trip whose organizer deleted the account stays for the others, and nobody can invite, change or cancel it any more.
-- The handover of 4291 cannot help: only the organizer can offer it. Here an administrator asks one of the people who
-- are on the trip, and that person says yes or no. Nobody becomes the organizer without their own yes.
--
-- Who can be asked is the rule of 4291: an accepted member or co-host with an active account and no restriction on
-- hosting, and here also no block with somebody else on the trip: a block with the organizer closes the trip
-- (domain/trips/policies/tripPolicy.ts), and that person would lose it without having done anything.
-- An administrator cannot ask themselves. The offer lies in the same table, with the administrator in
-- `organizer`. It does not end when somebody else changes the plan, because nobody would notice that. It ends with
-- an answer, when it is withdrawn or replaced, when the person leaves the trip or may not host any more, when the
-- trip ends, and when who asked is no administrator any more.
--
-- The events have names of their own. trip.organizer_offer says that its actor organized the trip
-- (domain/trips/policies/inviteLinkAuthority.ts, lib/mediaPathOwnership.ts), and an administrator never did.
--
-- Until it is installed the server answers that this is not available and writes nothing.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
BEGIN
  IF to_regclass('public.trip_organizer_offers') IS NULL THEN RAISE EXCEPTION 'Install 4291 first'; END IF;
  IF to_regprocedure('public.trip_takeover_offer(uuid,uuid)') IS NOT NULL THEN RAISE EXCEPTION 'The takeover of a trip is already installed'; END IF;
END
$guard$;

CREATE FUNCTION public.trip_lacks_organizer(p_trip uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 SELECT EXISTS(SELECT FROM public.trips t WHERE t.id=p_trip AND t.owner_id IS NULL AND t.status::text NOT IN ('completed','archived','cancelled')
  AND NOT EXISTS(SELECT FROM public.trip_members m WHERE m.trip_id=t.id AND m.role='owner'))
$$;
CREATE FUNCTION public.trip_takeover_candidate(p_trip uuid,p_person uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 SELECT EXISTS(SELECT FROM public.trip_members m JOIN public.profiles p ON p.id=m.user_id AND p.account_status='active'
   WHERE m.trip_id=p_trip AND m.user_id=p_person AND m.role IN ('co_host','member') AND m.status='accepted'
   AND m.permissions->>'access' IS DISTINCT FROM 'retained_record_only')
 AND NOT EXISTS(SELECT FROM public.trust_restrictions r WHERE r.user_id=p_person AND r.restriction_type='hosting'
   AND r.lifted_at IS NULL AND (r.expires_at IS NULL OR r.expires_at>statement_timestamp()))
 AND NOT EXISTS(SELECT FROM public.user_account_states s WHERE s.user_id=p_person AND s.state IN ('banned','suspended')
   AND (s.expires_at IS NULL OR s.expires_at>statement_timestamp()))
 AND NOT EXISTS(SELECT FROM public.blocks b JOIN public.trip_members m ON m.trip_id=p_trip AND m.status IN ('accepted','invited')
   AND m.user_id=CASE b.blocker_id WHEN p_person THEN b.blocked_id ELSE b.blocker_id END WHERE b.blocker_id=p_person OR b.blocked_id=p_person)
$$;
-- The offer that stands for this person. The place on the trip has to be the one they had when they were asked.
CREATE FUNCTION public.trip_takeover_offer(p_trip uuid,p_person uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 SELECT o.offer FROM public.trip_organizer_offers o
 JOIN public.trip_members m ON m.trip_id=o.trip AND m.user_id=o.successor AND m.created_at=(o.membership->>'created_at')::timestamptz
 JOIN public.profiles a ON a.id=o.organizer AND a.role='admin'
 WHERE o.trip=p_trip AND o.successor=p_person AND public.trip_lacks_organizer(o.trip) AND public.trip_takeover_candidate(o.trip,o.successor)
$$;
-- For the administrators: fifty at a time, and one more that says there are others. `deserted` counts the trips
-- that nobody on them can take over. They are not listed, because nothing can be done about them here.
CREATE FUNCTION public.trips_without_organizer(p_after uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 WITH open AS (SELECT t.id,t.title,t.destination_city,t.start_date,t.end_date,
   (SELECT jsonb_agg(jsonb_build_object('id',m.user_id,'name',coalesce(p.display_name,p.name),'handle',p.handle,'role',m.role) ORDER BY m.role='co_host' DESC,m.created_at,m.user_id)
     FROM public.trip_members m JOIN public.profiles p ON p.id=m.user_id WHERE m.trip_id=t.id AND public.trip_takeover_candidate(t.id,m.user_id)) AS people
   FROM public.trips t WHERE t.owner_id IS NULL AND public.trip_lacks_organizer(t.id))
 SELECT jsonb_build_object('deserted',(SELECT count(*) FROM open WHERE people IS NULL),'trips',coalesce((SELECT jsonb_agg(to_jsonb(page) ORDER BY page.id) FROM (
   SELECT o.*,(SELECT jsonb_build_object('offer',f.offer,'successor',f.successor) FROM public.trip_organizer_offers f
     WHERE f.trip=o.id AND public.trip_takeover_offer(f.trip,f.successor)=f.offer) AS asked
   FROM open o WHERE o.people IS NOT NULL AND (p_after IS NULL OR o.id>p_after) ORDER BY o.id LIMIT 51) page),'[]'::jsonb))
$$;
REVOKE ALL ON FUNCTION public.trip_lacks_organizer(uuid),public.trip_takeover_candidate(uuid,uuid),public.trip_takeover_offer(uuid,uuid),
  public.trips_without_organizer(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.trip_lacks_organizer(uuid),public.trip_takeover_candidate(uuid,uuid),public.trip_takeover_offer(uuid,uuid),
  public.trips_without_organizer(uuid) TO service_role;

DO $patch$
DECLARE body text:=pg_get_functiondef('public.trip_kernel_execute(jsonb)'::regprocedure); part record;
  arm constant text:=$f$WHEN t IN ('trip.participant_removed','trip.participant_declined') THEN$f$;
BEGIN
  IF position('TAKE_OVER_TRIP' IN body)>0 THEN RAISE EXCEPTION 'The Trips kernel already knows TAKE_OVER_TRIP'; END IF;
  FOR part IN SELECT * FROM (VALUES
    ($old$WHEN 'ORGANIZER_HANDOVER' THEN 'crew'$old$,
     $new$WHEN 'ADMIN_OFFER_ORGANIZER' THEN 'admin' WHEN 'TAKE_OVER_TRIP' THEN 'crew' WHEN 'ORGANIZER_HANDOVER' THEN 'crew'$new$),
    ($old$ WHEN 'ORGANIZER_HANDOVER' THEN
   v_subject:=$old$,
     $new$ WHEN 'ADMIN_OFFER_ORGANIZER' THEN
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
 WHEN 'ORGANIZER_HANDOVER' THEN
   v_subject:=$new$)
  ) edits(needle,replacement) LOOP
    IF length(body)-length(replace(body,part.needle,''))<>length(part.needle) THEN
      RAISE EXCEPTION 'Unexpected Trips kernel near %',left(part.needle,80); END IF;
    body:=replace(body,part.needle,part.replacement);
  END LOOP;
  EXECUTE body;

  -- The snapshot fold learns the four events. Without this a snapshot would go on naming the new organizer as a member.
  -- The rollback keeps it, because the events stay in the ledger.
  body:=pg_get_functiondef('public.trip_snapshot_fold(jsonb,jsonb)'::regprocedure);
  IF position('''trip.taken_over''' IN body)=0 THEN
    IF length(body)-length(replace(body,arm,''))<>length(arm) THEN RAISE EXCEPTION 'Unexpected trip_snapshot_fold'; END IF;
    EXECUTE replace(body,arm,
      $f$WHEN t = 'trip.taken_over' THEN
      k := res->>'user_id';
      s := jsonb_set(s, ARRAY['crew_summary', k], coalesce(s->'crew_summary'->k, '{}'::jsonb) || '{"role":"owner","status":"accepted"}'::jsonb);
    WHEN t IN ('trip.takeover_offered','trip.takeover_withdrawn','trip.takeover_declined') THEN
      NULL;  -- a question changes nothing on the trip
    $f$||arm);
  END IF;
END
$patch$;

DO $post$
DECLARE f regprocedure;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.trip_lacks_organizer(uuid)','public.trip_takeover_candidate(uuid,uuid)','public.trip_takeover_offer(uuid,uuid)',
      'public.trips_without_organizer(uuid)']::regprocedure[] LOOP
    IF has_function_privilege('anon',f,'EXECUTE') OR has_function_privilege('authenticated',f,'EXECUTE') OR NOT has_function_privilege('service_role',f,'EXECUTE') THEN
      RAISE EXCEPTION '% must be for the server alone',f; END IF;
  END LOOP;
END
$post$;
COMMIT;
