-- Stop writers before SET rumazi.group_call_writers_paused = 'on'.
-- Retain history, schema and migration receipt. Use the paired resume
-- script before restarting workers. Do not replay the original migration.
BEGIN;
SET LOCAL search_path = pg_catalog;
SET LOCAL lock_timeout = '2s';
DO $guard$
BEGIN
  IF current_setting('rumazi.group_call_writers_paused',true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'Pause writers before changing 4339';
  END IF;
  LOCK TABLE public.call_sessions, public.call_participants IN SHARE MODE NOWAIT;
  IF EXISTS (SELECT FROM public.call_sessions
             WHERE call_type='group_voice' AND status IN ('active','ringing')) THEN
    RAISE EXCEPTION 'Drain live group rooms before changing 4339';
  END IF;
  IF NOT EXISTS (SELECT FROM public.schema_migration_ledger
    WHERE filename='4339_group_call_presence.sql'
      AND checksum='409837766a81fcf5f7917531ebe30c0b82030511b6040c398b3fd91c0ef1ce78') THEN
    RAISE EXCEPTION 'Missing or changed receipt for 4339';
  END IF;
  IF EXISTS (
    SELECT FROM (VALUES
      ('public.admit_group_call(uuid,uuid,uuid,text,text,text,uuid,boolean)', 'd7fbfd10cc4312e21b3f66dc02e6c2e6ca01b3d015766ecfcc9ecef924dbeb07'),
      ('public.end_empty_group_call(uuid,timestamptz)', '2f6958b35e71bf04a4b063bbb3e0f90f9cd643ac97dd975ea705c4ceb1edc61c')
    ) expected(signature, digest)
    LEFT JOIN pg_proc p ON p.oid=to_regprocedure(expected.signature)
    WHERE p.proowner IS DISTINCT FROM 'postgres'::regrole OR p.proacl IS NULL
      OR encode(sha256(convert_to(pg_get_functiondef(p.oid),'UTF8')), 'hex') IS DISTINCT FROM expected.digest
      OR EXISTS (SELECT FROM aclexplode(p.proacl) a
        WHERE a.grantee NOT IN (p.proowner, 'service_role'::regrole) OR a.is_grantable)
  ) THEN RAISE EXCEPTION 'Unexpected function or permissions for 4339'; END IF;
END
$guard$;
REVOKE EXECUTE ON FUNCTION public.admit_group_call(uuid,uuid,uuid,text,text,text,uuid,boolean),
  public.end_empty_group_call(uuid,timestamptz) FROM service_role;
DO $verify$
BEGIN
  IF EXISTS (SELECT FROM (VALUES
      ('public.admit_group_call(uuid,uuid,uuid,text,text,text,uuid,boolean)'),
      ('public.end_empty_group_call(uuid,timestamptz)')
    ) expected(signature)
    WHERE has_function_privilege('service_role',signature,'EXECUTE') IS DISTINCT FROM false) THEN
    RAISE EXCEPTION 'Unexpected service access for 4339';
  END IF;
END
$verify$;
COMMIT;
