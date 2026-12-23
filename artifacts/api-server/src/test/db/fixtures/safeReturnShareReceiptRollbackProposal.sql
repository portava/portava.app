-- Drain receipt callers before rollback. Keep the existing events and grant states.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure('public.safe_return_start_live_share(uuid,uuid,uuid,integer,uuid,uuid,boolean)'))
     IS DISTINCT FROM 'ddd5056c5015596dde8ebc1654a4df31' THEN
    RAISE EXCEPTION 'Safe Return receipt command is not the proposed body';
  END IF;
END
$guard$;
DROP FUNCTION public.safe_return_start_live_share(uuid,uuid,uuid,integer,uuid,uuid,boolean);
DROP INDEX public.sre_live_share_start_request;
COMMIT;
