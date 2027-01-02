BEGIN;
-- 4428 has to run again after 4330 returns: a request closed without these triggers ends nothing.
DO $order$ BEGIN
 IF EXISTS(SELECT FROM public.schema_migration_ledger WHERE filename='4428_roam_retirement_reconciliation.sql') THEN RAISE EXCEPTION 'Roll back 4428 before 4330'; END IF;
END $order$;
-- Stop new dispatch, drain coordinators and pause the public owner first.
-- Reverting the read filter or the partial index would restore stale authority
-- and collide with a fresh review of the same outing. Leave both in place.
DO $pause$
BEGIN
 IF NOT EXISTS (SELECT FROM public.feature_flags WHERE flag='shared_moments_enabled' AND enabled IS FALSE FOR SHARE)
 THEN RAISE EXCEPTION 'Pause the Roam owner before rollback'; END IF;
END $pause$;
DO $coordinator$
DECLARE
  owner_oid oid:='public.roam_coordinate(uuid,uuid,text,jsonb)'::regprocedure;
  body text:=pg_get_functiondef(owner_oid);
  protection text:=$guard$IF op IN ('proposal','delegate','reserve') AND NOT public.roam_review_open(l,o) THEN
  RETURN '{"error":"review_selection_again"}';
 END IF;
 $guard$;
BEGIN
  EXECUTE replace(body,protection,'');
  IF (SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') FROM pg_proc WHERE oid=owner_oid)
      IS DISTINCT FROM '06971ea894c434ae6991b7971012656b61e6203feb2622dc1f991b750f0eb253' THEN
    RAISE EXCEPTION '4330 could not restore the verified 4323 coordinator';
  END IF;
END $coordinator$;
DROP TRIGGER roam_retire_arrived_alternates ON public.roam_occurrences;
DROP TRIGGER roam_retire_alternates ON public.roam_parties;
DROP FUNCTION public.roam_release_review_authority();
DROP FUNCTION public.roam_retire_competing_reviews(uuid,uuid,uuid);
-- Keep writers paused until the migration has been reapplied and verified.
DELETE FROM public.schema_migration_ledger WHERE filename='4330_roam_trip_replacement_consent.sql';
COMMIT;
