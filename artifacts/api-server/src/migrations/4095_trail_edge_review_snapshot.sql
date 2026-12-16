-- Keep reviewed relationships in one statement when a gateway returns fewer
-- than the 500 declarations the reader supports per direction.
BEGIN;
CREATE FUNCTION public.trail_edge_review_snapshot(p_trail uuid, p_outgoing boolean)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT jsonb_build_object('count', count(*), 'edges',
    coalesce(jsonb_agg(to_jsonb(edge) ORDER BY from_trail_id, to_trail_id, edge_type), '[]'::jsonb))
  FROM (
    SELECT from_trail_id, to_trail_id, edge_type, strength, review_state
    FROM public.trail_edges
    WHERE CASE WHEN p_outgoing THEN from_trail_id = p_trail ELSE to_trail_id = p_trail END
    ORDER BY from_trail_id, to_trail_id, edge_type
    LIMIT 501
  ) AS edge;
$$;
REVOKE ALL ON FUNCTION public.trail_edge_review_snapshot(uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.trail_edge_review_snapshot(uuid, boolean) TO service_role;
COMMIT;
