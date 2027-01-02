BEGIN;
-- Preserve 4245's operation identity, approval digest, lock order and owner ACL.
-- The coordinator grant is exclusive at expires_at, including across lock waits.
DO $guard$
DECLARE owner_oid oid:='public.roam_coordinate(uuid,uuid,text,jsonb)'::regprocedure;
BEGIN
 IF (SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') FROM pg_proc WHERE oid=owner_oid)
    NOT IN ('82bc79bc9accf4f4145f203730e5e36e4cc4f881754f12f4461cf8183ef23f54', '06971ea894c434ae6991b7971012656b61e6203feb2622dc1f991b750f0eb253') THEN
   RAISE EXCEPTION 'Unexpected Roam coordinator definition';
 END IF;
END $guard$;
CREATE OR REPLACE FUNCTION public.roam_coordinate(actor uuid,link_key uuid,op text,args jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE l public.roam_trip_links;o public.roam_occurrences;s public.trip_plan_items;grant_row public.roam_trip_coordinators;
 saved_op public.roam_coord_operations;key uuid:=(args->>'operation')::uuid;digest text;reviewed jsonb;v jsonb;generation_key uuid;scope_review text;
BEGIN
 SELECT * INTO l FROM public.roam_trip_links WHERE id=link_key FOR UPDATE;
 IF NOT FOUND THEN RETURN '{"error":"not_found"}';END IF;
 IF op='undelegate' AND actor=l.booker THEN
 UPDATE public.roam_coord_operations SET state='fenced' WHERE link=l.id AND state='reserved';
 DELETE FROM public.roam_delegations WHERE link=l.id;RETURN '{"delegated":false}';END IF;
 SELECT * INTO s FROM public.trip_plan_items WHERE id=l.stop_id FOR SHARE;
 SELECT * INTO grant_row FROM public.roam_trip_coordinators WHERE trip=s.trip_id AND expires_at>clock_timestamp() FOR SHARE;
 IF NOT FOUND OR (CASE WHEN op IN ('proposal','delegate') THEN actor<>l.booker ELSE actor<>grant_row.principal END) THEN RETURN '{"error":"forbidden"}';END IF;
 SELECT * INTO o FROM public.roam_occurrences WHERE id=l.outing_id FOR UPDATE;
 IF grant_row.expires_at<=clock_timestamp() THEN RETURN '{"error":"forbidden"}'; END IF;
 IF NOT public.roam_trip_scope(l) THEN RETURN '{"error":"review_selection_again"}';END IF;
 reviewed:=jsonb_build_object('link',l.id,'stop',s.id,'version',s.version,'outing',o.id,'booker',l.booker,'attendees',l.people,'meeting',o.meeting,
 'venue',o.venue,'requestUntil',extract(epoch FROM o.request_until),'decisionUntil',extract(epoch FROM o.decision_until),'checkpoint',o.checkpoint,'startsAt',extract(epoch FROM o.starts_at),'endsAt',extract(epoch FROM o.ends_at),'meetUntil',extract(epoch FROM o.meet_until));
 scope_review:=encode(sha256(convert_to(jsonb_build_array(reviewed,grant_row.principal,extract(epoch FROM grant_row.expires_at))::text,'UTF8')),'hex');
 IF op='proposal' THEN RETURN jsonb_build_object('scope',scope_review,'principal',grant_row.principal,'handle',(SELECT handle FROM public.profiles WHERE id=grant_row.principal),'expiresAt',grant_row.expires_at,'meeting',o.meeting,'checkpoint',o.checkpoint,'attendees',l.people);END IF;
 SELECT generation INTO generation_key FROM public.roam_delegations WHERE link=l.id AND principal=grant_row.principal;
 generation_key:=coalesce(generation_key,gen_random_uuid());
 digest:=encode(sha256(convert_to(scope_review||generation_key::text,'UTF8')),'hex');
 IF op='delegate' THEN
  IF scope_review IS DISTINCT FROM args->>'scope' OR o.checkpoint<>(args->>'checkpoint')::int OR l.checkpoint<>o.checkpoint OR NOT l.people<@l.consented OR NOT o.active THEN RETURN '{"error":"party_review_required"}';END IF;
  INSERT INTO public.roam_delegations VALUES(l.id,grant_row.principal,digest,generation_key,grant_row.expires_at) ON CONFLICT(link) DO UPDATE SET principal=excluded.principal,review=excluded.review,generation=excluded.generation,approved_until=excluded.approved_until;
  IF grant_row.expires_at<=clock_timestamp() THEN RAISE SQLSTATE 'R4323'; END IF;
  RETURN jsonb_build_object('delegated',true,'review',digest);
 END IF;
 IF NOT EXISTS(SELECT FROM public.roam_delegations WHERE link=l.id AND principal=actor) THEN RETURN '{"error":"forbidden"}';END IF;
 IF EXISTS(SELECT FROM public.roam_delegations WHERE link=l.id AND principal=actor AND review=digest) THEN
  v:=public.roam_trip_action(l.booker,l.id,'read','{}');
 ELSIF op='reconcile' AND EXISTS(SELECT FROM public.roam_delegations d JOIN public.roam_coord_operations a ON a.link=d.link AND a.principal=d.principal AND a.review=d.review WHERE d.link=l.id AND d.approved_until=grant_row.expires_at AND a.operation=key AND a.state='submitted' AND a.review=args->>'review') THEN
  v:=public.roam_trip_action(l.booker,l.id,'read','{}');
  IF v->>'currentState' IS DISTINCT FROM 'checked_in' THEN v:='{}'; END IF;
 ELSIF op IN ('reconcile','fence') THEN v:='{}';
 ELSE RETURN '{"error":"party_review_required"}'; END IF;
 IF v?'error' THEN RETURN v;END IF;
 IF op='review' THEN RETURN jsonb_build_object('review',digest,'terms',reviewed,'active',v->'wholePartyApproved');END IF;
 IF op NOT IN ('reserve','execute','reconcile','fence') OR key IS NULL THEN RETURN '{"error":"invalid_action"}';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(actor::text||key::text,4063));
 SELECT * INTO saved_op FROM public.roam_coord_operations WHERE principal=actor AND operation=key;
 IF grant_row.expires_at<=clock_timestamp() THEN RETURN '{"error":"forbidden"}'; END IF;
 IF FOUND AND (saved_op.link<>l.id OR saved_op.review<>args->>'review') THEN RETURN '{"error":"key_conflict"}';END IF;
 IF op='fence' THEN
  INSERT INTO public.roam_coord_operations VALUES(actor,key,l.id,args->>'review','fenced',NULL) ON CONFLICT(principal,operation) DO UPDATE SET state='fenced' WHERE roam_coord_operations.state='reserved';
 ELSIF op IN ('reserve','execute') THEN
  IF digest IS DISTINCT FROM args->>'review' OR NOT EXISTS(SELECT FROM public.roam_delegations WHERE link=l.id AND review=digest) OR NOT l.people<@l.consented OR l.checkpoint<>o.checkpoint THEN RETURN '{"error":"party_review_required"}';END IF;
  IF op='reserve' THEN INSERT INTO public.roam_coord_operations VALUES(actor,key,l.id,digest,'reserved',NULL) ON CONFLICT DO NOTHING;
  ELSIF saved_op.state='reserved' THEN
   v:=public.roam_trip_action(l.booker,l.id,'submit','{}');IF v?'error' THEN RETURN v;END IF;
   UPDATE public.roam_coord_operations SET state='submitted',receipt=v->'receipt' WHERE principal=actor AND operation=key;
  ELSIF saved_op.state IS DISTINCT FROM 'submitted' THEN RETURN '{"error":"operation_unavailable"}';END IF;
 END IF;
 SELECT * INTO saved_op FROM public.roam_coord_operations WHERE principal=actor AND operation=key;
 -- reserve and execute can wait again inside the native owner, including on
 -- a person's calendar. Check the locked grant after the last write. A late
 -- result rolls back this call's effects, including the admission and receipt.
 IF op IN ('reserve','execute') AND grant_row.expires_at<=clock_timestamp() THEN RAISE SQLSTATE 'R4323'; END IF;
 RETURN jsonb_build_object('operation',key,'state',coalesce(saved_op.state,'absent'),'receipt',saved_op.receipt,
 'currentState',v->'currentState','memberCheckpoint',v->'memberCheckpoint','checkpoint',v->'checkpoint',
 'active',coalesce(saved_op.state='submitted' AND (saved_op.review=digest OR v->>'currentState'='checked_in') AND (v->>'wholePartyApproved')::boolean,false));
EXCEPTION WHEN SQLSTATE 'R4323' THEN
 RETURN '{"error":"forbidden"}';
END $$;
DO $post$
DECLARE owner_oid oid:='public.roam_coordinate(uuid,uuid,text,jsonb)'::regprocedure;
BEGIN
 IF NOT (SELECT prosecdef AND encode(sha256(convert_to(prosrc,'UTF8')),'hex')='06971ea894c434ae6991b7971012656b61e6203feb2622dc1f991b750f0eb253' FROM pg_proc WHERE oid=owner_oid)
    OR has_function_privilege('anon',owner_oid,'EXECUTE')
    OR has_function_privilege('authenticated',owner_oid,'EXECUTE')
    OR NOT has_function_privilege('service_role',owner_oid,'EXECUTE')
 THEN RAISE EXCEPTION 'Roam coordinator body or permissions changed'; END IF;
END $post$;
COMMIT;
