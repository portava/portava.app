BEGIN;
INSERT INTO public.feature_flags(flag,enabled) VALUES('roam_watch_planning_enabled',false),('roam_watch_exploration_enabled',false) ON CONFLICT DO NOTHING;
CREATE TABLE public.roam_watch_selections(viewer uuid REFERENCES public.profiles ON DELETE CASCADE,session_key text NOT NULL,
 city text NOT NULL,selected_at timestamptz NOT NULL,expires_at timestamptz NOT NULL,cleared boolean NOT NULL DEFAULT false,PRIMARY KEY(viewer,session_key));
ALTER TABLE public.roam_watch_selections ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.roam_watch_selections FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.roam_watch_selection(actor uuid,watch_session text,op text,chosen_city text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE choice public.roam_watch_selections;t timestamptz:=clock_timestamp(); enabled boolean;explore boolean;
BEGIN
 IF length(watch_session) NOT BETWEEN 1 AND 160 THEN RETURN '{"error":"invalid_session"}';END IF;
 IF op='clear' THEN
  INSERT INTO public.roam_watch_selections VALUES(actor,watch_session,lower(btrim(chosen_city)),t,t+interval '15 minutes',true)
  ON CONFLICT(viewer,session_key) DO UPDATE SET cleared=true;
  RETURN '{"selection":null}';END IF;
 SELECT count(*)=2 INTO enabled FROM public.feature_flags WHERE flag IN ('roam_v2_for_you_enabled','roam_watch_planning_enabled') AND feature_flags.enabled;
 SELECT EXISTS(SELECT FROM public.feature_flags WHERE flag='roam_watch_exploration_enabled' AND feature_flags.enabled) INTO explore;
 IF op='choose' THEN
  IF NOT enabled THEN RETURN '{"error":"planning_unavailable"}';END IF;
  IF nullif(btrim(chosen_city),'') IS NULL THEN RETURN '{"error":"invalid_selection"}';END IF;
  DELETE FROM public.roam_watch_selections WHERE viewer=actor AND expires_at<=t;
  INSERT INTO public.roam_watch_selections VALUES(actor,watch_session,lower(btrim(chosen_city)),t,t+interval '15 minutes')
  ON CONFLICT(viewer,session_key) DO NOTHING;
 ELSIF op<>'read' THEN RETURN '{"error":"invalid_action"}';END IF;
 SELECT * INTO choice FROM public.roam_watch_selections WHERE viewer=actor AND session_key=watch_session AND city=lower(btrim(chosen_city)) AND selected_at<=t AND t<expires_at AND enabled AND NOT cleared;
 IF op='choose' AND NOT FOUND THEN RETURN '{"error":"review_selection_again"}'; END IF;
 RETURN jsonb_build_object('explore',explore,'selection',CASE WHEN choice.viewer IS NULL THEN NULL ELSE
 jsonb_build_object('viewer',actor,'session',watch_session,'city',choice.city,'trip',NULL,'selectedAt',floor(extract(epoch FROM choice.selected_at)),'expiresAt',floor(extract(epoch FROM choice.expires_at))) END);
END $$;
REVOKE ALL ON FUNCTION public.roam_watch_selection(uuid,text,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.roam_watch_selection(uuid,text,text,text) TO service_role;
COMMIT;
