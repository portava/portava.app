-- Drain writers and restore the protocol 2 application together. No count
-- is reset. An active or unresolved receipt requires operator reconciliation.
BEGIN;
SET LOCAL lock_timeout = '3s';
LOCK TABLE public.user_deletion_requests IN SHARE ROW EXCLUSIVE MODE;
DO $rollback$
BEGIN
  IF EXISTS (SELECT 1 FROM public.user_deletion_requests WHERE status='executing'
       OR (status='failed' AND (deleted_counts<>'{}'::jsonb OR tombstoned_counts<>'{}'::jsonb))) THEN
    RAISE EXCEPTION '4376 rollback requires reconciliation of incomplete receipts';
  END IF;
  IF public.account_deletion_terminal_ready(3) IS DISTINCT FROM true THEN
    RAISE EXCEPTION '4376 rollback requires the full media progress contract';
  END IF;
END;$rollback$;
CREATE OR REPLACE FUNCTION public.account_deletion_terminal_ready(p_protocol integer)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $fn$
  SELECT p_protocol=2 AND public.account_deletion_terminal_ready()
    AND to_regprocedure('public.account_deletion_totals(jsonb,jsonb)') IS NOT NULL
    AND to_regprocedure('public.finish_account_deletion_attempt(uuid,uuid,boolean)') IS NOT NULL
    AND to_regprocedure('public.finish_account_deletion_attempt(uuid,uuid,boolean,uuid,uuid,jsonb,jsonb,text,text)') IS NOT NULL
    AND position('public.account_deletion_totals(request.deleted_counts,p_deleted)' IN pg_get_functiondef(
      to_regprocedure('public.prepare_account_auth_deletion(uuid,uuid,uuid,uuid,jsonb,jsonb,text,text)')))>0
    AND position('public.account_deletion_totals(request.tombstoned_counts,p_tombstoned)' IN pg_get_functiondef(
      to_regprocedure('public.prepare_account_auth_deletion(uuid,uuid,uuid,uuid,jsonb,jsonb,text,text)')))>0;
$fn$;

DROP FUNCTION public.remove_account_media_asset(uuid,jsonb,uuid,uuid,uuid,uuid,text,text),
  public.erase_media_events_for_actor(uuid,integer,uuid,uuid,uuid,uuid,text,text),
  public.lock_account_media_claim(uuid,uuid,uuid,uuid,uuid,text,text);
DELETE FROM public.schema_migration_ledger WHERE filename='4376_account_media_progress.sql';
COMMIT;
