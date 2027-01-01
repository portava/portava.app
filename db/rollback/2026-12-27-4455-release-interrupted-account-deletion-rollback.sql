-- Undoes 4455_release_interrupted_account_deletion.sql and nothing else. Released rows stay `failed`, which the
-- existing claim owner accepts, and their audit rows stay. An interrupted deletion then waits again with no way on.
-- Dropping the column loses the unknown marker, so refuse while one is set unless it has been recorded elsewhere first.
BEGIN;
SET LOCAL lock_timeout = '3s';
LOCK TABLE public.user_deletion_requests IN ACCESS EXCLUSIVE MODE;
DO $check$
BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure('public.release_interrupted_account_deletion(uuid,uuid,uuid,text)'))
     IS DISTINCT FROM '083351c648198a5262394908dec813a5' THEN
    RAISE EXCEPTION 'release_interrupted_account_deletion is not the 4455 one';
  END IF;
  IF EXISTS(SELECT 1 FROM public.user_deletion_requests WHERE earlier_counts_unknown) THEN
    RAISE EXCEPTION 'receipts with unknown earlier counts exist; record them before removing the marker';
  END IF;
END;$check$;
DROP TRIGGER mark_unknown_deletion_counts ON public.user_deletion_requests;
DROP FUNCTION public.mark_unknown_deletion_counts();
DROP FUNCTION public.release_interrupted_account_deletion(uuid,uuid,uuid,text);
ALTER TABLE public.user_deletion_requests DROP COLUMN earlier_counts_unknown;
DELETE FROM public.schema_migration_ledger WHERE filename='4455_release_interrupted_account_deletion.sql';
NOTIFY pgrst, 'reload schema';
COMMIT;
