-- Both graph reads exclude telemetry and impressions. Leave the general-purpose
-- view unchanged for other consumers and index the small remaining subset.
SET LOCAL lock_timeout = '250ms';
SET LOCAL statement_timeout = '4s';
CREATE INDEX IF NOT EXISTS rank_events_behavior_observations_idx
ON public.rank_events (user_id, item_id, outcome, served_at, id)
WHERE outcome <> 'impression' AND outcome <> 'analytics';
