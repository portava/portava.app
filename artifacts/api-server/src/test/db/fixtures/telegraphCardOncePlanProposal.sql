-- PROPOSAL for review (D43-1). Not a migration: Codex assigns the number and adds the ledger entry.
-- Loaded only into disposable databases by telegraphCardOnce.db.test.ts.
--
-- trip_plan_items_source_uniq (2420) keeps one active item per trip and source. A chat suggestion outside a trip
-- conversation can go to any trip, so two devices can put one card into two trips. One active item per card, in any trip.
-- Only routes/telegraphChat.ts writes source_type 'telegraph', with the suggestion's id. Other sources are not covered.
-- A removed item frees its card, as it does in 2420.
--
-- It stops, and changes nothing, if a card is already in two trips. Those plans belong to travelers: show the count to
-- the owner, delete nothing. The index is built under a lock that holds plan writes for its duration, so run it paused
-- or in a quiet window. The route already answers for the index name, before and after it exists.
BEGIN;
SET LOCAL lock_timeout = '3s';
LOCK TABLE public.trip_plan_items IN SHARE ROW EXCLUSIVE MODE;
DO $guard$
DECLARE
  twice bigint;
BEGIN
  SELECT count(*) INTO twice FROM (SELECT FROM public.trip_plan_items
    WHERE source_type='telegraph' AND source_id IS NOT NULL AND removed_at IS NULL GROUP BY source_id HAVING count(*)>1) cards;
  IF twice>0 THEN
    RAISE EXCEPTION '% suggestions are already in more than one plan. Look at them before installing this',twice;
  END IF;
END
$guard$;
CREATE UNIQUE INDEX trip_plan_items_telegraph_card_once ON public.trip_plan_items (source_id)
  WHERE source_type='telegraph' AND source_id IS NOT NULL AND removed_at IS NULL;
COMMIT;
