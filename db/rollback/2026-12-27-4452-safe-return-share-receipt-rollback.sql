-- Undoes 4452_safe_return_share_receipt.sql. Run it before the rollback of 4451.
-- Shares, their state and their events stay, and with them the receipts. The server sees that 4452 is gone and stops
-- offering receipts to the phone, which then starts a share without one, as before. A phone with a request that is
-- still open hears that it is unconfirmed until 4452 is applied again; that never starts a second share.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure('public.safe_return_start_live_share(uuid,uuid,uuid,integer,uuid,uuid,boolean)'))
     IS DISTINCT FROM '5c10d04bdf490aafc53c6d2f927e23bc' THEN
    RAISE EXCEPTION 'safe_return_start_live_share is not the 4452 one';
  END IF;
END
$guard$;
DROP FUNCTION public.safe_return_start_live_share(uuid,uuid,uuid,integer,uuid,uuid,boolean);
DROP INDEX public.sre_live_share_start_request;
DELETE FROM public.schema_migration_ledger WHERE filename='4452_safe_return_share_receipt.sql';
NOTIFY pgrst,'reload schema';
COMMIT;
