BEGIN;
-- Host admission calls roam_request_recorded.
DO $order$ BEGIN
 IF to_regprocedure('public.trail_host_admission_current(public.roam_parties)') IS NOT NULL THEN RAISE EXCEPTION 'Roll back 4348 before 4331'; END IF;
END $order$;
-- Pause Roam, dispatch, publication and departure reads before reversal.
-- Hold the drain check through commit, including the gap before the owner changes.
SET LOCAL lock_timeout = '3s';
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
 LOCK TABLE public.roam_core_jobs IN SHARE MODE;
 -- A job in needs_review is never taken again. It is final once its own native operation is fenced without a receipt
 -- (4309) and no seats of its link are open. Anything else may still have to be reconciled.
 IF EXISTS(SELECT FROM public.roam_core_jobs j WHERE j.state='queued' OR j.lease IS NOT NULL
    OR (j.state='needs_review' AND (j.receipt IS NOT NULL
     OR NOT EXISTS(SELECT FROM public.roam_coord_operations n WHERE n.principal=j.principal AND n.operation=j.operation
         AND n.link=j.link AND n.review=j.review AND n.state='fenced' AND n.receipt IS NULL)
     OR EXISTS(SELECT FROM public.roam_trip_links l JOIN public.roam_occurrences o ON o.id=l.outing_id
         JOIN public.roam_parties p ON p.outing_id=l.outing_id AND p.booker_id=l.booker AND p.request_id=l.id
         WHERE l.id=j.link AND o.ends_at>clock_timestamp() AND (p.state IN ('approved','checked_in')
          OR (p.state IN ('pending','held','reconfirm','waitlisted') AND p.deadline>clock_timestamp()))))))
 THEN RAISE EXCEPTION 'Drain dispatch and resolve outstanding Roam requests before rolling back 4331'; END IF;
 -- Roam can be installed without paired recoveries. The worker takes every pair again until it is completed.
 -- Its last lease stays on the row (4283).
 IF to_regclass('public.trail_mixed_recoveries') IS NOT NULL THEN
  LOCK TABLE public.trail_mixed_recoveries IN SHARE MODE;
  IF EXISTS(SELECT FROM public.trail_mixed_recoveries WHERE status<>'completed')
  THEN RAISE EXCEPTION 'Drain dispatch and resolve outstanding Roam requests before rolling back 4331'; END IF;
 END IF;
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
DELETE FROM public.schema_migration_ledger WHERE filename='4331_roam_request_receipt.sql';
COMMIT;
