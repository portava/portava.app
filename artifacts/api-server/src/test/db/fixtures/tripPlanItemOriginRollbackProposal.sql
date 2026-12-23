-- PROPOSAL for review. Takes back tripPlanItemOriginProposal.sql. It has never run against a database.
-- No row changes. Until 4399 a signed-in client may then again give its own plan item to another person directly.
BEGIN;
SET LOCAL lock_timeout = '3s';
DROP TRIGGER trip_plan_item_origin_guard ON public.trip_plan_items;
DROP FUNCTION public.trip_plan_item_origin_guard();
COMMIT;
