-- Undo 4392. Undo 4393 first: it keeps its decisions under 4392's rules. Deploy the API without the Finance command first: until then a run of it answers 503 and changes nothing.
-- Refused once Finance has settled anything, because the decisions are the only record of who settled it and why.
-- The list of Finance operators goes with it. Keep a copy if it must be put back.
BEGIN;
SET LOCAL lock_timeout='3s';
LOCK TABLE public.rab_refund_reconciliations,public.rent_buddy_payment_refunds IN ACCESS EXCLUSIVE MODE;
DO $rollback$
BEGIN
 IF EXISTS(SELECT FROM public.rab_refund_reconciliations) THEN RAISE EXCEPTION 'ROLLBACK REFUSED (4392): a Finance decision is on record.'; END IF;
 IF to_regclass('public.rab_finance_decisions') IS NOT NULL THEN
  RAISE EXCEPTION 'ROLLBACK REFUSED (4392): 4393 depends on the Finance journal. Roll it back first.';
 END IF;
 IF to_regclass('public.schema_migration_ledger') IS NOT NULL THEN
  DELETE FROM public.schema_migration_ledger WHERE filename='4392_rab_refund_reconciliation.sql';
 END IF;
END $rollback$;
DROP TRIGGER rbprf_success_guard ON public.rent_buddy_payment_refunds;
DROP FUNCTION public.rab_reconcile_refund(uuid,uuid,text,timestamptz,jsonb,jsonb),public.rab_refund_in_flight(timestamptz),public.rab_refund_success_guard();
ALTER TABLE public.rent_buddy_payment_refunds DROP COLUMN first_sent_at;
DROP TABLE public.rab_refund_reconciliations,public.rab_finance_operators;
DROP FUNCTION public.rab_finance_record_append_only(),public.rab_finance_operator(uuid);
-- As 4219 left it.
CREATE OR REPLACE FUNCTION public.rab_rescue_finance_state(b public.rent_buddy_bookings)
RETURNS text LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT CASE
    WHEN EXISTS(SELECT FROM public.rent_buddy_booking_payments WHERE booking_id=b.id AND state IN ('disputed','reversed')) THEN 'payment_review'
    WHEN EXISTS(SELECT FROM public.rent_buddy_booking_payments p JOIN public.rent_buddy_payment_refunds r ON r.booking_payment_id=p.id
      WHERE p.booking_id=b.id AND p.state<>'refunded' AND r.state IN ('requested','pending','succeeded')) THEN 'requested'
    WHEN EXISTS(SELECT FROM public.rent_buddy_booking_payments WHERE booking_id=b.id AND
      (provider_cancel_owed OR state NOT IN ('canceled','failed','refunded'))) THEN 'reconcile'
    WHEN EXISTS(SELECT FROM public.rent_buddy_booking_payments WHERE booking_id=b.id AND state='refunded') THEN 'refunded'
    WHEN b.cash_balance_confirmed_by_buddy OR b.cash_balance_confirmed_by_traveler OR EXISTS(SELECT FROM public.rab_cash_reports WHERE booking_id=b.id) THEN 'cash_review'
    ELSE 'released' END
$$;
-- As 4204 left it.
CREATE OR REPLACE FUNCTION public.rab_check_replacement_finance() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF NEW.rab_supersedes IS NOT NULL AND EXISTS (
    SELECT FROM public.rent_buddy_bookings b WHERE b.rab_request_id=NEW.rab_request_id AND
      (b.cash_balance_confirmed_by_buddy OR b.cash_balance_confirmed_by_traveler OR EXISTS(
        SELECT FROM public.rent_buddy_booking_payments p WHERE p.booking_id=b.id
        AND p.state NOT IN ('failed','canceled','refunded','reversed'))))
    THEN RAISE EXCEPTION 'prior_payment_reconciliation_required'; END IF;
  RETURN NEW;
END;
$$;
COMMIT;
