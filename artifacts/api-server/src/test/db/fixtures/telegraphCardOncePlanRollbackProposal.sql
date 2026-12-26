-- PROPOSAL for review. Undoes telegraphCardOncePlanProposal.sql and nothing else. No plan changes.
-- One card can then reach two trips again if two devices act at the same moment. To return, apply the proposal again.
BEGIN;
SET LOCAL lock_timeout = '3s';
DROP TRIGGER check_telegraph_plan_suggestion ON public.trip_plan_items;
DROP FUNCTION public.check_telegraph_plan_suggestion();
DROP INDEX public.trip_plan_items_telegraph_card_once;
COMMIT;
