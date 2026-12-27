-- Undoes 4451_safe_return_one_share_per_contact.sql and nothing else. Run the rollback of 4452 first.
-- Shares it ended stay ended, and their events stay. Afterwards a second share to a contact stands beside the
-- first again, and only the server's own second look protects a share started while the session closes.
-- It loses nothing. To restore, apply 4451 before 4452.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $order$ BEGIN
  IF to_regprocedure('public.safe_return_start_live_share(uuid,uuid,uuid,integer,uuid,uuid,boolean)') IS NOT NULL THEN
    RAISE EXCEPTION 'Roll back 4452 before 4451';
  END IF;
END $order$;
DO $guard$
BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure('public.start_safe_return_share()'))
     IS DISTINCT FROM 'e578e2f46a5a39d95eb18446cfe5a37d' THEN
    RAISE EXCEPTION 'start_safe_return_share is not the 4451 one';
  END IF;
END
$guard$;
DROP TRIGGER start_safe_return_share ON public.safe_return_live_shares;
DROP FUNCTION public.start_safe_return_share();
DELETE FROM public.schema_migration_ledger WHERE filename='4451_safe_return_one_share_per_contact.sql';
COMMIT;
