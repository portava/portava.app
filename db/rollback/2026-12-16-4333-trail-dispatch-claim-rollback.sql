BEGIN;
-- Drain workers before rollback. Leave job IDs, reservations and published receipts intact.
DO $patch$
DECLARE owner_oid oid; body text; source text; target text;
BEGIN
 IF NOT EXISTS(SELECT FROM public.feature_flags WHERE flag='shared_moments_enabled' AND enabled IS FALSE FOR SHARE)
 THEN RAISE EXCEPTION 'Pause the Roam owner before rollback'; END IF;
 IF EXISTS(SELECT FROM pg_proc WHERE oid=to_regprocedure('public.roam_coordinate(uuid,uuid,text,jsonb)') AND prosrc LIKE '%trail_dispatch_current%') THEN RAISE EXCEPTION 'Roll back 4334 before 4333'; END IF;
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
