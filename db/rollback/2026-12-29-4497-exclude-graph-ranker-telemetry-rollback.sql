-- Restore the original observation view and its service-only grants.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL search_path = pg_catalog;
DO $guard$
BEGIN
  IF md5(pg_get_viewdef('public.graph_behavior_observations'::regclass)) NOT IN ('ddd8f8e83175fd91efff4605d0d5bbf9','11a635c91923a7849f4d1300b4080f23') THEN
    RAISE EXCEPTION '4497: reverse the later view definition first';
  END IF;
END $guard$;
CREATE OR REPLACE VIEW public.graph_behavior_observations
  WITH (security_invoker = true) AS
SELECT
  r.user_id::text                                                        AS user_id,
  r.item_id                                                              AS item_id,
  r.outcome                                                              AS outcome,
  (array_agg(r.item_kind ORDER BY r.served_at ASC NULLS LAST, r.id ASC))[1] AS item_kind,
  count(*)::bigint                                                       AS observations,
  min(r.served_at)                                                       AS first_at,
  max(r.served_at)                                                       AS last_at,
  COALESCE(array_agg(DISTINCT to_char(r.served_at AT TIME ZONE 'UTC', 'YYYY-MM-DD'))
             FILTER (WHERE r.served_at IS NOT NULL), ARRAY[]::text[])    AS days,
  r.user_id::text || '|' || r.item_id || '|' || r.outcome               AS obs_key
FROM public.rank_events r
WHERE r.user_id IS NOT NULL AND r.item_id IS NOT NULL AND r.outcome IS NOT NULL
GROUP BY r.user_id, r.item_id, r.outcome;

COMMENT ON VIEW public.graph_behavior_observations IS
  '3921 (census-discovery DV-51): one row per (user, item, outcome) over every rank_events row — count, first/last served_at, distinct UTC days — so the intelligence graph''s behaviour family is built and judged complete. service_role only.';

REVOKE ALL ON public.graph_behavior_observations FROM PUBLIC;
REVOKE ALL ON public.graph_behavior_observations FROM anon, authenticated;
GRANT SELECT ON public.graph_behavior_observations TO service_role;

DO $post$
BEGIN
  IF md5(pg_get_viewdef('public.graph_behavior_observations'::regclass)) <> 'ddd8f8e83175fd91efff4605d0d5bbf9' THEN
    RAISE EXCEPTION '4497: failed to restore the original view';
  END IF;
END $post$;
DO $receipt$
BEGIN
  DELETE FROM public.schema_migration_ledger
    WHERE filename = '4497_exclude_graph_ranker_telemetry.sql'
      AND checksum = '903530ba3bd8aead445080c9018e4035edb94bd5d6255171978af38ae35d8136';
  IF NOT FOUND THEN RAISE EXCEPTION 'Missing or changed 4497 receipt'; END IF;
END
$receipt$;
COMMIT;
