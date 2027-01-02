-- How many rows on the two lists the server shows everybody (`places`,
-- `canonical_locations`) hold a point that should not be there? READ ONLY.
--
-- PRINTS NUMBERS AND NOTHING ELSE: no id, no name, no position. Every column of the
-- answer is a fixed label or a count, and it runs in a read-only transaction, so it
-- is safe to run anywhere the reader may count rows.
--
-- What each number means, and what to do about it, is in
-- docs/ops/shared-place-privacy-cleanup.md. The rules are the ones the server
-- applies to new rows (src/lib/places/postPlace.ts, src/lib/canonicalLocations.ts);
-- src/test/db/sharedPlacePrivacyCount.db.test.ts holds the two to the same answer.
BEGIN TRANSACTION READ ONLY;
SET LOCAL statement_timeout = '60s';

-- >>> rules (the same block, byte for byte, in the other file)
WITH
-- ── places ────────────────────────────────────────────────────────────────────
post_references AS (
  SELECT r.id, r.place_id, p.id AS post_id, p.author_id,
    CASE
      WHEN p.id IS NULL THEN 'the post no longer exists'
      WHEN p.deleted_at IS NOT NULL OR p.status <> 'active' THEN 'the post is deleted, hidden or reported'
      WHEN p.visibility = 'private' THEN 'the post is private'
      WHEN p.visibility = 'trip_only' THEN 'the post is for a trip only'
      WHEN p.visibility <> 'public' THEN 'the post is for followers only'
      WHEN p.post_status <> 'published' OR p.publish_at > now() THEN 'the post is held back or under review'
      WHEN p.location_privacy_mode NOT IN ('none', 'delayed_until_time', 'delayed_until_exit') THEN 'the post does not show its place'
      WHEN COALESCE(p.geo_restriction, '') <> '' OR p.age_restriction_enabled THEN 'the post is limited by country or age'
      WHEN a.id IS NULL OR a.is_private OR a.account_status <> 'active' OR EXISTS (
        SELECT 1 FROM public.user_account_states s WHERE s.user_id = p.author_id
           AND s.state::text IN ('banned', 'suspended') AND (s.expires_at IS NULL OR s.expires_at > now())
      ) THEN 'the author''s account is private or restricted'
      WHEN (p.location_source = 'gps' AND COALESCE(abs(p.location_lat - p.user_gps_lat), 0) <= 0.00001 AND COALESCE(abs(p.location_lng - p.user_gps_lng), 0) <= 0.00001)
        OR lower(regexp_replace(btrim(COALESCE(p.location_name, '')), '\s+', ' ', 'g')) IN ('', 'current location', 'my current location', 'my location', 'selected location', 'location detected', 'unknown')
        OR p.location_name ~ '^\s*[-+]?\d{1,3}(\.\d+)?\s*[,;]\s*[-+]?\d{1,3}(\.\d+)?\s*$' THEN 'the phone''s own position, not a venue'
      WHEN public.input_normalize_city_key(split_part(p.location_name, ',', 1))
          IN (NULLIF(public.input_normalize_city_key(p.location_city), ''), NULLIF(public.input_normalize_city_key(p.location_country), ''))
        OR btrim(split_part(p.location_name, ',', 1)) IN (btrim(p.location_city), btrim(p.location_country)) THEN 'the town itself, not a venue'
    END AS why_not
  FROM public.external_place_references r
  LEFT JOIN public.posts p ON 'post:' || p.id::text = r.provider_place_id
  LEFT JOIN public.profiles a ON a.id = p.author_id
  WHERE r.provider = 'user' AND r.provider_place_id LIKE 'post:%'
),
-- places that nothing but posts that may not list one stand behind
exposed AS (
  -- whose own reviews and plans do not count: the author's, when all these posts have the same one
  SELECT pl.id AS place_id, CASE WHEN count(DISTINCT pr.author_id) = 1 THEN array_remove(array_agg(pr.author_id), NULL) ELSE '{}'::uuid[] END AS authors
    FROM public.places pl JOIN post_references pr ON pr.place_id = pl.id
   WHERE pl.moderation_status = 'visible'
     AND NOT EXISTS (SELECT 1 FROM public.external_place_references o WHERE o.place_id = pl.id
                      AND NOT (o.provider = 'user' AND o.provider_place_id LIKE 'post:%'))
   GROUP BY pl.id
  HAVING bool_and(pr.why_not IS NOT NULL)
),
judged AS (
  SELECT e.place_id,
    EXISTS (SELECT 1 FROM public.places m WHERE m.merged_into_place_id = e.place_id)
    OR EXISTS (SELECT 1 FROM public.discovery_places d WHERE d.canonical_location_id = e.place_id)
    -- used by everybody, whoever made it
    OR EXISTS (SELECT 1 FROM public.hidden_gems g WHERE g.canonical_place_id = e.place_id::text)
    OR EXISTS (SELECT 1 FROM public.content_trails c WHERE c.source_type = 'place' AND c.source_id = e.place_id)
    -- by somebody who is not the author
    OR EXISTS (SELECT 1 FROM public.place_votes o WHERE o.entity_type = 'place' AND o.entity_id = e.place_id::text AND o.user_id <> ALL (e.authors))
    OR EXISTS (SELECT 1 FROM public.reviews v WHERE v.entity_type = 'place' AND v.entity_id = e.place_id AND v.reviewer_id <> ALL (e.authors))
    OR EXISTS (SELECT 1 FROM public.wishlist_places w WHERE w.place_id IN (e.place_id::text, 'db/' || e.place_id::text) AND w.user_id <> ALL (e.authors))
    OR EXISTS (SELECT 1 FROM public.trip_plan_items t WHERE t.place_id = e.place_id AND (t.creator_id IS NULL OR t.creator_id <> ALL (e.authors)))
    OR EXISTS (SELECT 1 FROM public.shared_moments s WHERE s.place_id = e.place_id AND s.owner_id <> ALL (e.authors))
    OR EXISTS (SELECT 1 FROM public.media_view_requests q WHERE q.subject_id = e.place_id AND q.requester_id <> ALL (e.authors))
    -- by anybody: the database refuses to delete a place under these
    OR EXISTS (SELECT 1 FROM public.live_place_recaps l WHERE l.place_id = e.place_id)
    OR EXISTS (SELECT 1 FROM public.shared_moments s LEFT JOIN public.place_days d ON d.id = s.place_day_id WHERE s.trip_id IS NULL AND e.place_id IN (s.place_id, d.place_id))
    OR EXISTS (SELECT 1 FROM public.intel_observations i WHERE i.subject_id = e.place_id)
    OR EXISTS (SELECT 1 FROM public.intel_historical_patterns h WHERE h.subject_id = e.place_id)
    -- tables of later migrations, which this database may not have yet: a bulletin, reviewed menu terms, a planning session, a reservation's route
    OR EXISTS (SELECT 1 FROM unnest(ARRAY['roam_bulletin_owners.venue', 'roam_bulletin_versions.venue', 'discovery_menu_visits.place_id', 'event_menu_source_terms.place_id',
        'event_menu_contexts.origin', 'trip_reservation_calendar_reviews.origin', 'trip_reservation_calendar_reviews.destination']) AS k(link)
      WHERE CASE WHEN to_regclass('public.' || split_part(k.link, '.', 1)) IS NULL THEN false ELSE
        query_to_xml(format('SELECT 1 AS found FROM public.%I WHERE %I = %L LIMIT 1', split_part(k.link, '.', 1), split_part(k.link, '.', 2), e.place_id), false, true, '')::text LIKE '%found%' END)
    AS built_on
  FROM exposed e
),
-- ── canonical_locations ───────────────────────────────────────────────────────
listed AS (
  SELECT l.id, l.lat, l.provider_ids,
    l.kind IN ('city', 'town', 'district', 'neighborhood', 'country', 'region') AS is_town,
    lower(regexp_replace(btrim(l.name), '\s+', ' ', 'g')) IN ('current location', 'my current location', 'my location', 'selected location', 'location detected', 'unknown')
      OR l.name ~ '^\s*[-+]?\d{1,3}(\.\d+)?\s*[,;]\s*[-+]?\d{1,3}(\.\d+)?\s*$' AS is_phone_label,
    round(l.lat::numeric, 2) <> l.lat::numeric OR round(l.lng::numeric, 2) <> l.lng::numeric AS finer_than_1km,
    EXISTS (SELECT 1 FROM (VALUES -- SEED_CITIES in src/lib/popularCities.ts
        (10.316, 123.891), (14.599, 120.984), (7.207, 125.395), (13.756, 100.502), (-8.409, 115.188), (35.689, 139.691),
        (48.856, 2.351), (41.385, 2.173), (40.712, -74.006), (51.507, -0.127), (1.352, 103.819), (41.013, 28.979),
        (25.204, 55.27), (10.776, 106.701), (38.716, -9.139), (19.432, -99.133)) AS launch(lat, lng)
      WHERE launch.lat = l.lat::numeric AND launch.lng = l.lng::numeric)
    OR EXISTS (SELECT 1 FROM public.airport_profiles ap WHERE ap.lat = l.lat::numeric AND ap.lng = l.lng::numeric) AS is_curated
  FROM public.canonical_locations l
),
towns AS (
  SELECT listed.*,
    is_town AND NOT is_phone_label AND lat IS NOT NULL AND NOT is_curated AND provider_ids = '{}'::jsonb AS unknown_centre,
    is_town AND NOT is_phone_label AND lat IS NOT NULL AND NOT is_curated AND provider_ids <> '{}'::jsonb AS uncertain_centre
  FROM listed
)
-- <<< rules
, answer(n, list, what, rows) AS (
  SELECT 10, 'places', 'all rows', count(*) FROM public.places
  UNION ALL SELECT 11, 'places', 'named by at least one post', count(DISTINCT place_id) FROM post_references
  UNION ALL SELECT 12, 'places', 'TO TAKE AWAY: only posts that may not list a place stand behind it', count(*) FROM judged WHERE NOT built_on
  UNION ALL SELECT 13, 'places', 'the same, but something is built on it: decide by hand', count(*) FROM judged WHERE built_on
  UNION ALL SELECT 14, 'places', 'nothing stands behind it at all: decide by hand', count(*) FROM public.places pl
    WHERE NOT EXISTS (SELECT 1 FROM public.external_place_references r WHERE r.place_id = pl.id)
  UNION ALL SELECT 20, 'post references', 'all rows', count(*) FROM post_references
  UNION ALL SELECT 21, 'post references', 'TO TAKE AWAY: publicly tie a post that may not list a place to one', count(*) FROM post_references WHERE why_not IS NOT NULL
  UNION ALL SELECT 22, 'post references', '  because ' || why_not, count(*) FROM post_references WHERE why_not IS NOT NULL GROUP BY why_not
  UNION ALL SELECT 30, 'towns', 'all rows of town kind', count(*) FROM towns WHERE is_town
  UNION ALL SELECT 31, 'towns', 'with a centre', count(*) FROM towns WHERE is_town AND lat IS NOT NULL
  UNION ALL SELECT 32, 'towns', 'TO CLEAR: a centre from no known source (no provider id, not curated)', count(*) FROM towns WHERE unknown_centre
  UNION ALL SELECT 33, 'towns', '  of these, finer than about 1 km', count(*) FROM towns WHERE unknown_centre AND finer_than_1km
  UNION ALL SELECT 34, 'towns', 'TO ROUND: a provider id, but a phone may have set the centre first', count(*) FROM towns WHERE uncertain_centre AND finer_than_1km
  UNION ALL SELECT 40, 'phone labels', 'TO DELETE: "Current Location" and the like, listed as a place', count(*) FROM towns WHERE is_phone_label
  UNION ALL SELECT 41, 'phone labels', '  of these, with a position', count(*) FROM towns WHERE is_phone_label AND lat IS NOT NULL
)
SELECT list, what, rows FROM answer ORDER BY n, rows DESC, what;

ROLLBACK;
