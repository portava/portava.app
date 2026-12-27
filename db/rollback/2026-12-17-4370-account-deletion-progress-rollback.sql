-- Drain writers. Never downgrade an interrupted receipt to a writer that
-- would replace the counters on retry. Completed evidence stays in place.
BEGIN;
-- 4376 and 4378 add to these counters.
DO $order$ BEGIN
 IF to_regprocedure('public.erase_account_post(uuid,uuid,uuid,uuid,uuid,uuid,text,text)') IS NOT NULL THEN RAISE EXCEPTION 'Roll back 4378 before 4370'; END IF;
 IF to_regprocedure('public.remove_account_media_asset(uuid,jsonb,uuid,uuid,uuid,uuid,text,text)') IS NOT NULL THEN RAISE EXCEPTION 'Roll back 4376 before 4370'; END IF;
END $order$;
SET LOCAL lock_timeout = '3s';
LOCK TABLE public.user_deletion_requests IN SHARE ROW EXCLUSIVE MODE;
DO $rollback$
DECLARE body text;
  original text := 'deleted_counts=p_deleted,tombstoned_counts=p_tombstoned';
  revised text := 'deleted_counts=public.account_deletion_totals(request.deleted_counts,p_deleted),tombstoned_counts=public.account_deletion_totals(request.tombstoned_counts,p_tombstoned)';
BEGIN
  IF EXISTS (SELECT 1 FROM public.user_deletion_requests WHERE status='executing'
       OR (status='failed' AND (deleted_counts<>'{}'::jsonb OR tombstoned_counts<>'{}'::jsonb))) THEN
    RAISE EXCEPTION '4370 rollback requires reconciliation of incomplete receipts';
  END IF;
  body := pg_get_functiondef('public.prepare_account_auth_deletion(uuid,uuid,uuid,uuid,jsonb,jsonb,text,text)'::regprocedure);
  IF position(revised IN body)=0 THEN RAISE EXCEPTION '4370 dispatch receipt changed'; END IF;
  EXECUTE replace(body,revised,original);
END;$rollback$;
DROP FUNCTION public.account_deletion_terminal_ready(integer);
DROP FUNCTION public.finish_account_deletion_attempt(uuid,uuid,boolean,uuid,uuid,jsonb,jsonb,text,text);
DROP FUNCTION public.account_deletion_totals(jsonb,jsonb);
DELETE FROM public.schema_migration_ledger WHERE filename='4370_account_deletion_progress.sql';
COMMIT;
