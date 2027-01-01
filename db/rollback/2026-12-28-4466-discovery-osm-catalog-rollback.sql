-- Rollback of artifacts/api-server/src/migrations/4466_discovery_osm_catalog.sql.
--
-- The server and the function discovery-photon may run on. The function then reads the public map for every search, which
-- takes longer, and keeps nothing. The table is a cache of public map data without anything about a person; what was in it
-- comes back on its own after 4466 is applied again. It refuses when the function in the database is no longer the text of
-- 4466: a later migration changed it, undo that one first. It also works where the objects exist without a receipt.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
DECLARE installed text;
BEGIN
  SELECT string_agg(md5(prosrc),',') INTO installed FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname='store_discovery_osm_tiles';
  IF installed IS NULL THEN RAISE EXCEPTION 'ROLLBACK REFUSED (4466): it is not installed'; END IF;
  IF installed<>'844730edf19a0836d12f4f43a192c4a3' THEN
    RAISE EXCEPTION 'ROLLBACK REFUSED (4466): store_discovery_osm_tiles is not the text of 4466 (found %)',installed;
  END IF;
END
$guard$;
DROP FUNCTION public.store_discovery_osm_tiles(jsonb);
DROP TABLE public.discovery_osm_catalog;
DO $receipt$
BEGIN
  IF to_regclass('public.schema_migration_ledger') IS NOT NULL THEN
    DELETE FROM public.schema_migration_ledger WHERE filename='4466_discovery_osm_catalog.sql';
  END IF;
END
$receipt$;
NOTIFY pgrst, 'reload schema';
COMMIT;
