BEGIN;
CREATE FUNCTION public.rab_request_flexible_times(p_viewer uuid,p_rows jsonb,p_zone text,p_label text)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE item jsonb;
BEGIN
  IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' OR jsonb_array_length(p_rows) NOT BETWEEN 2 AND 48
    THEN RAISE EXCEPTION 'invalid_flexible_window'; END IF;
  FOR item IN SELECT value FROM jsonb_array_elements(p_rows) ORDER BY value->>'digest' LOOP
    INSERT INTO public.rab_inventory_requests(viewer_id,terms_digest,terms,zone,meeting_label)
      VALUES(p_viewer,item->>'digest',item->'terms',p_zone,p_label) ON CONFLICT DO NOTHING;
    IF NOT EXISTS (SELECT FROM public.rab_inventory_requests WHERE viewer_id=p_viewer AND terms_digest=item->>'digest'
      AND terms=item->'terms' AND zone=p_zone AND meeting_label=p_label) THEN RAISE EXCEPTION 'meeting_details_changed'; END IF;
  END LOOP;
END;
$$;
REVOKE ALL ON FUNCTION public.rab_request_flexible_times(uuid,jsonb,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_request_flexible_times(uuid,jsonb,text,text) TO service_role;
COMMIT;
