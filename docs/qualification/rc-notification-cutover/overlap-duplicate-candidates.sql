-- Read-only. Notices that look like one event stored twice while guarded and
-- unguarded writers overlapped (old API processes during cutover, or any API
-- process after the 4362 writer was dropped under traffic).
--
-- Give psql the two bounds of the overlap:
--   psql -v overlap_from='2026-12-18 10:00+00' -v overlap_to='2026-12-18 10:20+00' -f this-file
--
-- A CANDIDATE list, not a verdict. It groups by the recipient, category,
-- source and event type that the general duplicate rule compares, and keeps
-- groups whose rows are closer than its 30 minute default. The attention
-- ladder gives some events a shorter or longer window and P0 safety events are
-- never duplicates, so read each group before acting. Nothing here deletes.
SELECT n.user_id,
       n.category,
       n.source_type,
       n.source_id,
       n.event_type,
       count(*)                                  AS stored,
       min(n.created_at)                         AS first_at,
       max(n.created_at)                         AS last_at,
       array_agg(n.id ORDER BY n.created_at, n.id) AS notification_ids
  FROM public.notifications n
 WHERE n.created_at >= :'overlap_from'::timestamptz
   AND n.created_at <  :'overlap_to'::timestamptz
   AND n.source_type IS NOT NULL
   AND n.source_id IS NOT NULL
 GROUP BY n.user_id, n.category, n.source_type, n.source_id, n.event_type
HAVING count(*) > 1
   AND max(n.created_at) - min(n.created_at) < interval '30 minutes'
 ORDER BY min(n.created_at), n.user_id;
