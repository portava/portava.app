-- Reverse 4496_optimize_discovery_context_and_window_joins.sql only. Pause discovery writers and drain requests first.
-- Undo the two replacements atomically. Abort if either function has moved on.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '15s';
DO $pause$
BEGIN
  IF current_setting('rumazi.discovery_writers_paused', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'Confirm discovery writers are paused';
  END IF;
END
$pause$;
DO $guard$
BEGIN
  IF md5(pg_get_functiondef(to_regprocedure('public.discovery_trend_place_context_canonical()')))
      IS DISTINCT FROM 'e96f4856ad9f5039b4cfe944be167628' THEN
    RAISE EXCEPTION 'Missing or changed discovery_trend_place_context_canonical';
  END IF;
  IF md5(pg_get_functiondef(to_regprocedure('public.discovery_trend_windows_v2_canonical(timestamptz,text)')))
      IS DISTINCT FROM 'd84439cb3c6648ce4299477b4e9a8ff6' THEN
    RAISE EXCEPTION 'Missing or changed discovery_trend_windows_v2_canonical';
  END IF;
  DELETE FROM public.schema_migration_ledger
    WHERE filename = '4496_optimize_discovery_context_and_window_joins.sql'
      AND checksum = '07fadd98dddb163de40b6c6696193d1e98329f617796ee04891db3dae681ff9c';
  IF NOT FOUND THEN RAISE EXCEPTION 'Missing or changed 4496 receipt'; END IF;
END
$guard$;
DO $restore$
DECLARE
  ctx text := pg_get_functiondef('public.discovery_trend_place_context_canonical()'::regprocedure);
  win text := pg_get_functiondef('public.discovery_trend_windows_v2_canonical(timestamptz,text)'::regprocedure);
  old_ctx CONSTANT text := $oldctx$pl.status = 'active' AND pl.merged_into_place_id IS NULL AND public.canonical_place_is_visible(pl.id)$oldctx$;
  new_ctx CONSTANT text := $newctx$pl.status = 'active' AND pl.merged_into_place_id IS NULL
       AND CASE WHEN (SELECT p.prosrc = $known$
  WITH RECURSIVE chain AS (
    SELECT id,moderation_status,merged_into_place_id,ARRAY[id] AS visited,false AS cycle
      FROM public.places WHERE id=p_id
    UNION ALL
    SELECT p.id,p.moderation_status,p.merged_into_place_id,c.visited||p.id,p.id=ANY(c.visited)
      FROM chain c JOIN public.places p ON p.id=c.merged_into_place_id
      WHERE NOT c.cycle AND cardinality(c.visited)<32
  ) SELECT EXISTS(SELECT 1 FROM chain WHERE merged_into_place_id IS NULL)
       AND NOT EXISTS(SELECT 1 FROM chain WHERE moderation_status<>'visible' OR cycle);
$known$
                        FROM pg_catalog.pg_proc p
                       WHERE p.oid = 'public.canonical_place_is_visible(uuid)'::regprocedure)
                THEN pl.moderation_status = 'visible'
                ELSE public.canonical_place_is_visible(pl.id)
           END$newctx$;
  old_win CONSTANT text := $oldwin$  SELECT ks.k,
         COALESCE((SELECT e.n FROM eagg e WHERE e.k = ks.k AND e.win = 'recent'), 0),
         COALESCE((SELECT e.n FROM eagg e WHERE e.k = ks.k AND e.win = 'mid'), 0),
         COALESCE((SELECT e.n FROM eagg e WHERE e.k = ks.k AND e.win = 'prior'), 0),
         COALESCE((SELECT w.activity FROM wagg w WHERE w.k = ks.k AND w.win = 'recent'), 0)::double precision,
         COALESCE((SELECT w.activity FROM wagg w WHERE w.k = ks.k AND w.win = 'mid'), 0)::double precision,
         COALESCE((SELECT w.activity FROM wagg w WHERE w.k = ks.k AND w.win = 'prior'), 0)::double precision,
         COALESCE((SELECT w.groups FROM wagg w WHERE w.k = ks.k AND w.win = 'recent'), 0),
         COALESCE((SELECT w.groups FROM wagg w WHERE w.k = ks.k AND w.win = 'mid'), 0),
         COALESCE((SELECT w.groups FROM wagg w WHERE w.k = ks.k AND w.win = 'prior'), 0),
         COALESCE((SELECT w.save_groups FROM wagg w WHERE w.k = ks.k AND w.win = 'recent'), 0),
         COALESCE((SELECT w.trip_groups FROM wagg w WHERE w.k = ks.k AND w.win = 'recent'), 0),
         COALESCE((SELECT t.f FROM tod t WHERE t.k = ks.k), 1::double precision),
         COALESCE((SELECT v.rt FROM trav v WHERE v.k = ks.k), 0),
         COALESCE((SELECT v.wt FROM trav v WHERE v.k = ks.k), 0),
         (SELECT l.last_at FROM last_act l WHERE l.k = ks.k)
    FROM keys ks;$oldwin$;
  new_win CONSTANT text := $newwin$  SELECT ks.k,
         COALESCE(er.n, 0), COALESCE(em.n, 0), COALESCE(ep.n, 0),
         COALESCE(wr.activity, 0)::double precision, COALESCE(wm.activity, 0)::double precision,
         COALESCE(wp.activity, 0)::double precision,
         COALESCE(wr.groups, 0), COALESCE(wm.groups, 0), COALESCE(wp.groups, 0),
         COALESCE(wr.save_groups, 0), COALESCE(wr.trip_groups, 0),
         COALESCE(t.f, 1::double precision), COALESCE(v.rt, 0), COALESCE(v.wt, 0), l.last_at
    FROM keys ks
    LEFT JOIN eagg er ON er.k = ks.k AND er.win = 'recent'
    LEFT JOIN eagg em ON em.k = ks.k AND em.win = 'mid'
    LEFT JOIN eagg ep ON ep.k = ks.k AND ep.win = 'prior'
    LEFT JOIN wagg wr ON wr.k = ks.k AND wr.win = 'recent'
    LEFT JOIN wagg wm ON wm.k = ks.k AND wm.win = 'mid'
    LEFT JOIN wagg wp ON wp.k = ks.k AND wp.win = 'prior'
    LEFT JOIN tod t ON t.k = ks.k
    LEFT JOIN trav v ON v.k = ks.k
    LEFT JOIN last_act l ON l.k = ks.k;$newwin$;
BEGIN
  EXECUTE replace(ctx, new_ctx, old_ctx);
  EXECUTE replace(win, new_win, old_win);
END
$restore$;
DO $verify$
BEGIN
  IF md5(pg_get_functiondef(to_regprocedure('public.discovery_trend_place_context_canonical()')))
      IS DISTINCT FROM 'feb072562b0a14a4b481517482088193' THEN
    RAISE EXCEPTION 'Missing or changed discovery_trend_place_context_canonical';
  END IF;
  IF md5(pg_get_functiondef(to_regprocedure('public.discovery_trend_windows_v2_canonical(timestamptz,text)')))
      IS DISTINCT FROM '50ca21103ef8ef69e293513b4f168cf7' THEN
    RAISE EXCEPTION 'Missing or changed discovery_trend_windows_v2_canonical';
  END IF;
END
$verify$;
NOTIFY pgrst, 'reload schema';
COMMIT;
