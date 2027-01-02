BEGIN;
-- 4391 changed roam_admission_command after this file. While it is there, 4348 cannot be installed again.
DO $order$ BEGIN
 IF to_regprocedure('public.roam_apply_block_endings(public.roam_trip_links)') IS NOT NULL THEN RAISE EXCEPTION 'Roll back 4391 before 4348'; END IF;
END $order$;
-- Drain dispatch and admission first. Preserve the historical dispatch key,
-- receipts, pending requests, approvals and current worker leases in place.
DO $patch$
DECLARE owner_oid oid:='public.roam_admission_command(uuid,uuid,uuid,jsonb)'::regprocedure;
 body text:=pg_get_functiondef(owner_oid);
 source text:=$guard$    IF public.trail_host_admission_current(entry) IS DISTINCT FROM true THEN RETURN '{"error":"party_review_required"}'; END IF;
    IF clock_timestamp()>=least(due,entry.deadline) THEN RETURN '{"error":"party_review_required"}'; END IF;
    answer:=CASE WHEN op='offer' THEN 'held' ELSE 'approved' END;$guard$;
 target text:=$old$    answer:=CASE WHEN op='offer' THEN 'held' ELSE 'approved' END;$old$;
BEGIN
 IF NOT EXISTS (SELECT FROM public.feature_flags WHERE flag='shared_moments_enabled' AND enabled IS FALSE FOR SHARE)
   THEN RAISE EXCEPTION 'Pause the Roam owner before reversing 4348'; END IF;
 IF length(body)-length(replace(body,source,''))<>length(source)
   THEN RAISE EXCEPTION 'Unexpected Roam admission owner after 4348'; END IF;
 EXECUTE replace(body,source,target);
END $patch$;
DROP FUNCTION public.trail_host_admission_current(public.roam_parties);
DROP TRIGGER trail_save_dispatch_claim ON public.trail_mixed_recoveries;
DROP FUNCTION public.trail_save_dispatch_claim();
DELETE FROM public.schema_migration_ledger WHERE filename='4348_trail_host_admission.sql';
COMMIT;
