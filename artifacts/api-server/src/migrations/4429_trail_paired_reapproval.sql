-- A paired Trail stop can be sent again after a guest withdrew and everyone approved again (D8-2).
--
-- A paired stop keeps one row per Trail version and stop. When a guest withdraws before the Roam request is
-- sent, 4363 ends that Roam operation. After everyone approves again there is a new operation, and 4283 refuses
-- it because the old row still has the place: the confirmed Buddy booking can never be completed. Registration now
-- moves that row to the new operation, only on the same link and Buddy operation and only while nothing was ever
-- sent for the link. Every other difference is still a conflict. The Buddy booking and the money are not touched.
--
-- It replaces trail_mixed_register (4283) and trail_retire_unsubmitted (4369 with 4391) and changes no row, so it ends
-- nothing at any time. The md5 below was computed from the text of 4283, the only earlier file that defines the first.
-- A second install is refused and changes nothing.
--
-- Order: 4343, 4363, 4369, 4391, then 4428, 4429, 4430, 4431, 4432, all in one pause of Roam. Pause Roam
-- (shared_moments_enabled off), stop the Roam workers, wait 30 seconds for their last lease, install all five, then
-- resume. The steps are in docs/qualification/roam/apply-4428-4432.md. When a lock is not free within three seconds
-- nothing has changed: run it again.
-- 4430 and 4432 refuse without this file where they would end the approvals or the handover of a paired stop.
-- Rollback: db/rollback/2026-12-27-4429-trail-paired-reapproval-rollback.sql, before those of 4391, 4369 and 4363.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $pre$
BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure('public.trail_mixed_register(uuid,uuid,uuid,jsonb)'))
     IS DISTINCT FROM '45b18e7f1c09b066736eeedb8c0d97ce' THEN
    RAISE EXCEPTION 'trail_mixed_register is not the 4283 body';
  END IF;
  IF to_regprocedure('public.roam_fence_delegation(uuid)') IS NULL OR to_regclass('public.trail_retired_replacements') IS NULL THEN
    RAISE EXCEPTION 'trail_mixed_register needs 4363 and 4369 first';
  END IF;
END
$pre$;

CREATE OR REPLACE FUNCTION public.trail_mixed_register(actor uuid,target uuid,request_id uuid,p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE x public.trail_mixed_recoveries; old public.trail_mixed_recoveries; plan jsonb; n jsonb;
 kept public.trail_mixed_recoveries; link_row public.roam_trip_links;
BEGIN
 x.id:=(p->>'id')::uuid;x.trip:=target;x.request:=request_id;x.organizer:=actor;x.version:=(p->>'version')::uuid;
 x.stop:=(p->>'stop')::uuid;x.rab:=(p->>'rab')::uuid;x.roam:=(p->>'roam')::uuid;x.previous:=(p->>'previous')::uuid;
 SELECT principal INTO x.principal FROM public.roam_core_jobs WHERE operation=x.roam
 AND (lease IS NULL OR state<>'queued' OR EXISTS(SELECT FROM public.trail_mixed_recoveries existing WHERE existing.roam=x.roam)) FOR UPDATE;
 IF x.principal IS NULL THEN RETURN '{"error":"conflict"}';END IF;
 plan:=public.trail_reviewed_job(actor,target,request_id,x.version);
 x.generation:=(p->>'generation')::bigint;
 IF plan IS NULL OR plan->'generation' IS DISTINCT FROM p->'generation' OR NOT EXISTS(SELECT FROM public.trail_itinerary_requests r
 WHERE r.id=x.request AND r.viewer=actor) THEN RETURN '{"error":"forbidden"}'; END IF;
 n:=public.trail_mixed_native(x);
 IF n->>'rabReview' IS DISTINCT FROM p->>'rabReview' OR n->>'roamReview' IS DISTINCT FROM p->>'roamReview' OR NOT public.trail_mixed_matches(x,plan,n) THEN RETURN '{"error":"conflict"}'; END IF;
 IF EXISTS(SELECT FROM public.trail_mixed_recoveries prior WHERE prior.request=x.request AND prior.stop=x.stop AND prior.version<>x.version
 AND NOT EXISTS(SELECT FROM public.trail_mixed_recoveries replacement WHERE replacement.previous=prior.id) AND prior.id IS DISTINCT FROM x.previous)
 THEN RETURN '{"error":"conflict"}';END IF;
 IF x.previous IS NULL AND EXISTS(SELECT FROM public.trail_itinerary_requests r JOIN public.trail_mixed_recoveries prior ON prior.request=r.previous
   WHERE r.id=x.request AND (prior.stop=x.stop OR NOT EXISTS(SELECT FROM public.trail_mixed_recoveries replacement WHERE replacement.previous=prior.id)))
 THEN RETURN '{"error":"conflict"}';END IF;
 IF x.previous IS NOT NULL THEN
  SELECT * INTO old FROM public.trail_mixed_recoveries WHERE id=x.previous AND trip=target AND organizer=actor FOR UPDATE;
  IF NOT FOUND OR x.rab=old.rab OR x.roam=old.roam OR NOT EXISTS(SELECT FROM public.trail_itinerary_requests r
    WHERE r.id=x.request AND (r.previous=old.request OR (r.id=old.request AND old.stop=x.stop AND old.version<>x.version))) THEN RETURN '{"error":"conflict"}'; END IF;
 END IF;
 -- A withdrawal before submission fences the earlier operation of this link (4363). Its pair still holds the
 -- only place for this version and stop, so a new review of the same link takes that place over.
 BEGIN
  SELECT s.* INTO kept FROM public.trail_mixed_recoveries s
   WHERE s.version=x.version AND s.generation=x.generation AND s.stop=x.stop AND s.roam<>x.roam;
  IF FOUND THEN
   -- Never wait: a worker or host that is busy with this pair goes first, and the review is sent again.
   SELECT l.* INTO link_row FROM public.roam_trip_links l JOIN public.roam_core_jobs j ON j.link=l.id
    WHERE j.operation=x.roam FOR UPDATE OF l NOWAIT;
   PERFORM 1 FROM public.roam_core_jobs j WHERE j.link=link_row.id ORDER BY j.operation FOR UPDATE NOWAIT;
   SELECT s.* INTO kept FROM public.trail_mixed_recoveries s WHERE s.id=kept.id FOR UPDATE NOWAIT;
   IF (kept.trip=target AND kept.request=x.request AND kept.organizer=actor AND kept.principal=x.principal AND kept.rab=x.rab
    AND kept.previous IS NOT DISTINCT FROM x.previous AND kept.status<>'completed' AND to_jsonb(kept)->>'stopped_for' IS NULL
    AND link_row.booker=actor AND link_row.receipt IS NULL AND link_row.retired_by_request IS NULL
    -- The new review is the one that is delegated now, and nobody has started it.
    AND EXISTS(SELECT FROM public.roam_core_jobs j JOIN public.roam_delegations d ON d.link=j.link AND d.principal=j.principal AND d.review=j.review
     WHERE j.operation=x.roam AND j.principal=x.principal AND j.state='queued' AND j.lease IS NULL AND j.receipt IS NULL)
    AND EXISTS(SELECT FROM public.roam_core_jobs j WHERE j.operation=kept.roam AND j.link=link_row.id AND j.principal=kept.principal)
    -- No request was ever sent for this link: every earlier operation is fenced and nothing carries a receipt.
    AND NOT EXISTS(SELECT FROM public.roam_core_jobs j WHERE j.link=link_row.id AND (j.receipt IS NOT NULL OR j.state='submitted'))
    AND NOT EXISTS(SELECT FROM public.roam_coord_operations z WHERE (z.link=link_row.id OR z.operation IN (kept.roam,x.roam))
     AND (z.operation=x.roam OR z.state<>'fenced' OR z.receipt IS NOT NULL))
    AND NOT EXISTS(SELECT FROM public.roam_parties entry WHERE entry.request_id=link_row.id)
    AND NOT EXISTS(SELECT FROM public.trail_mixed_recoveries child WHERE child.previous=kept.id)
    AND NOT EXISTS(SELECT FROM public.trail_mixed_recoveries s WHERE s.id<>kept.id AND (s.id=x.id OR s.roam=x.roam))
    AND NOT EXISTS(SELECT FROM public.trail_retired_replacements t WHERE t.id=x.id OR t.rab=x.rab OR t.roam=x.roam)
   ) IS NOT TRUE THEN RETURN '{"error":"conflict"}'; END IF;
   -- The Buddy operation, its receipt and the money stay as they are. No permit or lease of the earlier review survives.
   UPDATE public.trail_mixed_recoveries SET id=x.id,roam=x.roam,roam_dispatch_digest=NULL,roam_dispatch_claim=NULL,
    lease=NULL,status='pending',due=clock_timestamp() WHERE id=kept.id;
   -- Without a pair the standalone worker would take the earlier job.
   UPDATE public.roam_core_jobs SET state='fenced',lease=NULL WHERE operation=kept.roam;
  END IF;
 EXCEPTION WHEN lock_not_available OR unique_violation THEN RETURN '{"error":"conflict"}';
 END;
 INSERT INTO public.trail_mixed_recoveries(id,trip,request,version,generation,stop,organizer,principal,rab,roam,previous)
 VALUES(x.id,x.trip,x.request,x.version,x.generation,x.stop,actor,x.principal,x.rab,x.roam,x.previous) ON CONFLICT DO NOTHING;
 IF NOT EXISTS(SELECT FROM public.trail_mixed_recoveries s WHERE s.id=x.id AND (s.trip,s.request,s.version,s.generation,s.stop,s.rab,s.roam,s.organizer,s.previous)
 IS NOT DISTINCT FROM (target,request_id,x.version,x.generation,x.stop,x.rab,x.roam,actor,x.previous)) THEN RETURN '{"error":"conflict"}';END IF;
 RETURN jsonb_build_object('id',x.id,'registered',true);
END; $$;

-- A moved pair leaves its earlier operations on the link, fenced for good. 4369 ends a replacement only while its link has
-- no other operation, so a replacement that was ever moved could not be retired, and its stop not replaced again. Earlier
-- operations no longer count when they are fenced and hold no receipt, and a job also no lease. Nothing makes a fenced one
-- active again. Everything else still keeps the replacement, also any trace of its own operation.
DO $retire$
DECLARE
  target regprocedure:='public.trail_retire_unsubmitted(public.trail_mixed_recoveries,jsonb)';
  edit record;
  body text;
BEGIN
  IF (SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') FROM pg_proc WHERE oid=target)
     IS DISTINCT FROM '633ac8ba637e75fd0324f5b6956a122b83caa73ad7851cf0a4506cbaf9739cf6' THEN
    RAISE EXCEPTION 'trail_retire_unsubmitted is not the 4391 body';
  END IF;
  body:=pg_get_functiondef(target);
  FOR edit IN SELECT * FROM (VALUES
   ($a$EXISTS(SELECT FROM public.roam_coord_operations c WHERE c.operation=x.roam OR c.link=link_id)$a$,
    $b$EXISTS(SELECT FROM public.roam_coord_operations c WHERE c.operation=x.roam
     OR (c.link=link_id AND (c.state<>'fenced' OR c.receipt IS NOT NULL)))$b$),
   ($a$EXISTS(SELECT FROM public.roam_core_jobs j WHERE j.link=link_id AND j.operation<>x.roam)$a$,
    $b$EXISTS(SELECT FROM public.roam_core_jobs j WHERE j.link=link_id AND j.operation<>x.roam
     AND (j.state<>'fenced' OR j.lease IS NOT NULL OR j.receipt IS NOT NULL))$b$)
  ) AS edits(old_text,new_text) LOOP
    IF length(body)-length(replace(body,edit.old_text,''))<>length(edit.old_text) THEN
      RAISE EXCEPTION 'Unexpected text in trail_retire_unsubmitted';
    END IF;
    body:=replace(body,edit.old_text,edit.new_text);
  END LOOP;
  EXECUTE body;
  IF (SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') FROM pg_proc WHERE oid=target)
     IS DISTINCT FROM '95319b6e9f29a0c111ca795193b97bed72aebbcea8652e53aeb037c6e1a23b4e' THEN
    RAISE EXCEPTION 'trail_retire_unsubmitted was not changed as reviewed';
  END IF;
END
$retire$;

DO $post$
DECLARE register pg_proc%ROWTYPE; retire pg_proc%ROWTYPE;
BEGIN
  SELECT * INTO register FROM pg_proc WHERE oid=to_regprocedure('public.trail_mixed_register(uuid,uuid,uuid,jsonb)');
  IF register.oid IS NULL OR md5(register.prosrc)<>'e77fe54b599b5d71e1fd0915f5ecba1e' THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4429): trail_mixed_register was not changed as reviewed';
  END IF;
  IF NOT register.prosecdef OR NOT has_function_privilege('service_role',register.oid,'EXECUTE')
     OR has_function_privilege('anon',register.oid,'EXECUTE') OR has_function_privilege('authenticated',register.oid,'EXECUTE') THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4429): only the server may register a paired stop';
  END IF;
  SELECT * INTO retire FROM pg_proc WHERE oid=to_regprocedure('public.trail_retire_unsubmitted(public.trail_mixed_recoveries,jsonb)');
  IF retire.oid IS NULL OR encode(sha256(convert_to(retire.prosrc,'UTF8')),'hex')<>'95319b6e9f29a0c111ca795193b97bed72aebbcea8652e53aeb037c6e1a23b4e' THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4429): trail_retire_unsubmitted was not changed as reviewed';
  END IF;
  IF retire.prosecdef OR EXISTS (SELECT FROM unnest(ARRAY['anon','authenticated','service_role']) r WHERE has_function_privilege(r,retire.oid,'EXECUTE')) THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4429): trail_retire_unsubmitted must stay private to its owners';
  END IF;
END
$post$;
COMMIT;
