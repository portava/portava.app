-- Undo 4392. Undo 4393 first: it keeps its decisions under 4392's rules. Deploy the API without the Finance command first: until then a run of it answers 503 and changes nothing.
-- Refused once Finance has settled anything, because the decisions are the only record of who settled it and why.
-- The list of Finance operators goes with it. Keep a copy if it must be put back.
BEGIN;
SET LOCAL lock_timeout='3s';
LOCK TABLE public.rab_refund_reconciliations,public.rent_buddy_payment_refunds IN ACCESS EXCLUSIVE MODE;
DO $rollback$
BEGIN
 IF EXISTS(SELECT FROM public.rab_refund_reconciliations) THEN RAISE EXCEPTION 'ROLLBACK REFUSED (4392): a Finance decision is on record.'; END IF;
 IF to_regclass('public.schema_migration_ledger') IS NOT NULL THEN
  DELETE FROM public.schema_migration_ledger WHERE filename='4392_rab_refund_reconciliation.sql';
 END IF;
END $rollback$;
DROP TRIGGER rbprf_success_guard ON public.rent_buddy_payment_refunds;
DROP FUNCTION public.rab_reconcile_refund(uuid,uuid,text,timestamptz,jsonb,jsonb),public.rab_refund_in_flight(timestamptz),public.rab_refund_success_guard();
ALTER TABLE public.rent_buddy_payment_refunds DROP COLUMN first_sent_at;
DROP TABLE public.rab_refund_reconciliations,public.rab_finance_operators;
DROP FUNCTION public.rab_finance_record_append_only(),public.rab_finance_operator(uuid);
COMMIT;
