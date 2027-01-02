BEGIN;

-- The source of a recommendation is the issuing serve point, not a UUID
-- guessed from a different table. Existing receipts and counts stay intact.
DO $check$
BEGIN
  PERFORM user_id, item_id, surface, features, first_visible_at, outcome
    FROM public.rank_events LIMIT 0;
  PERFORM id, submitted_by, status, saved_count FROM public.discovery_places LIMIT 0;
  PERFORM user_id, place_id FROM public.discovery_place_saves LIMIT 0;
  PERFORM id, account_status FROM public.profiles LIMIT 0;
  IF to_regprocedure('public.discovery_note_visible(uuid,text,text,text,uuid)') IS NULL THEN
    RAISE EXCEPTION '4355 requires the Discovery visibility owner from 4297';
  END IF;
END $check$;

-- No row exists to lock when the viewer and author have never interacted.
-- A new exclusion takes the exclusive side of this pair's transaction lock.
-- A reader takes the shared side and checks committed facts AFTER the wait.
-- A removal of an exclusion can only restore access.
CREATE FUNCTION public.discovery_exclusion_write() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE a uuid; b uuid;
BEGIN
  IF TG_TABLE_NAME = 'blocks' THEN
    a := NEW.blocker_id; b := NEW.blocked_id;
  ELSE
    a := NEW.muter_id; b := NEW.muted_id;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(least(a,b)::text || greatest(a,b)::text,4355));
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.discovery_exclusion_write() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER discovery_block_write AFTER INSERT OR UPDATE OF blocker_id, blocked_id ON public.blocks
  FOR EACH ROW EXECUTE FUNCTION public.discovery_exclusion_write();
CREATE TRIGGER discovery_mute_write AFTER INSERT OR UPDATE OF muter_id, muted_id ON public.user_mutes
  FOR EACH ROW EXECUTE FUNCTION public.discovery_exclusion_write();

-- The API's read may predate a block, mute, account change or moderation.
-- This guard must see both sides of a block even on an own-row RLS insert.
-- Lock in place, author, pair order. A save will update the place counter.
CREATE FUNCTION public.discovery_community_write_guard() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  viewer uuid;
  place uuid;
  author uuid;
  active boolean;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'Discovery writes require read committed isolation' USING ERRCODE = '25000';
  END IF;

  IF TG_TABLE_NAME = 'rank_events' THEN
    -- DiscoveryServePoint.COMMUNITY = 10. Other issuers have their own rules.
    IF OLD.surface <> 'discovery' OR OLD.features->>'servePoint' IS DISTINCT FROM '10'
       OR OLD.outcome = 'analytics' THEN RETURN NEW; END IF;
    IF OLD.item_id !~* '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$'
       OR OLD.user_id IS NULL
       OR (OLD.outcome IS DISTINCT FROM NEW.outcome AND NEW.outcome IN ('save','trip_add')
           AND OLD.first_visible_at IS NULL) THEN
      RAISE EXCEPTION 'Community recommendation unavailable' USING ERRCODE = 'PT409';
    END IF;
    viewer := OLD.user_id;
    place := OLD.item_id::uuid;
    SELECT d.submitted_by, d.status = 'active' INTO author, active
      FROM public.discovery_places d WHERE d.id = place FOR SHARE;
  ELSE
    viewer := NEW.user_id;
    place := NEW.place_id;
    SELECT d.submitted_by, d.status = 'active' INTO author, active
      FROM public.discovery_places d WHERE d.id = place FOR NO KEY UPDATE;
  END IF;
  IF active IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Community place unavailable' USING ERRCODE = 'PT409';
  END IF;
  IF author IS NULL THEN RETURN NEW; END IF;
  PERFORM 1 FROM public.profiles p
    WHERE p.id = author AND coalesce(p.account_status,'active') = 'active' FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Community place unavailable' USING ERRCODE = 'PT409';
  END IF;
  PERFORM pg_advisory_xact_lock_shared(hashtextextended(least(viewer,author)::text || greatest(viewer,author)::text,4355));
  IF EXISTS (SELECT FROM public.blocks WHERE blocker_id = viewer AND blocked_id = author)
     OR EXISTS (SELECT FROM public.blocks WHERE blocker_id = author AND blocked_id = viewer)
     OR EXISTS (SELECT FROM public.user_mutes WHERE muter_id = viewer AND muted_id = author) THEN
    RAISE EXCEPTION 'Community place unavailable' USING ERRCODE = 'PT409';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.discovery_community_write_guard() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER discovery_community_rank_write BEFORE UPDATE OF first_visible_at, outcome ON public.rank_events
  FOR EACH ROW WHEN (OLD.surface = 'discovery' AND OLD.features->>'servePoint' = '10')
  EXECUTE FUNCTION public.discovery_community_write_guard();
CREATE TRIGGER discovery_community_bookmark_write BEFORE INSERT OR UPDATE OF user_id, place_id ON public.discovery_place_saves
  FOR EACH ROW EXECUTE FUNCTION public.discovery_community_write_guard();

-- The existing (user_id,place_id) key is the receipt. Increment only when
-- this call inserts it. A failed count update rolls back that insertion.
CREATE FUNCTION public.discovery_save_community_place(actor uuid, item uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
  INSERT INTO public.discovery_place_saves(user_id, place_id)
    VALUES (actor, item) ON CONFLICT (user_id,place_id) DO NOTHING;
  IF FOUND THEN
    UPDATE public.discovery_places SET saved_count = saved_count + 1 WHERE id = item;
    IF NOT FOUND THEN RAISE EXCEPTION 'Community place unavailable' USING ERRCODE = 'PT409'; END IF;
  END IF;
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.discovery_save_community_place(uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.discovery_save_community_place(uuid,uuid) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
