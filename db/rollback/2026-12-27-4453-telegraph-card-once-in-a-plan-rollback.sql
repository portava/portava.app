-- Undoes 4453_telegraph_card_once_in_a_plan.sql and nothing else. No plan changes.
-- One card can then reach two trips again if two devices act at the same moment, and a card that was switched off
-- between the server's look and its insert can still become a plan item. It loses nothing. To return, apply 4453 again.
-- 4454 does not need 4453: the two can be rolled back in any order.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure('public.check_telegraph_plan_suggestion()'))
     IS DISTINCT FROM 'aebaa153589f8b7f2a6a78d4f9c6cbae' THEN
    RAISE EXCEPTION 'check_telegraph_plan_suggestion is not the 4453 one';
  END IF;
END
$guard$;
DROP TRIGGER check_telegraph_plan_suggestion ON public.trip_plan_items;
DROP FUNCTION public.check_telegraph_plan_suggestion();
DROP INDEX public.trip_plan_items_telegraph_card_once;
DELETE FROM public.schema_migration_ledger WHERE filename='4453_telegraph_card_once_in_a_plan.sql';
COMMIT;
