-- Rollback of artifacts/api-server/src/migrations/4486_trip_removal_like_leaving.sql.
--
-- The server may run on. The faults come back with this: whoever is removed from a trip stays awaited at an open meeting
-- point and stays in their subgroup. What 4486 cleared is not brought back: it was about people who are not on the trip.
-- It refuses when the function is not the text of 4486: a later migration changed it, undo that one first.
-- Afterwards 4486 can be applied again.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
DECLARE installed text := (SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure('public.trip_removal_like_leaving()'));
BEGIN
  IF installed IS NULL THEN RAISE EXCEPTION '4486 is not installed'; END IF;
  IF installed<>'11c03f3aaffe2866aa0ba4f92b8a5990' THEN
    RAISE EXCEPTION 'trip_removal_like_leaving is not the text of 4486 (found %): undo what changed it later first',installed;
  END IF;
END
$guard$;
DROP TRIGGER trip_removal_like_leaving ON public.trip_members;
DROP TRIGGER trip_removal_like_leaving_status ON public.trip_members;
DROP FUNCTION public.trip_removal_like_leaving();
DO $receipt$
BEGIN
  IF to_regclass('public.schema_migration_ledger') IS NOT NULL THEN
    DELETE FROM public.schema_migration_ledger WHERE filename='4486_trip_removal_like_leaving.sql';
  END IF;
END
$receipt$;
COMMIT;
