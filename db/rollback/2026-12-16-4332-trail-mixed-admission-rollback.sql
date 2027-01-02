BEGIN;
-- Pause Roam, dispatch, publication and departure reads before reversal.
-- Hold the drain check through commit, including the gap before the owner changes.
SET LOCAL lock_timeout = '3s';
DO $patch$
DECLARE
 owner_oid oid:='public.trail_mixed_native(public.trail_mixed_recoveries)'::regprocedure;
 body text:=pg_get_functiondef(owner_oid);
 source text:=$old$public.roam_request_recorded(l.id,z.receipt)
 AND z.receipt @> jsonb_build_object('requestId',l.id,'party',cardinality(l.people))
 AND ((j.state='queued' AND j.receipt IS NULL) OR (j.state='submitted' AND j.receipt IS NOT DISTINCT FROM z.receipt))$old$;
 target text:=$new$z.receipt->>'actionKey' IS NOT NULL$new$;
BEGIN
 IF NOT EXISTS(SELECT FROM public.feature_flags WHERE flag='shared_moments_enabled' AND enabled IS FALSE FOR SHARE)
 THEN RAISE EXCEPTION 'Pause the Roam owner before rollback'; END IF;
 LOCK TABLE public.roam_core_jobs, public.trail_mixed_recoveries IN SHARE MODE;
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
 -- The worker takes every pair again until it is completed. Its last lease stays on the row (4283).
    OR EXISTS(SELECT FROM public.trail_mixed_recoveries WHERE status<>'completed')
 THEN RAISE EXCEPTION 'Drain dispatch and resolve outstanding Roam requests before rolling back 4332'; END IF;
 IF length(body)-length(replace(body,source,''))<>length(source) THEN
  RAISE EXCEPTION 'Unexpected trail_mixed_native definition';
 END IF;
 EXECUTE replace(body,source,target);
 IF (SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') FROM pg_proc WHERE oid=owner_oid)
    IS DISTINCT FROM '7fcf757964b54fb02d269af62fd31efffdb15ef032e93fe956bc6ebb8a259eec' THEN RAISE EXCEPTION 'Could not restore trail_mixed_native'; END IF;
END $patch$;
DELETE FROM public.schema_migration_ledger WHERE filename='4332_trail_mixed_admission.sql';
COMMIT;
