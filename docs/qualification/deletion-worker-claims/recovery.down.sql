-- Quiesce all writers and reconciliation jobs first. Down before 4365.
BEGIN;
LOCK TABLE public.user_deletion_requests IN ACCESS EXCLUSIVE MODE;
DO $rollback$
BEGIN
  IF EXISTS (SELECT FROM public.user_deletion_requests WHERE status IN ('executing','failed')
               OR execution_token IS NOT NULL OR auth_check_after IS NOT NULL) THEN
    RAISE EXCEPTION 'Reconcile outstanding deletion claims before rollback';
  END IF;
END
$rollback$;
DROP FUNCTION public.account_deletion_auth_checkpoint(text,uuid,uuid,timestamptz,timestamptz,uuid,text,text,jsonb,jsonb,timestamptz);
DROP FUNCTION public.account_deletion_auth_due(text,text);
ALTER TABLE public.user_deletion_requests DROP COLUMN auth_check_after;
COMMIT;
