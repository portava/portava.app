-- Stop all four owners and drain pre-effect reservations before reverting.
-- Never restore the old worker over an uncertain or partially executed receipt.
BEGIN;
LOCK TABLE public.user_deletion_requests IN ACCESS EXCLUSIVE MODE;
DO $rollback$
BEGIN
  IF EXISTS (SELECT FROM public.user_deletion_requests WHERE status IN ('executing','failed')
               OR execution_token IS NOT NULL) THEN
    RAISE EXCEPTION 'Reconcile outstanding deletion claims before rollback';
  END IF;
END
$rollback$;
DROP FUNCTION public.account_deletion_transition(text,uuid,uuid,timestamptz,timestamptz,uuid,uuid);
COMMIT;
