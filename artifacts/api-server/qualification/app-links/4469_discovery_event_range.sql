-- The Discovery momentum, exploration, and learning readers constrain a set
-- of item IDs and a time range. A timestamp-only index walked every item and
-- every slot event in that range. Keep high-volume analytics out of this
-- index. Queries and their audience filters are unchanged.
SET LOCAL lock_timeout = '250ms';
SET LOCAL statement_timeout = '4s';
CREATE INDEX IF NOT EXISTS rank_events_discovery_item_served_idx
  ON public.rank_events (item_id, served_at DESC)
  WHERE surface = 'discovery' AND outcome <> 'analytics';
