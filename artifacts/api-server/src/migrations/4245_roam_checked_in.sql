BEGIN;
ALTER TABLE public.roam_delegations ADD COLUMN approved_until timestamptz;
CREATE OR REPLACE FUNCTION public.roam_trip_action(actor uuid,link_key uuid,op text,terms jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE l public.roam_trip_links; o public.roam_occurrences; s public.trip_plan_items; selected uuid[];
 token uuid; result jsonb; member jsonb; native jsonb; authorized boolean;
BEGIN
 IF op='propose' THEN
  SELECT array_agg(DISTINCT x::uuid ORDER BY x::uuid) INTO selected FROM jsonb_array_elements_text(terms->'people') x;
  IF NOT coalesce(actor=ANY(selected),false) OR cardinality(selected)<>jsonb_array_length(terms->'people') THEN RETURN '{"error":"invalid_party"}'; END IF;
  l.id:=link_key;l.stop_id:=(terms->>'stop')::uuid;l.stop_version:=(terms->>'version')::bigint;l.outing_id:=(terms->>'outing')::uuid;
  l.checkpoint:=(terms->>'checkpoint')::integer;l.people:=selected;l.booker:=actor;
  IF NOT public.roam_trip_scope(l) OR NOT EXISTS(SELECT FROM public.roam_occurrences WHERE id=l.outing_id AND checkpoint=l.checkpoint AND active AND ends_at>clock_timestamp())
   THEN RETURN '{"error":"not_found"}'; END IF;
  INSERT INTO public.roam_trip_links(id,stop_id,stop_version,outing_id,checkpoint,booker,people)
  VALUES(l.id,l.stop_id,l.stop_version,l.outing_id,l.checkpoint,l.booker,l.people) ON CONFLICT DO NOTHING;
 END IF;
 SELECT * INTO l FROM public.roam_trip_links WHERE id=link_key FOR UPDATE;
 IF NOT FOUND OR NOT actor=ANY(l.people) THEN RETURN '{"error":"not_found"}'; END IF;
 IF op='propose' AND (l.people<>selected OR l.booker<>actor OR l.stop_id<>(terms->>'stop')::uuid OR l.stop_version<>(terms->>'version')::bigint
 OR l.outing_id<>(terms->>'outing')::uuid OR l.checkpoint<>(terms->>'checkpoint')::int) THEN RETURN '{"error":"identity_conflict"}'; END IF;
 SELECT * INTO s FROM public.trip_plan_items WHERE id=l.stop_id FOR SHARE;
 SELECT * INTO o FROM public.roam_occurrences WHERE id=l.outing_id FOR UPDATE;
 IF NOT public.roam_trip_scope(l) THEN RETURN '{"error":"not_found"}'; END IF;
 IF op='consent' THEN
  IF EXISTS(SELECT FROM public.roam_parties p WHERE p.outing_id=o.id AND p.booker_id=l.booker AND p.request_id=l.id AND p.state='checked_in' AND p.checkpoint<>o.checkpoint) THEN RETURN '{"error":"already_checked_in"}'; END IF;
  IF (terms->>'checkpoint')::int IS DISTINCT FROM o.checkpoint OR NOT o.active OR o.ends_at<=clock_timestamp() THEN RETURN '{"error":"review_selection_again"}'; END IF;
  UPDATE public.roam_trip_links SET checkpoint=o.checkpoint,consented=CASE WHEN checkpoint<>o.checkpoint THEN ARRAY[actor] ELSE array_append(array_remove(consented,actor),actor) END WHERE id=l.id RETURNING * INTO l;
 ELSIF op='revoke' THEN
  UPDATE public.roam_trip_links SET consented=array_remove(consented,actor) WHERE id=l.id RETURNING * INTO l;
 ELSIF op='submit' THEN
  IF actor<>l.booker THEN RETURN '{"error":"forbidden"}'; END IF;
  IF l.receipt IS NULL THEN
   PERFORM pg_advisory_xact_lock(hashtextextended(person::text,4059)) FROM unnest(l.people) person ORDER BY person;
   IF EXISTS(SELECT FROM unnest(l.people) person WHERE public.roam_party_conflict(o,person,NULL)) THEN RETURN '{"error":"other_commitment"}';END IF;
   IF NOT l.people<@l.consented OR o.checkpoint<>l.checkpoint THEN RETURN '{"error":"party_review_required"}'; END IF;
   IF EXISTS(SELECT FROM public.roam_parties p WHERE p.outing_id=o.id AND p.booker_id=actor AND
    (p.state IN ('approved','checked_in') OR (p.state IN ('held','reconfirm','pending','waitlisted') AND p.deadline>clock_timestamp()))) THEN RETURN '{"error":"existing_membership"}'; END IF;
   IF o.venue IS NOT NULL THEN
    INSERT INTO public.roam_reviewed_cards(outing_id,viewer,party,checkpoint,venue,city,expires_at,lane)
    SELECT o.id,actor,cardinality(l.people),l.checkpoint,o.venue,v.city,least(o.meet_until,o.request_until),'trip' FROM public.places v WHERE v.id=o.venue RETURNING roam_reviewed_cards.token INTO token;
   END IF;
   result:=public.roam_admission_command(o.id,actor,l.id,jsonb_strip_nulls(jsonb_build_object('action','request','checkpoint',l.checkpoint,'party',cardinality(l.people),'card',token)));
   IF result?'error' THEN RETURN result; END IF;
   UPDATE public.roam_trip_links SET receipt=result WHERE id=l.id RETURNING * INTO l;
  END IF;
 ELSIF op NOT IN ('read','propose') THEN RETURN '{"error":"invalid_action"}'; END IF;
 native:=public.roam_read_admission(o.id,l.booker);member:=native->'mine';
 authorized:=coalesce(member->>'requestId'=l.id::text AND (member->>'party')::int=cardinality(l.people) AND l.people<@l.consented
 AND (member->>'checkpoint')::int=l.checkpoint AND (o.checkpoint=l.checkpoint OR member->>'state'='checked_in') AND o.active AND o.ends_at>clock_timestamp(),false);
 RETURN jsonb_build_object('id',l.id,'stop',s.id,'title',s.title,'outing',o.id,'meeting',o.meeting,'checkpoint',o.checkpoint,
 'coordinatorState',CASE WHEN actor=l.booker THEN (SELECT j.state FROM public.roam_core_jobs j JOIN public.roam_delegations d ON d.link=j.link AND d.review=j.review AND d.principal=j.principal WHERE j.link=l.id) END,'reviewedCheckpoint',l.checkpoint,'meetUntil',o.meet_until,'booker',l.booker,'attendees',l.people,'myConsent',actor=ANY(l.consented),
 'consentCount',cardinality(l.consented),'receipt',l.receipt,'currentState',CASE WHEN member->>'requestId'=l.id::text THEN member->>'state' END,
 'memberCheckpoint',CASE WHEN member->>'requestId'=l.id::text THEN member->'checkpoint' END,
 'wholePartyApproved',coalesce(authorized AND member->>'state' IN ('checked_in','approved'),false));
END $$;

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
 RETURN jsonb_build_object('operation',key,'state',coalesce(saved_op.state,'absent'),'receipt',saved_op.receipt,
 'currentState',v->'currentState','memberCheckpoint',v->'memberCheckpoint','checkpoint',v->'checkpoint',
 'active',coalesce(saved_op.state='submitted' AND (saved_op.review=digest OR v->>'currentState'='checked_in') AND (v->>'wholePartyApproved')::boolean,false));
END $$;

CREATE FUNCTION public.roam_compass_outings(actor uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT jsonb_build_object('outings',coalesce(jsonb_agg(to_jsonb(r) ORDER BY "startsAt",id),'[]')) FROM (
 SELECT l.id,o.meeting,o.starts_at AS "startsAt",o.checkpoint,p.checkpoint AS "acceptedCheckpoint",p.state
 FROM public.roam_trip_links l JOIN public.roam_occurrences o ON o.id=l.outing_id JOIN public.roam_parties p ON p.outing_id=o.id AND p.request_id=l.id AND p.booker_id=l.booker
 WHERE actor=ANY(l.people) AND l.people<@l.consented AND public.roam_trip_scope(l) AND o.active AND o.ends_at>statement_timestamp()
 AND p.party=cardinality(l.people) AND p.checkpoint=l.checkpoint AND (p.state='checked_in' OR (p.state='approved' AND p.checkpoint=o.checkpoint))) r
$$;
REVOKE ALL ON FUNCTION public.roam_compass_outings(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.roam_compass_outings(uuid) TO service_role;
COMMIT;
