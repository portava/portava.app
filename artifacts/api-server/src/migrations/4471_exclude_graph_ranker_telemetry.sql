-- Older graph jobs exclude impressions only. Discard ranker telemetry at
-- the graph boundary as well, so both job versions can use the partial
-- index in 4467. Raw analytics remain intact for measurement and audits.
SET LOCAL lock_timeout = '500ms';
SET LOCAL statement_timeout = '5s';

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
  AND r.outcome <> 'analytics'
GROUP BY r.user_id, r.item_id, r.outcome;

COMMENT ON VIEW public.graph_behavior_observations IS
  'One row per viewer, item and outcome excluding ranker telemetry. Impressions remain available. Service role only.';

REVOKE ALL ON public.graph_behavior_observations FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.graph_behavior_observations TO service_role;
