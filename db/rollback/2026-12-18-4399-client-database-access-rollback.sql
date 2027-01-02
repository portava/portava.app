-- Rollback for 4399_client_database_access.sql.
--
-- It does NOT give client rights back. The app uses none beside those 4399 keeps, and rolling the
-- API back to the version before 4399 needs none either: it has always used the service role. So
-- this file only forgets the receipt, which lets the runner install 4399 again, and it refuses to
-- finish if a table it closed is open again. The rule on files stays too.
--
-- If a client does need something back, grant exactly that in a new migration, with a policy that
-- ties the row to the person, for example:
--   GRANT SELECT (id, title) ON public.events TO authenticated;
--   CREATE POLICY events_client_scope ON public.events AS RESTRICTIVE FOR SELECT
--     TO anon, authenticated USING (...);
-- and name it in src/test/db/clientAccessList.ts. Do not restore the old table-wide rights.
BEGIN;
SET LOCAL lock_timeout='3s';
DO $rollback$
DECLARE bad text;
BEGIN
 SELECT string_agg(format('%s on %s',r,c.relname),', ' ORDER BY c.relname,r) INTO bad
 FROM pg_class c CROSS JOIN unnest(ARRAY['anon','authenticated']) r
 WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r','p','v','m','f')
   AND (has_any_column_privilege(r,c.oid,'INSERT,UPDATE,REFERENCES') OR has_table_privilege(r,c.oid,'DELETE,TRUNCATE,TRIGGER')
     OR (has_any_column_privilege(r,c.oid,'SELECT') AND (r='anon' OR c.relname NOT IN ('trips','trip_members','profiles',
       'user_follows','circles','rent_buddy_fee_rules','rent_buddy_packages'))))
   AND NOT EXISTS(SELECT FROM pg_depend d WHERE d.classid='pg_class'::regclass AND d.objid=c.oid AND d.deptype='e')
   AND c.relname<>'site_waitlist';
 IF bad IS NOT NULL THEN
   RAISE EXCEPTION 'ROLLBACK REFUSED (4399): clients have rights again: %. Run 4399 again first',bad;
 END IF;
 IF to_regclass('public.schema_migration_ledger') IS NOT NULL THEN
   DELETE FROM public.schema_migration_ledger WHERE filename='4399_client_database_access.sql';
 END IF;
 RAISE WARNING '4399 rolled back its receipt only. The tables stay closed to clients.';
END $rollback$;
COMMIT;
