BEGIN;
-- Host admission calls roam_request_recorded.
DO $order$ BEGIN
 IF to_regprocedure('public.trail_host_admission_current(public.roam_parties)') IS NOT NULL THEN RAISE EXCEPTION 'Roll back 4348 before 4331'; END IF;
END $order$;
-- Pause Roam and drain mixed dispatch, publication and departure reads first.
DO $patch$
DECLARE
 owner_oid oid:='public.roam_core_finish(uuid,uuid,text,jsonb)'::regprocedure;
 body text:=pg_get_functiondef(owner_oid);
 source text:=$old$proof IS DISTINCT FROM native.receipt
   OR NOT public.roam_request_recorded(job.link,proof)$old$;
 target text:=$new$proof IS DISTINCT FROM native.receipt$new$;
BEGIN
 IF NOT EXISTS(SELECT FROM public.feature_flags WHERE flag='shared_moments_enabled' AND enabled IS FALSE FOR SHARE)
 THEN RAISE EXCEPTION 'Pause the Roam owner before rollback'; END IF;
 IF EXISTS(SELECT FROM pg_proc fn JOIN pg_namespace ns ON ns.oid=fn.pronamespace
   WHERE ns.nspname='public' AND fn.proname='trail_mixed_native' AND position('roam_request_recorded(' in fn.prosrc)>0)
 THEN RAISE EXCEPTION 'Roll back 4332 before 4331'; END IF;
 IF length(body)-length(replace(body,source,''))<>length(source) THEN
  RAISE EXCEPTION 'Unexpected roam_core_finish definition';
 END IF;
 EXECUTE replace(body,source,target);
 IF (SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') FROM pg_proc WHERE oid=owner_oid)
    IS DISTINCT FROM '3dbb5559b68c4be3936fa438338511c944396294a40a5b62af5845c6315319c0' THEN RAISE EXCEPTION 'Could not restore roam_core_finish'; END IF;
END $patch$;
DROP FUNCTION public.roam_request_recorded(uuid,jsonb);
COMMIT;
