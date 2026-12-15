BEGIN;
CREATE TABLE public.trip_organizer_offers(
 trip uuid PRIMARY KEY REFERENCES public.trips(id) ON DELETE CASCADE,
 offer uuid NOT NULL UNIQUE, organizer uuid NOT NULL, successor uuid NOT NULL, version bigint NOT NULL,
 membership jsonb NOT NULL, CHECK(organizer<>successor)
);
ALTER TABLE public.trip_organizer_offers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.trip_organizer_offers FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.trip_organizer_offers TO service_role;

-- Insert one participant command into the installed kernel. The kernel already
-- owns the trip lock, optimistic version, event, outbox and replay receipt.
DO $migration$
DECLARE definition text:=pg_get_functiondef('public.trip_kernel_execute(jsonb)'::regprocedure);
 capability text:='WHEN ''INVITE_PARTICIPANT'' THEN ''owner''';
 branch text:='WHEN ''CANCEL_TRIP'', ''COMPLETE_TRIP'', ''ARCHIVE_TRIP'' THEN';
BEGIN
 IF array_length(string_to_array(definition,capability),1)<>2 OR array_length(string_to_array(definition,branch),1)<>2
 THEN RAISE EXCEPTION 'Unexpected Trips kernel definition'; END IF;
 definition:=replace(definition,capability,'WHEN ''ORGANIZER_HANDOVER'' THEN ''crew'' '||capability);
 EXECUTE replace(definition,branch,$new$
 WHEN 'ORGANIZER_HANDOVER' THEN
   v_subject:=(v_payload->>'successor')::uuid;
   IF v_expected IS NULL OR v_trip.status::text IN ('completed','archived','cancelled')
      OR v_subject IS NULL OR v_subject=v_trip.owner_id OR v_payload->>'action' IS NULL
      OR v_payload->>'action' NOT IN ('offer','accept','decline','withdraw')
      OR jsonb_typeof(v_payload->'offer') IS DISTINCT FROM 'string'
      OR (v_payload-ARRAY['offer','successor','action'])<>'{}'::jsonb THEN
     RETURN jsonb_build_object('ok',false,'reason','TRIP_COMMAND_MALFORMED');
   END IF;
   SELECT * INTO v_member FROM public.trip_members WHERE trip_id=v_trip_id AND user_id=v_subject FOR UPDATE;
   IF NOT FOUND OR v_member.role NOT IN ('co_host','member') OR v_member.status IS DISTINCT FROM 'accepted'
    OR v_member.permissions->>'access'='retained_record_only'
    OR NOT EXISTS(SELECT FROM public.trip_members m WHERE m.trip_id=v_trip_id AND m.user_id=v_trip.owner_id AND m.role='owner' AND m.status='accepted')
    OR EXISTS(SELECT FROM public.trip_members m WHERE m.trip_id=v_trip_id AND m.role='owner' AND m.user_id<>v_trip.owner_id)
    OR (v_payload->>'action' IN ('offer','accept') AND (
       EXISTS(SELECT FROM public.blocks b WHERE (b.blocker_id,b.blocked_id) IN ((v_subject,v_trip.owner_id),(v_trip.owner_id,v_subject)))
       OR EXISTS(SELECT FROM public.trust_restrictions t WHERE t.user_id=v_subject AND t.restriction_type='hosting'
         AND t.lifted_at IS NULL AND (t.expires_at IS NULL OR t.expires_at>clock_timestamp()))
       OR EXISTS(SELECT FROM public.user_account_states st WHERE st.user_id=v_subject AND st.state IN ('banned','suspended')
         AND (st.expires_at IS NULL OR st.expires_at>clock_timestamp()))
       OR NOT EXISTS(SELECT FROM public.profiles p WHERE p.id=v_subject AND p.account_status='active')))
    OR (v_payload->>'action' IN ('accept','decline') AND v_actor<>v_subject)
    OR (v_payload->>'action' IN ('offer','withdraw') AND v_actor<>v_trip.owner_id) THEN
     RETURN jsonb_build_object('ok',false,'reason','TRIP_AUTH_NOT_CREW');
   END IF;
   IF v_payload->>'action'='offer' THEN
     INSERT INTO public.trip_organizer_offers VALUES(v_trip_id,(v_payload->>'offer')::uuid,v_trip.owner_id,v_subject,v_current+1,to_jsonb(v_member))
     ON CONFLICT(trip) DO UPDATE SET offer=excluded.offer,organizer=excluded.organizer,successor=excluded.successor,
       version=excluded.version,membership=excluded.membership;
   ELSE
     DELETE FROM public.trip_organizer_offers WHERE trip=v_trip_id AND offer=(v_payload->>'offer')::uuid
      AND successor=v_subject AND organizer=v_trip.owner_id AND version=v_current AND membership=to_jsonb(v_member);
     IF NOT FOUND THEN RETURN jsonb_build_object('ok',false,'reason','TRIP_VERSION_CONFLICT','current_version',v_current); END IF;
     IF v_payload->>'action'='accept' THEN
       UPDATE public.trip_members SET role=CASE WHEN user_id=v_subject THEN 'owner'::public.member_role ELSE 'member'::public.member_role END,
        permissions_version=coalesce(permissions_version,0)+1,updated_at=statement_timestamp()
        WHERE trip_id=v_trip_id AND user_id IN (v_subject,v_trip.owner_id);
       UPDATE public.trips SET owner_id=v_subject WHERE id=v_trip_id;
     END IF;
   END IF;
   v_family:='participant';
   v_event_type:='trip.organizer_'||(v_payload->>'action');
   v_result:=jsonb_build_object('offer',v_payload->'offer','action',v_payload->'action','successor',v_subject);
 $new$||branch);
END $migration$;
COMMIT;
