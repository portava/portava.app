-- Stop callers, confirm this signature was absent before 4367, then
-- SET rumazi.memory_callers_paused = 'on' in the rollback session.
-- A skipped installation or different definition requires manual review.
BEGIN;
SET LOCAL search_path = pg_catalog;
SET LOCAL lock_timeout = '2s';
DO $guard$
BEGIN
  IF current_setting('rumazi.memory_callers_paused', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'Pause memory callers before rolling back 4367';
  END IF;
  IF NOT EXISTS (
    SELECT FROM pg_proc p
    WHERE p.oid = to_regprocedure('public.compass_commit_memory(uuid,timestamptz,jsonb,uuid,jsonb,integer)')
      AND p.proowner = 'postgres'::regrole
      AND encode(sha256(convert_to(pg_get_functiondef(p.oid),'UTF8')), 'hex')
          = 'a4c311e1cbf9da3a410932ab0ec3ac001bb80eb590728ed4313591a7ebac2e92'
      AND p.proacl IS NOT NULL
      AND has_function_privilege('service_role', p.oid, 'EXECUTE')
      AND NOT EXISTS (
        SELECT FROM aclexplode(p.proacl) a
        WHERE a.grantee NOT IN (p.proowner, 'service_role'::regrole) OR a.is_grantable
      )
  ) THEN
    RAISE EXCEPTION 'Missing or changed function for 4367';
  END IF;
  DELETE FROM public.schema_migration_ledger
    WHERE filename = '4367_compass_memory_commit.sql'
      AND checksum = 'a1ff711d53be01a45495d13a4e3b782f01bca7fb61ec1e9f6bb059bfe9f32d14';
  IF NOT FOUND THEN RAISE EXCEPTION 'Missing or changed receipt for 4367'; END IF;
END
$guard$;
DROP FUNCTION public.compass_commit_memory(uuid,timestamptz,jsonb,uuid,jsonb,integer) RESTRICT;
COMMIT;
