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
-- A route can read an enabled setting just before another phone switches it
-- off. Both direct writes and the trip command must authorize the same live
-- suggestion at insertion, retaining the locks until the plan is committed.
CREATE FUNCTION public.check_telegraph_plan_suggestion() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $guard$
DECLARE
  card public.telegraph_chat_suggestions;
  chat public.message_threads;
  allowed boolean;
BEGIN
  IF TG_OP='UPDATE' AND OLD.removed_at IS NULL AND
     (OLD.source_type, OLD.source_id, OLD.trip_id, OLD.creator_id) IS NOT DISTINCT FROM
     (NEW.source_type, NEW.source_id, NEW.trip_id, NEW.creator_id) THEN RETURN NEW; END IF;
  -- The trip source key is text. Alternative spellings cannot identify a
  -- second copy of a card whose actual primary key is a UUID.
  IF NEW.source_id IS NULL OR NEW.source_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RAISE EXCEPTION 'This suggestion is no longer available' USING ERRCODE='42501';
  END IF;
  SELECT * INTO card FROM public.telegraph_chat_suggestions
    WHERE id=NEW.source_id::uuid AND user_id=NEW.creator_id AND status='shown' FOR SHARE;
  SELECT * INTO chat FROM public.message_threads
    WHERE id=card.thread_id AND is_e2ee IS FALSE FOR SHARE;
  SELECT CASE chat.thread_type WHEN 'trip' THEN show_telegraph_trip
      WHEN 'circle' THEN show_telegraph_circle ELSE show_telegraph_dm END
    INTO allowed FROM public.profiles WHERE id=NEW.creator_id FOR SHARE;
  IF NOT FOUND OR allowed IS FALSE OR chat.id IS NULL
     OR (chat.thread_type='trip' AND chat.trip_id IS DISTINCT FROM NEW.trip_id)
     OR (card.trip_id IS NOT NULL AND (chat.thread_type<>'trip' OR card.trip_id<>NEW.trip_id))
     OR NOT EXISTS (SELECT FROM public.message_thread_members
       WHERE thread_id=chat.id AND user_id=NEW.creator_id AND left_at IS NULL FOR SHARE)
     OR NOT EXISTS (SELECT FROM public.trip_members WHERE trip_id=NEW.trip_id
       AND user_id=NEW.creator_id AND status='accepted' AND role IN ('owner','co_host','member') FOR SHARE)
  THEN RAISE EXCEPTION 'This suggestion is no longer available' USING ERRCODE='42501'; END IF;

  IF chat.thread_type='circle' AND chat.circle_owner_id IS DISTINCT FROM NEW.creator_id THEN
    -- Match the pair lock taken when 4355 records an exclusion.
    PERFORM pg_advisory_xact_lock_shared(hashtextextended(least(chat.circle_owner_id,NEW.creator_id)::text ||
      greatest(chat.circle_owner_id,NEW.creator_id)::text,4355));
    IF NOT EXISTS (SELECT FROM public.circle_memberships
         WHERE user_id=chat.circle_owner_id AND other_id=NEW.creator_id FOR SHARE)
       OR EXISTS (SELECT FROM public.blocks WHERE
         (blocker_id=NEW.creator_id AND blocked_id=chat.circle_owner_id)
         OR (blocker_id=chat.circle_owner_id AND blocked_id=NEW.creator_id))
    THEN RAISE EXCEPTION 'This suggestion is no longer available' USING ERRCODE='42501'; END IF;
  END IF;
  -- A wait on a profile, membership or block may itself outlast the suggestion.
  IF card.expires_at IS NULL OR card.expires_at<=clock_timestamp() THEN
    RAISE EXCEPTION 'This suggestion is no longer available' USING ERRCODE='42501';
  END IF;
  RETURN NEW;
END
$guard$;
REVOKE ALL ON FUNCTION public.check_telegraph_plan_suggestion() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER check_telegraph_plan_suggestion
  BEFORE INSERT OR UPDATE OF source_type,source_id,creator_id,trip_id,removed_at ON public.trip_plan_items
  FOR EACH ROW WHEN (NEW.source_type='telegraph' AND NEW.removed_at IS NULL)
  EXECUTE FUNCTION public.check_telegraph_plan_suggestion();
COMMIT;
