-- Stop writers before SET rumazi.postcard_writers_paused = 'on'.
-- Retain history, schema and migration receipt. Use the paired resume
-- script before restarting workers. Do not replay the original migration.
BEGIN;
SET LOCAL search_path = pg_catalog;
SET LOCAL lock_timeout = '2s';
DO $guard$
BEGIN
  IF current_setting('rumazi.postcard_writers_paused',true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'Pause writers before changing 4338';
  END IF;
  LOCK TABLE public.postcard_shell_receipts IN SHARE MODE NOWAIT;
  IF NOT EXISTS (SELECT FROM public.schema_migration_ledger
    WHERE filename='4338_postcard_shell_receipts.sql'
      AND checksum='81d8c839669beac560101d8dada0b325e7446b5071a92f1a9ffcdeac94eba552') THEN
    RAISE EXCEPTION 'Missing or changed receipt for 4338';
  END IF;
  IF EXISTS (
    SELECT FROM (VALUES
      ('public.create_postcard_once(text,text,jsonb)', '4bd756c3f7962847de79187d25f1f8eb8849eaa431c0f2d53c3cbffd4815d97d')
    ) expected(signature, digest)
    LEFT JOIN pg_proc p ON p.oid=to_regprocedure(expected.signature)
    WHERE p.proowner IS DISTINCT FROM 'postgres'::regrole OR p.proacl IS NULL
      OR encode(sha256(convert_to(pg_get_functiondef(p.oid),'UTF8')), 'hex') IS DISTINCT FROM expected.digest
      OR EXISTS (SELECT FROM aclexplode(p.proacl) a
        WHERE a.grantee NOT IN (p.proowner, 'service_role'::regrole) OR a.is_grantable)
  ) THEN RAISE EXCEPTION 'Unexpected function or permissions for 4338'; END IF;
END
$guard$;
REVOKE EXECUTE ON FUNCTION public.create_postcard_once(text,text,jsonb) FROM service_role;
DO $verify$
BEGIN
  IF EXISTS (SELECT FROM (VALUES
      ('public.create_postcard_once(text,text,jsonb)')
    ) expected(signature)
    WHERE has_function_privilege('service_role',signature,'EXECUTE') IS DISTINCT FROM false) THEN
    RAISE EXCEPTION 'Unexpected service access for 4338';
  END IF;
END
$verify$;
COMMIT;
