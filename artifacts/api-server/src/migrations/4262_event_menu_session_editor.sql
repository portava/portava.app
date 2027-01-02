BEGIN;
-- Read the current command for compare-and-replace, including after a lost
-- response or a restart. The editor and ranker use the same half-open window.
CREATE FUNCTION public.event_menu_session_editor(p_viewer uuid,p_device uuid,p_surface text,p_trip uuid,p_city text,p_search text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
WITH authorized AS (
 SELECT floor(extract(epoch FROM statement_timestamp())) AS now_s
 WHERE p_device IS NOT NULL AND (
 (p_surface='pulse' AND p_trip IS NULL) OR
 (p_surface='trip_planning' AND EXISTS (
   SELECT FROM public.trip_members m JOIN public.trips t ON t.id=m.trip_id
   WHERE m.trip_id=p_trip AND m.user_id=p_viewer AND m.status='accepted' AND m.role IN ('owner','member')
   AND m.permissions->>'access' IS DISTINCT FROM 'retained_record_only' AND lower(t.destination_city)=lower(p_city))))
), current_terms AS (
 SELECT c.id,c.session_id,c.origin,pl.name AS origin_name,c.starts_s,c.ends_s,c.until_s,c.party,c.budget_minor,c.currency,
   c.menu_size,c.interests,c.requirements,c.hidden_ids
 FROM authorized a JOIN public.event_menu_contexts c ON c.viewer=p_viewer AND c.device_session=p_device
 LEFT JOIN public.places pl ON pl.id=c.origin AND lower(pl.city)=lower(p_city)
   AND pl.status='active' AND pl.merged_into_place_id IS NULL
 WHERE c.surface=p_surface AND c.trip IS NOT DISTINCT FROM p_trip AND lower(c.city)=lower(p_city)
 AND c.observed_s<=a.now_s AND a.now_s<least(c.until_s,c.ends_s)
), origins AS (
 SELECT p.id,p.name FROM public.places p CROSS JOIN authorized WHERE lower(p.city)=lower(p_city)
 AND p.status='active' AND p.merged_into_place_id IS NULL AND strpos(lower(p.name),lower(p_search))>0
 ORDER BY lower(p.name),p.id LIMIT 20
)
SELECT CASE WHEN NOT EXISTS(SELECT FROM authorized) THEN jsonb_build_object('error','forbidden')
 WHEN (SELECT count(*) FROM current_terms)>1 THEN jsonb_build_object('error','conflict')
 ELSE jsonb_build_object('current',(SELECT to_jsonb(c) FROM current_terms c),'origins',
 coalesce((SELECT jsonb_agg(to_jsonb(o) ORDER BY lower(o.name),o.id) FROM origins o),'[]'::jsonb)) END;
$$;
REVOKE ALL ON FUNCTION public.event_menu_session_editor(uuid,uuid,text,uuid,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.event_menu_session_editor(uuid,uuid,text,uuid,text,text) TO service_role;
CREATE FUNCTION public.event_menu_consent_editor(p_viewer uuid,p_surface text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 SELECT jsonb_build_object('historyEnabled',EXISTS(SELECT FROM public.compass_settings WHERE user_id=p_viewer AND use_history),
   'grant',(SELECT jsonb_build_object('receipt',receipt,'granted_s',granted_s,'until_s',until_s,'revoked_at',revoked_at)
   FROM public.event_menu_history_grants WHERE viewer=p_viewer AND surface=p_surface));
$$;
REVOKE ALL ON FUNCTION public.event_menu_consent_editor(uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.event_menu_consent_editor(uuid,text) TO service_role;
COMMIT;
