-- Read-only. Notices that look like one event stored twice while guarded and
-- unguarded writers overlapped (old API processes during cutover, or any API
-- process after the 4362 writer was dropped under traffic).
--
-- Give psql the two bounds of the overlap:
--   psql -v overlap_from='2026-12-18 10:00+00' -v overlap_to='2026-12-18 10:20+00' -f this-file
--
-- A CANDIDATE list, not a verdict. One row per PAIR of consecutive notices
-- for the same recipient, category, source and event type that are closer than
-- the general duplicate rule's 30 minute default. Pairs, not groups, so that a
-- later, legitimate repeat from the same source does not hide an earlier pair.
-- The attention ladder gives some events a shorter or longer window and P0
-- safety events are never duplicates, so read each pair before acting. A pair
-- whose first notice is older than overlap_from is not listed: start the
-- window 30 minutes early. Nothing here deletes.
SELECT d.user_id,
       d.category,
       d.source_type,
       d.source_id,
       d.event_type,
       d.earlier_id,
       d.earlier_at,
       d.id         AS later_id,
       d.created_at AS later_at
  FROM (
    SELECT n.id, n.user_id, n.category, n.source_type, n.source_id, n.event_type, n.created_at,
           lag(n.id)         OVER w AS earlier_id,
           lag(n.created_at) OVER w AS earlier_at
      FROM public.notifications n
     WHERE n.created_at >= :'overlap_from'::timestamptz
       AND n.created_at <  :'overlap_to'::timestamptz
       AND n.source_type IS NOT NULL
       AND n.source_id IS NOT NULL
    WINDOW w AS (PARTITION BY n.user_id, n.category, n.source_type, n.source_id, n.event_type
                 ORDER BY n.created_at, n.id)
  ) d
 WHERE d.created_at - d.earlier_at < interval '30 minutes'
 ORDER BY d.earlier_at, d.user_id;
