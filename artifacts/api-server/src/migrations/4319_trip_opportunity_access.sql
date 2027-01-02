BEGIN;
-- The existing session owns all requirement text. Only explicit opt-in on that
-- command permits its use for a group. Replacing the session defaults to private.
ALTER TABLE public.event_menu_contexts ADD COLUMN share_access boolean NOT NULL DEFAULT false
  CHECK (NOT share_access OR (surface='trip_planning' AND trip IS NOT NULL));

CREATE FUNCTION public.publish_trip_access_session(p_kind text,p_actor uuid,p_device uuid,p_command uuid,p jsonb)
RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE result text;
BEGIN
 IF p_kind IS DISTINCT FROM 'session' OR p->>'surface' IS DISTINCT FROM 'trip_planning'
   OR p->'share_access' IS DISTINCT FROM 'true'::jsonb OR jsonb_array_length(p->'requirements') NOT BETWEEN 1 AND 32
 THEN RETURN 'invalid'; END IF;
 PERFORM 1 FROM public.trip_members WHERE trip_id=(p->>'trip')::uuid AND user_id=p_actor
   AND status='accepted' AND role IN ('owner','member') AND permissions->>'access' IS DISTINCT FROM 'retained_record_only' FOR SHARE;
 IF NOT FOUND THEN RETURN 'forbidden'; END IF;
 result:=public.publish_event_menu(p_kind,p_actor,p_device,p_command,p);
 IF result='published' THEN
   UPDATE public.event_menu_contexts SET share_access=true WHERE id=p_command AND viewer=p_actor AND device_session=p_device;
   IF NOT FOUND THEN RAISE EXCEPTION 'Session changed'; END IF;
 END IF;
 RETURN result;
END; $$;
REVOKE ALL ON FUNCTION public.publish_trip_access_session(text,uuid,uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.publish_trip_access_session(text,uuid,uuid,uuid,jsonb) TO service_role;

-- Leaving and rejoining cannot restore the old decision, even on receipt replay.
CREATE FUNCTION public.revoke_trip_opportunity_access() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public AS $$
BEGIN
 IF TG_OP='DELETE' OR OLD.status IS DISTINCT FROM NEW.status OR OLD.role IS DISTINCT FROM NEW.role
    OR OLD.permissions IS DISTINCT FROM NEW.permissions OR OLD.user_id IS DISTINCT FROM NEW.user_id
    OR OLD.trip_id IS DISTINCT FROM NEW.trip_id THEN
   UPDATE public.event_menu_contexts SET share_access=false WHERE trip=OLD.trip_id AND viewer=OLD.user_id AND share_access;
 END IF;
 RETURN NULL;
END; $$;
REVOKE ALL ON FUNCTION public.revoke_trip_opportunity_access() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER revoke_trip_opportunity_access AFTER DELETE OR UPDATE ON public.trip_members
FOR EACH ROW EXECUTE FUNCTION public.revoke_trip_opportunity_access();

DO $$
DECLARE editor text:=pg_get_functiondef('public.event_menu_session_editor(uuid,uuid,text,uuid,text,text)'::regprocedure);
BEGIN
 IF strpos(editor,'c.requirements,c.hidden_ids')=0 THEN RAISE EXCEPTION 'Session editor changed'; END IF;
 EXECUTE replace(editor,'c.requirements,c.hidden_ids','c.requirements,c.hidden_ids,c.share_access');
END; $$;

CREATE VIEW public.trip_opportunity_access WITH (security_invoker=true) AS
 SELECT c.trip,c.viewer,c.starts_s,c.ends_s,c.requirements
 FROM public.event_menu_contexts c JOIN public.trip_members m ON m.user_id=c.viewer AND m.trip_id=c.trip
 JOIN public.trips t ON t.id=c.trip AND lower(t.destination_city)=lower(c.city)
 JOIN public.profiles u ON u.id=c.viewer AND u.account_status='active'
 WHERE c.share_access AND c.surface='trip_planning' AND m.status='accepted' AND m.role IN ('owner','member')
 AND m.permissions->>'access' IS DISTINCT FROM 'retained_record_only'
 AND c.observed_s<=extract(epoch FROM statement_timestamp())
 AND least(c.until_s,c.ends_s)>extract(epoch FROM statement_timestamp())
 AND NOT EXISTS(SELECT FROM public.user_account_states a WHERE a.user_id=c.viewer AND a.state IN ('suspended','banned')
    AND (a.expires_at IS NULL OR a.expires_at>statement_timestamp()));

CREATE VIEW public.trip_opportunity_place_access WITH (security_invoker=true) AS
 SELECT v.place_id,v.terms->'requirements' verified,(v.terms->>'party')::int party,
   (v.terms->>'available_from_s')::bigint starts_s,(v.terms->>'available_until_s')::bigint ends_s
 FROM public.discovery_menu_visits v JOIN public.places p ON p.id=v.place_id AND p.updated_at=v.place_version AND p.updated_at=v.object_version
 WHERE v.kind='place' AND v.terms->>'safety'='PASS' AND p.status='active' AND p.merged_into_place_id IS NULL
 AND v.terms->>'availability'='PASS' AND (v.terms->>'capacity')::int >= (v.terms->>'party')::int
 AND public.canonical_place_is_visible(p.id)
 AND (v.terms->>'observed_s')::bigint<=extract(epoch FROM statement_timestamp())
 AND (v.terms->>'until_s')::bigint>extract(epoch FROM statement_timestamp())
 AND NOT EXISTS (SELECT FROM public.hidden_gems g WHERE public.roam_gem_place_key(g)=p.id AND g.sensitivity_level IS DISTINCT FROM 'public');
REVOKE ALL ON public.trip_opportunity_access,public.trip_opportunity_place_access FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.trip_opportunity_access,public.trip_opportunity_place_access TO service_role;
COMMIT;
