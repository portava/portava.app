BEGIN;
-- 4440 counts on this file to end the Roam approvals of somebody who leaves the trip.
DO $order$ BEGIN
 IF to_regprocedure('public.trip_apply_departure(uuid,uuid,timestamptz)') IS NOT NULL THEN RAISE EXCEPTION 'Roll back 4440 before 4343'; END IF;
END $order$;
-- Pause the owner and drain workers. Preserve audience checks, revocations,
-- private history and the revision column. No prior consent can be restored.
DO $pause$
DECLARE owner_oid oid:='public.roam_coordinate(uuid,uuid,text,jsonb)'::regprocedure;
 body text:=pg_get_functiondef(owner_oid);
 guard text:=$guard$IF l.roster_revision IS NOT NULL THEN
  scope_review:=encode(sha256(convert_to(scope_review||l.roster_revision::text,'UTF8')),'hex');
 END IF;
 $guard$;
BEGIN
 IF NOT EXISTS (SELECT FROM public.feature_flags WHERE flag='shared_moments_enabled' AND enabled IS FALSE FOR SHARE)
 THEN RAISE EXCEPTION 'Pause the Roam owner before rollback'; END IF;
 IF length(body)-length(replace(body,guard,''))<>length(guard)
 THEN RAISE EXCEPTION 'Unexpected Roam roster scope'; END IF;
 EXECUTE replace(body,guard,'');
 IF (SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') FROM pg_proc WHERE oid=owner_oid)
    NOT IN ('16c2d8eb8ed7586c3673ea7845f0fb9061fe2e79dfed2f93da5e2447739a99bf',
            '401ab5da1d7cd4a25397719bc8c5f7ba3bea56935fa2b21af268e6e3c13159a6')
 THEN RAISE EXCEPTION 'Could not restore the previous coordinator'; END IF;
END $pause$;
-- Reapply 4343 and verify before allowing new work.
-- Keep the planner and the installed protections in the same transaction.
DELETE FROM public.schema_migration_ledger WHERE filename='4343_roam_trip_access.sql';
COMMIT;
