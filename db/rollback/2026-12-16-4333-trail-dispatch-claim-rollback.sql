BEGIN;
-- 4348 calls trail_dispatch_digest, 4431 changed it, and 4369 retires what it describes.
DO $order$ BEGIN
 IF to_regprocedure('public.trail_retire_unsubmitted(public.trail_mixed_recoveries,jsonb)') IS NOT NULL THEN RAISE EXCEPTION 'Roll back 4369 before 4333'; END IF;
 IF to_regprocedure('public.trail_host_admission_current(public.roam_parties)') IS NOT NULL THEN RAISE EXCEPTION 'Roll back 4348 before 4333'; END IF;
END $order$;
-- 4431 left the uncovered amount out of the digest. Its own file waits for the requests that were signed that way.
DO $digest$ BEGIN
 IF EXISTS(SELECT FROM pg_proc WHERE oid=to_regprocedure('public.trail_dispatch_digest(public.trail_mixed_recoveries,text,jsonb,jsonb)')
  AND position('f.uncovered' IN prosrc)=0) THEN RAISE EXCEPTION 'Roll back 4431 before 4333'; END IF;
END $digest$;
SET LOCAL lock_timeout = '3s';
-- Drain workers before rollback. Leave job IDs, reservations and published receipts intact.
DO $patch$
DECLARE owner_oid oid; body text; source text; target text;
BEGIN
 IF NOT EXISTS(SELECT FROM public.feature_flags WHERE flag='shared_moments_enabled' AND enabled IS FALSE FOR SHARE)
 THEN RAISE EXCEPTION 'Pause the Roam owner before rollback'; END IF;
 IF EXISTS(SELECT FROM pg_proc WHERE oid=to_regprocedure('public.roam_coordinate(uuid,uuid,text,jsonb)') AND prosrc LIKE '%trail_dispatch_current%') THEN RAISE EXCEPTION 'Roll back 4334 before 4333'; END IF;
 -- The digest of a sent request cannot be made again. Without it the host can never approve that request, also not
 -- after 4333 is applied again. Take the lock of the last statement now, so that no request is sent meanwhile.
 LOCK TABLE public.trail_mixed_recoveries IN ACCESS EXCLUSIVE MODE;
 IF EXISTS(SELECT FROM public.trail_mixed_recoveries m JOIN public.roam_core_jobs j ON j.operation=m.roam
   JOIN public.roam_trip_links l ON l.id=j.link JOIN public.roam_occurrences o ON o.id=l.outing_id
   JOIN public.roam_parties p ON p.outing_id=l.outing_id AND p.booker_id=l.booker AND p.request_id=l.id
   WHERE m.roam_dispatch_digest IS NOT NULL AND o.active
     AND p.state IN ('pending','waitlisted','held') AND p.deadline>clock_timestamp())
 THEN RAISE EXCEPTION 'A paired request still waits for its host. Let it be answered or withdrawn before rolling back 4333'; END IF;
 owner_oid:='public.trail_mixed_effect_permit(uuid,uuid,uuid,jsonb,uuid,jsonb)'::regprocedure;
 body:=pg_get_functiondef(owner_oid);
 source:=$old$IF NOT coalesce(facts->'assigned'='true' AND jsonb_typeof(rab_receipt)='object' AND rab_receipt<>'{}'::jsonb
   AND facts->'rabReceipt'=rab_receipt,false) THEN RETURN false; END IF;
 IF x.status NOT IN ('pending','partial') OR coalesce(facts->>'roamState','absent') NOT IN ('absent','reserved') THEN RETURN false; END IF;
 -- Compare as JSONB first. Hash the database representation, including
 -- numeric scales which can be lost during a JSON round trip.
 DECLARE approved_plan jsonb:=public.trail_reviewed_job(x.organizer,x.trip,x.request,x.version);
 BEGIN
 IF approved_plan IS NULL OR approved_plan IS DISTINCT FROM plan THEN RETURN false; END IF;
 UPDATE public.trail_mixed_recoveries SET roam_dispatch_digest=public.trail_dispatch_digest(x,
   CASE WHEN facts->>'roamState'='reserved' THEN 'execute' ELSE 'reserve' END,
   approved_plan,facts->'rabReceipt')
 WHERE id=x.id AND lease=claim AND due>clock_timestamp();
 RETURN FOUND;
 END;$old$;
 target:=$new$RETURN coalesce(facts->'assigned'='true' AND jsonb_typeof(rab_receipt)='object' AND rab_receipt<>'{}'::jsonb
   AND facts->'rabReceipt'=rab_receipt,false);$new$;
 IF length(body)-length(replace(body,source,''))<>length(source) THEN
  RAISE EXCEPTION 'Unexpected trail_mixed_effect_permit definition';
 END IF;
 body:=replace(body,source,target);
 EXECUTE body;
 IF (SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') FROM pg_proc WHERE oid=owner_oid AND prosecdef)
    IS DISTINCT FROM 'a8d02fe1bba7454ddfca20dc931d572b098d1a7695ddf018026bdd17ccabdc74' THEN RAISE EXCEPTION 'Unexpected trail_mixed_effect_permit body'; END IF;
END $patch$;
DROP FUNCTION public.trail_dispatch_current(uuid,uuid,uuid,uuid,text);
DROP FUNCTION public.trail_dispatch_digest(public.trail_mixed_recoveries,text,jsonb,jsonb);
ALTER TABLE public.trail_mixed_recoveries DROP COLUMN roam_dispatch_digest;
-- Keep the planner and the installed protections in the same transaction.
DELETE FROM public.schema_migration_ledger WHERE filename='4333_trail_dispatch_claim.sql';
COMMIT;
