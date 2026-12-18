-- Public Memories for one selected place.
--
-- ADDITIVE. 2338's public.memory_public_feed(uuid, integer, timestamptz) and its
-- grants are not touched; this adds a second function the route calls only when
-- the request names a place. 4376 is reserved for Codex.
--
-- Rollback (checked in src/test/memoryPublicFeedScoped.pg.test.ts):
--   DROP FUNCTION IF EXISTS public.memory_public_feed_scoped(uuid, integer, timestamptz, uuid, uuid, text, text);
--
-- What it guarantees
--   * Every predicate of memory_public_feed (published, public, hidden viewer,
--     two-way blocks) runs here, before ordering and LIMIT.
--   * The place predicate matches only a location this viewer is allowed to see
--     at that precision. A Memory whose owner chose a coarser rung than the
--     question needs never matches: a city question needs city or finer, a
--     canonical-place question needs exact or venue, 'hidden' matches nothing.
--     So neither filtering, counts nor cursors can reveal a coarsened field.
--     The owner's own Memories are exempt (they already see their own exact data).
--   * Paging is keyset on (created_at, id), so Memories with the same timestamp
--     are neither repeated nor skipped.
--   * An unscoped call returns nothing. The general feed has its own function.
--   * Text is compared by exact equality, so % and _ are literal characters.
--
-- The route still applies the Hidden-Gem and audience ceilings, which depend on
-- data outside this table, and re-checks the match against the served fields.
--
-- Skipped, with a notice, where memories.location_precision (2338) is absent:
-- the route then reports the projection as unavailable and serves nothing.
DO $m$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'memories' AND column_name = 'location_precision'
  ) THEN
    RAISE NOTICE '4377: memories.location_precision is absent; memory_public_feed_scoped not created';
    RETURN;
  END IF;

  EXECUTE $def$
    CREATE OR REPLACE FUNCTION public.memory_public_feed_scoped(
      p_viewer      uuid,
      p_limit       integer,
      p_cursor_at   timestamptz,
      p_cursor_id   uuid,
      p_canonical   uuid,
      p_city        text,
      p_country     text
    )
    RETURNS TABLE (
      id                    uuid,
      owner_id              uuid,
      title                 text,
      caption               text,
      visibility            text,
      trip_id               uuid,
      event_id              uuid,
      place_id              text,
      location_city         text,
      location_country      text,
      location_lat          numeric,
      location_lng          numeric,
      canonical_location_id uuid,
      location_precision    text,
      starts_at             timestamptz,
      ends_at               timestamptz,
      state                 text,
      created_at            timestamptz,
      updated_at            timestamptz
    )
    LANGUAGE sql
    STABLE
    SECURITY INVOKER
    SET search_path = public, pg_temp
    AS $fn$
      SELECT
        m.id, m.owner_id, m.title, m.caption, m.visibility,
        m.trip_id, m.event_id, m.place_id,
        m.location_city, m.location_country, m.location_lat, m.location_lng,
        m.canonical_location_id, m.location_precision,
        m.starts_at, m.ends_at, m.state, m.created_at, m.updated_at
      FROM public.memories m
      WHERE p_viewer IS NOT NULL
        AND (p_canonical IS NOT NULL OR p_city IS NOT NULL OR p_country IS NOT NULL)
        AND m.state = 'published'
        AND m.visibility = 'public'
        AND NOT (p_viewer = ANY (COALESCE(m.hidden_user_ids, '{}'::uuid[])))
        AND NOT EXISTS (
          SELECT 1 FROM public.blocks b
           WHERE (b.blocker_id = p_viewer   AND b.blocked_id = m.owner_id)
              OR (b.blocker_id = m.owner_id AND b.blocked_id = p_viewer)
        )
        AND (p_canonical IS NULL OR m.canonical_location_id = p_canonical)
        AND (p_city      IS NULL OR m.location_city         = p_city)
        AND (p_country   IS NULL OR m.location_country      = p_country)
        AND (
          m.owner_id = p_viewer
          OR m.location_precision = ANY (
            CASE
              WHEN p_canonical IS NOT NULL THEN ARRAY['exact','venue']
              WHEN p_city      IS NOT NULL THEN ARRAY['exact','venue','neighborhood','city']
              ELSE                              ARRAY['exact','venue','neighborhood','city','country']
            END
          )
        )
        AND (
          p_cursor_at IS NULL
          OR m.created_at < p_cursor_at
          OR (p_cursor_id IS NOT NULL AND m.created_at = p_cursor_at AND m.id < p_cursor_id)
        )
      ORDER BY m.created_at DESC, m.id DESC
      LIMIT LEAST(GREATEST(COALESCE(p_limit, 30), 1), 200);
    $fn$
  $def$;

  REVOKE ALL ON FUNCTION public.memory_public_feed_scoped(uuid, integer, timestamptz, uuid, uuid, text, text) FROM PUBLIC;
  REVOKE ALL ON FUNCTION public.memory_public_feed_scoped(uuid, integer, timestamptz, uuid, uuid, text, text) FROM anon;
  REVOKE ALL ON FUNCTION public.memory_public_feed_scoped(uuid, integer, timestamptz, uuid, uuid, text, text) FROM authenticated;
  GRANT EXECUTE ON FUNCTION public.memory_public_feed_scoped(uuid, integer, timestamptz, uuid, uuid, text, text) TO service_role;
END
$m$;
