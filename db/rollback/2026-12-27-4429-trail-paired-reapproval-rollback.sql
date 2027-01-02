-- Rollback of 4429. Restores the 4283 body of trail_mixed_register and the 4391 body of trail_retire_unsubmitted,
-- and nothing else. A replacement that was moved cannot be retired until 4429 is installed again.
-- Pairs that were already moved to a new operation stay valid: the 4283 body reads them as ordinary rows. A stop
-- whose guest withdraws afterwards cannot be dispatched again under the same Trail version until 4429 is back.
-- Run after the rollback of 4434 and before the rollbacks of 4391, 4369, 4363, 4348, 4333 and 4283.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $order$ BEGIN
  -- 4434 ends handovers, and only 4429 lets a paired stop go on after that.
  IF to_regprocedure('public.roam_end_unsubmitted(uuid,text)') IS NOT NULL THEN RAISE EXCEPTION 'Roll back 4434 before 4429'; END IF;
END $order$;
DO $guard$
BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure('public.trail_mixed_register(uuid,uuid,uuid,jsonb)'))
     IS DISTINCT FROM 'e77fe54b599b5d71e1fd0915f5ecba1e' THEN
    RAISE EXCEPTION 'trail_mixed_register is not the paired reapproval body';
  END IF;
END
$guard$;

CREATE OR REPLACE FUNCTION public.trail_mixed_register(actor uuid,target uuid,request_id uuid,p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE x public.trail_mixed_recoveries; old public.trail_mixed_recoveries; plan jsonb; n jsonb;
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
 INSERT INTO public.trail_mixed_recoveries(id,trip,request,version,generation,stop,organizer,principal,rab,roam,previous)
 VALUES(x.id,x.trip,x.request,x.version,x.generation,x.stop,actor,x.principal,x.rab,x.roam,x.previous) ON CONFLICT DO NOTHING;
 IF NOT EXISTS(SELECT FROM public.trail_mixed_recoveries s WHERE s.id=x.id AND (s.trip,s.request,s.version,s.generation,s.stop,s.rab,s.roam,s.organizer,s.previous)
 IS NOT DISTINCT FROM (target,request_id,x.version,x.generation,x.stop,x.rab,x.roam,actor,x.previous)) THEN RETURN '{"error":"conflict"}';END IF;
 RETURN jsonb_build_object('id',x.id,'registered',true);
END; $$;

DO $retire$
DECLARE
  target regprocedure:='public.trail_retire_unsubmitted(public.trail_mixed_recoveries,jsonb)';
  edit record;
  body text;
BEGIN
  IF (SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') FROM pg_proc WHERE oid=target)
     IS DISTINCT FROM '95319b6e9f29a0c111ca795193b97bed72aebbcea8652e53aeb037c6e1a23b4e' THEN
    RAISE EXCEPTION 'trail_retire_unsubmitted is not the paired reapproval body';
  END IF;
  body:=pg_get_functiondef(target);
  FOR edit IN SELECT * FROM (VALUES
   ($a$EXISTS(SELECT FROM public.roam_coord_operations c WHERE c.operation=x.roam
     OR (c.link=link_id AND (c.state<>'fenced' OR c.receipt IS NOT NULL)))$a$,
    $b$EXISTS(SELECT FROM public.roam_coord_operations c WHERE c.operation=x.roam OR c.link=link_id)$b$),
   ($a$EXISTS(SELECT FROM public.roam_core_jobs j WHERE j.link=link_id AND j.operation<>x.roam
     AND (j.state<>'fenced' OR j.lease IS NOT NULL OR j.receipt IS NOT NULL))$a$,
    $b$EXISTS(SELECT FROM public.roam_core_jobs j WHERE j.link=link_id AND j.operation<>x.roam)$b$)
  ) AS edits(old_text,new_text) LOOP
    IF length(body)-length(replace(body,edit.old_text,''))<>length(edit.old_text) THEN
      RAISE EXCEPTION 'Unexpected text in trail_retire_unsubmitted';
    END IF;
    body:=replace(body,edit.old_text,edit.new_text);
  END LOOP;
  EXECUTE body;
  IF (SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') FROM pg_proc WHERE oid=target)
     IS DISTINCT FROM '633ac8ba637e75fd0324f5b6956a122b83caa73ad7851cf0a4506cbaf9739cf6' THEN
    RAISE EXCEPTION 'trail_retire_unsubmitted was not changed as reviewed';
  END IF;
END
$retire$;
DELETE FROM public.schema_migration_ledger WHERE filename='4429_trail_paired_reapproval.sql';
COMMIT;
