-- PROPOSAL for review. Not a migration: whoever takes it assigns the number and adds the ledger
-- entry. It has never run against a database.
--
-- A "Trip Members Only" gem shows its exact place on a trip where the gem's submitter put it in the plan themself
-- (HiddenGemPrivacyGuard.resolveGemCoords): creator_id, source_type and source_id of the plan item are the proof. The
-- server writes creator_id from the token and changes none of them afterwards. A signed-in client that writes to the
-- table directly may: plan_items_update (2337) has no WITH CHECK, and the guard of 3727 lets an item's creator give it
-- to somebody else. So a traveler could add a gem to their own trip and make its submitter the creator, or, as the
-- trip's owner, point the submitter's own item at the gem.
--
-- This refuses a client session (auth.uid() is set) that changes one of these columns. The server has none and is not
-- affected. Migration 4399 takes the table away from client sessions altogether and makes this unnecessary.
-- Rows changed before it cannot be told apart.
BEGIN;
SET LOCAL lock_timeout = '3s';
CREATE FUNCTION public.trip_plan_item_origin_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF auth.uid() IS NOT NULL AND (
    NEW.creator_id IS DISTINCT FROM OLD.creator_id
    OR NEW.source_type IS DISTINCT FROM OLD.source_type
    OR NEW.source_id IS DISTINCT FROM OLD.source_id
    OR NEW.trip_id IS DISTINCT FROM OLD.trip_id
  ) THEN
    RAISE EXCEPTION 'the origin of a plan item cannot be changed' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.trip_plan_item_origin_guard() FROM PUBLIC;
CREATE TRIGGER trip_plan_item_origin_guard BEFORE UPDATE ON public.trip_plan_items
  FOR EACH ROW EXECUTE FUNCTION public.trip_plan_item_origin_guard();
COMMIT;
