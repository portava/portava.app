-- A Trail's eligible item IDs travel in a POST body. Keep the same global
-- recency window as MAX_TRAIL_EVENT_ROWS, including its stable tie-breaker.
BEGIN;
CREATE FUNCTION public.trail_rank_event_window(p_item_ids text[], p_since timestamptz, p_surface text)
RETURNS TABLE (id uuid, item_id text, outcome text, served_at timestamptz, outcome_at timestamptz)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT e.id, e.item_id, e.outcome, e.served_at, e.outcome_at
  FROM public.rank_events AS e
  WHERE e.item_id = ANY (p_item_ids)
    AND e.served_at >= p_since
    AND e.outcome <> 'analytics'
    AND (p_surface IS NULL OR e.surface = p_surface)
  ORDER BY e.served_at DESC, e.id DESC
  LIMIT 5000
$$;
REVOKE ALL ON FUNCTION public.trail_rank_event_window(text[], timestamptz, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.trail_rank_event_window(text[], timestamptz, text) TO service_role;
COMMIT;
