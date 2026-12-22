-- PROPOSAL for review (D14-2): replacement text for db/rollback/2026-12-16-4333-trail-dispatch-claim-rollback.sql.
-- Loaded only into disposable databases by trailDispatchRollback.db.test.ts. The reviewed file is not edited.
--
-- The two marked parts are the only difference. The reviewed text drops the digest of a paired request that waits for
-- its host, and the request can then never be approved. This one refuses and leaves the digest where it is.
-- After a refusal apply 4334 and 4348 again and resume Roam: the host can answer. Requests that were answered,
-- withdrawn or whose limit passed do not stop the rollback.
BEGIN;
-- added (D14-2)
SET LOCAL lock_timeout = '3s';
-- end added
-- Drain workers before rollback. Leave job IDs, reservations and published receipts intact.
DO $patch$
DECLARE owner_oid oid; body text; source text; target text;
BEGIN
 IF NOT EXISTS(SELECT FROM public.feature_flags WHERE flag='shared_moments_enabled' AND enabled IS FALSE FOR SHARE)
 THEN RAISE EXCEPTION 'Pause the Roam owner before rollback'; END IF;
 IF EXISTS(SELECT FROM pg_proc WHERE oid=to_regprocedure('public.roam_coordinate(uuid,uuid,text,jsonb)') AND prosrc LIKE '%trail_dispatch_current%') THEN RAISE EXCEPTION 'Roll back 4334 before 4333'; END IF;
 -- added (D14-2)
 -- The digest of a sent request cannot be made again. Without it the host can never approve that request, also not
 -- after 4333 is applied again. Take the lock of the last statement now, so that no request is sent meanwhile.
 LOCK TABLE public.trail_mixed_recoveries IN ACCESS EXCLUSIVE MODE;
 IF EXISTS(SELECT FROM public.trail_mixed_recoveries m JOIN public.roam_core_jobs j ON j.operation=m.roam
   JOIN public.roam_trip_links l ON l.id=j.link JOIN public.roam_occurrences o ON o.id=l.outing_id
   JOIN public.roam_parties p ON p.outing_id=l.outing_id AND p.booker_id=l.booker AND p.request_id=l.id
   WHERE m.roam_dispatch_digest IS NOT NULL AND o.active
     AND p.state IN ('pending','waitlisted','held') AND p.deadline>clock_timestamp())
 THEN RAISE EXCEPTION 'A paired request still waits for its host. Let it be answered or withdrawn before rolling back 4333'; END IF;
 -- end added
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
COMMIT;
