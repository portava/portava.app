-- Stop callers, confirm this signature was absent before 4377, then
-- SET rumazi.memory_callers_paused = 'on' in the rollback session.
-- A skipped installation or different definition requires manual review.
BEGIN;
SET LOCAL search_path = pg_catalog;
SET LOCAL lock_timeout = '2s';
DO $guard$
BEGIN
  IF current_setting('rumazi.memory_callers_paused', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'Pause memory callers before rolling back 4377';
  END IF;
  IF NOT EXISTS (
    SELECT FROM pg_proc p
    WHERE p.oid = to_regprocedure('public.memory_public_feed_scoped(uuid,integer,timestamptz,uuid,uuid,text,text)')
      AND p.proowner = 'postgres'::regrole
      AND encode(sha256(convert_to(pg_get_functiondef(p.oid),'UTF8')), 'hex')
          = '63809505394006cb2dceabbdb19668ffec63d34b69939f9ff88d80e19c128a30'
      AND p.proacl IS NOT NULL
      AND has_function_privilege('service_role', p.oid, 'EXECUTE')
      AND NOT EXISTS (
        SELECT FROM aclexplode(p.proacl) a
        WHERE a.grantee NOT IN (p.proowner, 'service_role'::regrole) OR a.is_grantable
      )
  ) THEN
    RAISE EXCEPTION 'Missing or changed function for 4377';
  END IF;
  DELETE FROM public.schema_migration_ledger
    WHERE filename = '4377_memory_public_feed_scoped.sql'
      AND checksum = 'd07ba936f14f899fb25d8f76d4afc3c62821d28cc83331e0e473f17f2298a282';
  IF NOT FOUND THEN RAISE EXCEPTION 'Missing or changed receipt for 4377'; END IF;
END
$guard$;
DROP FUNCTION public.memory_public_feed_scoped(uuid,integer,timestamptz,uuid,uuid,text,text) RESTRICT;
COMMIT;
