-- Historical service clients retain the seven-day purge entry point. Both names
-- enforce the incident cleanup policy and authorize the same service role.
BEGIN;
CREATE OR REPLACE FUNCTION public.purge_old_ranking_debug_samples()
RETURNS integer LANGUAGE sql SECURITY INVOKER SET search_path=pg_catalog AS $fn$
  SELECT public.purge_ranking_incident_samples()
$fn$;
REVOKE ALL ON FUNCTION public.purge_old_ranking_debug_samples() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.purge_old_ranking_debug_samples() TO service_role;

-- A privacy setting can disclose whether there is anything to erase, even
-- while collection is paused. Its single marker reveals no Trail or time.
-- The content reader requires current consent, release and Trail visibility.
CREATE OR REPLACE FUNCTION public.discovery_trail_open_records(p_viewer uuid,p_presence_only boolean)
RETURNS TABLE(trail_id uuid,opened_at timestamptz)
LANGUAGE plpgsql STABLE STRICT SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE cutoff timestamptz := statement_timestamp()-interval '720 hours';
BEGIN
  IF p_presence_only THEN
    RETURN QUERY SELECT NULL::uuid,NULL::timestamptz
      FROM public.discovery_trail_open_history h WHERE h.viewer_id=p_viewer AND h.opened_at>cutoff LIMIT 1;
  ELSE
    RETURN QUERY SELECT h.trail_id,h.opened_at FROM public.discovery_trail_open_history h
      JOIN public.discovery_trail_open_preferences p ON p.viewer_id=h.viewer_id AND p.enabled
      JOIN public.trails t ON t.id=h.trail_id AND t.lifecycle_status<>'archived' AND (t.review_state='approved' OR t.created_by=p_viewer)
      WHERE h.viewer_id=p_viewer AND h.opened_at>cutoff AND public.discovery_trail_open_available()
      ORDER BY h.opened_at DESC,h.event_digest;
  END IF;
END;
$fn$;
REVOKE ALL ON FUNCTION public.discovery_trail_open_records(uuid,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.discovery_trail_open_records(uuid,boolean) TO service_role;

CREATE OR REPLACE FUNCTION public.discovery_trail_open_privacy(p_viewer uuid,p_operation text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE pref public.discovery_trail_open_preferences%ROWTYPE; available boolean;
BEGIN
  IF p_viewer IS NULL OR p_operation IS NULL OR p_operation NOT IN ('get','enable','pause','clear') THEN
    RAISE EXCEPTION 'invalid privacy operation' USING ERRCODE='invalid_parameter_value';
  END IF;
  available := public.discovery_trail_open_available();
  IF p_operation='enable' AND NOT available THEN RETURN jsonb_build_object('status','disabled'); END IF;
  IF p_operation='get' THEN
    SELECT * INTO pref FROM public.discovery_trail_open_preferences WHERE viewer_id=p_viewer;
  ELSE
    INSERT INTO public.discovery_trail_open_preferences(viewer_id) VALUES(p_viewer) ON CONFLICT DO NOTHING;
    SELECT * INTO pref FROM public.discovery_trail_open_preferences WHERE viewer_id=p_viewer FOR UPDATE;
    IF p_operation='clear' OR pref.enabled<>(p_operation='enable') THEN
      UPDATE public.discovery_trail_open_preferences SET consent_version=gen_random_uuid(),
        enabled=CASE WHEN p_operation='clear' THEN enabled ELSE p_operation='enable' END
      WHERE viewer_id=p_viewer RETURNING * INTO pref;
    END IF;
    IF p_operation='clear' THEN DELETE FROM public.discovery_trail_open_history WHERE viewer_id=p_viewer; END IF;
  END IF;
  RETURN jsonb_build_object('status','ok','available',available,'enabled',coalesce(pref.enabled,false),
    'version',CASE WHEN available AND pref.enabled THEN pref.consent_version END,
    'hasHistory',EXISTS(SELECT FROM public.discovery_trail_open_records(p_viewer,true)));
END;
$fn$;

CREATE OR REPLACE FUNCTION public.read_discovery_trail_open_history(p_viewer uuid)
RETURNS TABLE(trail_id uuid,opened_at timestamptz)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $fn$
  SELECT * FROM public.discovery_trail_open_records(p_viewer,false)
$fn$;
REVOKE ALL ON FUNCTION public.read_discovery_trail_open_history(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.read_discovery_trail_open_history(uuid) TO service_role;
-- A database rehearsed with the earlier 4028 proposal may still hold PUBLIC
-- execution on the folded-name expression. Preserve the signed-in writer.
REVOKE ALL ON FUNCTION public.discovery_fold_people_name(text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.discovery_fold_people_name(text) TO authenticated,service_role;
COMMIT;
