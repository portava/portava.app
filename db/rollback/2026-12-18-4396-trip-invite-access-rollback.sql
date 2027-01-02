-- Rollback for 4396_trip_invite_access.sql.
--
-- It does NOT give back what 4396 took away. Nothing in the product used those rights, and giving
-- them back would let anyone read every open invite token and create trips in another person's
-- name. Rolling the API back to the version before 4396 needs none of them: it uses the service
-- role, as it always has. So this file only forgets the receipt, which lets the runner install
-- 4396 again, and it refuses to finish if the database is open.
--
-- It does NOT bring back the links 4396 cancelled either. Their tokens could have been read by anyone;
-- a trip owner makes a new link instead. The table's comment stays and records that they were
-- cancelled, so installing 4396 again leaves the links made since alone.
--
-- If a client ever does need one of these rights, write a migration that grants that one right
-- with a policy for it. Do not restore the old policies.
BEGIN;
SET LOCAL lock_timeout='3s';
DO $rollback$
BEGIN
 IF EXISTS(SELECT FROM unnest(ARRAY['anon','authenticated']) r WHERE
     has_any_column_privilege(r,'public.trip_invite_links','SELECT,INSERT,UPDATE')
     OR has_table_privilege(r,'public.trip_invite_links','DELETE,TRUNCATE'))
   OR EXISTS(SELECT FROM pg_policy WHERE polrelid='public.trips'::regclass AND polname='trips_insert_test') THEN
   RAISE EXCEPTION 'ROLLBACK REFUSED (4396): invite links or trips are open to clients. Run 4396 again first';
 END IF;
 IF to_regclass('public.schema_migration_ledger') IS NOT NULL THEN
   DELETE FROM public.schema_migration_ledger WHERE filename='4396_trip_invite_access.sql';
 END IF;
 RAISE WARNING '4396 rolled back its receipt only. Cancelled links stay cancelled, invite links stay closed to clients and trips_insert_test stays removed.';
END $rollback$;
COMMIT;
