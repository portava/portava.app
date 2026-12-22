-- Drain capacity updates before rolling back 4359.
-- Removes only the trigger and its function. Retains every row: offers already withdrawn
-- stay withdrawn (their holders keep their queue places); nothing is re-offered.
-- After it, a capacity cut again leaves every live offer standing.
BEGIN;
DROP TRIGGER event_capacity_offers ON public.events;
DROP FUNCTION public.event_withdraw_excess_offers();
DELETE FROM public.schema_migration_ledger WHERE filename='4359_event_capacity_cut_offers.sql';
COMMIT;
