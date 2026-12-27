-- Drain capacity updates before rolling back 4359.
-- Removes only the trigger and its function. Retains every row: offers already withdrawn
-- stay withdrawn (their holders keep their queue places); nothing is re-offered.
-- After it, a capacity cut again leaves every live offer standing.
BEGIN;
DO $order$
BEGIN
  IF to_regprocedure('public.event_claim_offer_withdrawal_pushes(uuid)') IS NOT NULL THEN
    RAISE EXCEPTION 'Roll back 4364 before 4359';
  END IF;
END $order$;
DROP TRIGGER event_capacity_offers ON public.events;
DROP FUNCTION public.event_withdraw_excess_offers();
DELETE FROM public.schema_migration_ledger WHERE filename='4359_event_capacity_cut_offers.sql';
COMMIT;
