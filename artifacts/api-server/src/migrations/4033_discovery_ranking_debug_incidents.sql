-- The privileged operator records an approved ticket and its exact audience.
-- No incident or human access is granted by this migration.
BEGIN;
CREATE TABLE public.ranking_debug_incidents (
  id uuid PRIMARY KEY, approval_ref text NOT NULL UNIQUE CHECK (approval_ref ~ '^[a-zA-Z0-9][a-zA-Z0-9_./:-]{0,95}$'),
  approved_by name NOT NULL DEFAULT session_user, approved_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  surface text NOT NULL CHECK (surface IN ('discovery','pulse','compass','search','nearby','story','event','trip','profile','explore')),
  capture_until timestamptz NOT NULL, closed_at timestamptz, engineer_id uuid REFERENCES auth.users ON DELETE SET NULL,
  engineer_until timestamptz NOT NULL, reviewer_id uuid REFERENCES auth.users ON DELETE SET NULL, reviewer_until timestamptz,
  CHECK(capture_until > approved_at AND capture_until <= approved_at + interval '24 hours'),
  CHECK(engineer_until > approved_at AND engineer_until <= capture_until + interval '7 days'),
  CHECK(reviewer_until IS NULL OR reviewer_until > approved_at AND reviewer_until <= capture_until + interval '7 days')
);
CREATE TABLE public.ranking_debug_incident_subjects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), incident_id uuid NOT NULL REFERENCES public.ranking_debug_incidents ON DELETE CASCADE,
  viewer_id uuid NOT NULL REFERENCES auth.users ON DELETE CASCADE, UNIQUE(incident_id,viewer_id)
);
CREATE INDEX ranking_debug_subject_by_viewer ON public.ranking_debug_incident_subjects(viewer_id,incident_id);
CREATE TABLE public.ranking_debug_access_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, incident_id uuid NOT NULL REFERENCES public.ranking_debug_incidents,
  reader_id uuid REFERENCES auth.users ON DELETE SET NULL, read_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  granted boolean NOT NULL, returned_count integer NOT NULL DEFAULT 0 CHECK(returned_count BETWEEN 0 AND 200)
);
ALTER TABLE public.ranking_debug_incidents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ranking_debug_incident_subjects ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ranking_debug_access_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ranking_debug_incidents,public.ranking_debug_incident_subjects,public.ranking_debug_access_log FROM PUBLIC,anon,authenticated,service_role;
ALTER TABLE public.ranking_debug_samples ADD COLUMN incident_subject_id uuid REFERENCES public.ranking_debug_incident_subjects(id) ON DELETE CASCADE;
ALTER TABLE public.ranking_debug_samples ADD COLUMN replay_hash bytea;
CREATE UNIQUE INDEX ranking_debug_incident_replay ON public.ranking_debug_samples(incident_subject_id,replay_hash);
REVOKE ALL ON public.ranking_debug_samples FROM PUBLIC,anon,authenticated,service_role;
-- New samples belong to the audience row and cascade when its auth user is erased.
-- Legacy rows retain their existing auth FK and the seven-day expiry.

-- Retire the previous optional purge switch. Required retention has no toggle.
DELETE FROM public.feature_flags WHERE flag='ranking_debug_samples_purge_enabled';
CREATE POLICY ranking_debug_control_private ON public.feature_flags AS RESTRICTIVE FOR SELECT TO anon,authenticated
  USING (flag <> 'ranking_debug_incident_capture_enabled');
INSERT INTO public.feature_flags(flag,enabled) VALUES ('ranking_debug_incident_capture_enabled', false) ON CONFLICT(flag) DO NOTHING;

CREATE FUNCTION public.open_ranking_debug_incident(p_id uuid,p_approval_ref text,p_surface text,p_viewers uuid[],p_capture_until timestamptz,
  p_engineer uuid,p_engineer_until timestamptz,p_reviewer uuid DEFAULT NULL,p_reviewer_until timestamptz DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE existing public.ranking_debug_incidents%ROWTYPE; audience uuid[];
BEGIN
  SELECT array_agg(DISTINCT uid ORDER BY uid) INTO audience FROM unnest(p_viewers) uid WHERE uid IS NOT NULL;
  IF p_engineer IS NULL OR coalesce(cardinality(audience),0) NOT BETWEEN 1 AND 100
    OR (p_reviewer IS NULL) <> (p_reviewer_until IS NULL) OR p_engineer = p_reviewer
  THEN RAISE EXCEPTION 'Invalid incident grants or audience' USING ERRCODE='22023'; END IF;
  -- Serialize operator grants and enforce idempotency without extending a live or closed window.
  LOCK TABLE public.ranking_debug_incidents IN SHARE ROW EXCLUSIVE MODE;
  SELECT * INTO existing FROM public.ranking_debug_incidents WHERE id=p_id;
  IF FOUND THEN
    IF (existing.approval_ref,existing.surface,existing.capture_until,existing.engineer_id,existing.engineer_until,existing.reviewer_id,existing.reviewer_until)
      IS DISTINCT FROM (p_approval_ref,p_surface,p_capture_until,p_engineer,p_engineer_until,p_reviewer,p_reviewer_until)
      OR audience IS DISTINCT FROM (SELECT array_agg(viewer_id ORDER BY viewer_id) FROM public.ranking_debug_incident_subjects WHERE incident_id=p_id)
    THEN RAISE EXCEPTION 'The incident ID is already assigned' USING ERRCODE='23505'; END IF;
    RETURN p_id;
  END IF;
  IF EXISTS (SELECT 1 FROM public.ranking_debug_incidents i JOIN public.ranking_debug_incident_subjects s ON s.incident_id=i.id
    WHERE i.surface=p_surface AND s.viewer_id=ANY(audience) AND i.closed_at IS NULL AND i.capture_until>clock_timestamp())
  THEN RAISE EXCEPTION 'An active incident already covers this audience and surface' USING ERRCODE='23505'; END IF;
  INSERT INTO public.ranking_debug_incidents(id,approval_ref,surface,capture_until,engineer_id,engineer_until,reviewer_id,reviewer_until)
    VALUES(p_id,p_approval_ref,p_surface,p_capture_until,p_engineer,p_engineer_until,p_reviewer,p_reviewer_until);
  INSERT INTO public.ranking_debug_incident_subjects(incident_id,viewer_id) SELECT p_id,uid FROM unnest(audience) uid;
  UPDATE public.feature_flags SET enabled=true WHERE flag='ranking_debug_incident_capture_enabled';
  RETURN p_id;
END;
$$;
CREATE FUNCTION public.close_ranking_debug_incident(p_id uuid) RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
  LOCK TABLE public.ranking_debug_incidents IN SHARE ROW EXCLUSIVE MODE;
  UPDATE public.ranking_debug_incidents SET closed_at=coalesce(closed_at,clock_timestamp()) WHERE id=p_id;
  IF NOT FOUND THEN RETURN false; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.ranking_debug_incidents WHERE closed_at IS NULL AND capture_until>clock_timestamp())
  THEN UPDATE public.feature_flags SET enabled=false WHERE flag='ranking_debug_incident_capture_enabled'; END IF;
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.open_ranking_debug_incident(uuid,text,text,uuid[],timestamptz,uuid,timestamptz,uuid,timestamptz),
 public.close_ranking_debug_incident(uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.current_ranking_debug_scope(p_viewer uuid,p_surface text) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT i.id FROM public.ranking_debug_incidents i JOIN public.ranking_debug_incident_subjects s ON s.incident_id=i.id
  WHERE s.viewer_id=p_viewer AND i.surface=p_surface AND i.closed_at IS NULL AND i.approved_at<=statement_timestamp()
    AND i.capture_until>statement_timestamp() AND EXISTS(SELECT 1 FROM public.feature_flags WHERE flag='ranking_debug_incident_capture_enabled' AND enabled)
  LIMIT 1;
$$;
CREATE FUNCTION public.capture_ranking_debug_sample(p_incident uuid,p_viewer uuid,p_surface text,p_item text,p_type text,
  p_session text,p_score numeric,p_components jsonb) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE subject uuid; deadline timestamptz; safe_components jsonb; safe_type text;
BEGIN
  SELECT s.id,i.capture_until INTO subject,deadline FROM public.ranking_debug_incidents i JOIN public.ranking_debug_incident_subjects s ON s.incident_id=i.id
    WHERE i.id=p_incident AND i.surface=p_surface AND s.viewer_id=p_viewer AND i.closed_at IS NULL AND i.capture_until>clock_timestamp()
      AND i.approved_at<=clock_timestamp() FOR SHARE OF i,s;
  IF subject IS NULL OR deadline<=clock_timestamp() OR p_score IS NULL OR abs(p_score)>9999 OR p_components IS NULL OR NOT EXISTS(SELECT 1 FROM public.feature_flags WHERE flag='ranking_debug_incident_capture_enabled' AND enabled)
    OR p_item IS NULL OR length(p_item)>512 OR length(p_session)>512 OR jsonb_typeof(p_components) <> 'object' THEN RETURN false; END IF;
  safe_type := CASE WHEN p_type IN ('place','post','event','trip','person','media','circle','story','profile','trail','buddy') THEN p_type ELSE 'other' END;
  SELECT coalesce(jsonb_object_agg(key,value),'{}') INTO safe_components FROM jsonb_each(p_components)
    WHERE jsonb_typeof(value)='number' AND key IN ('viewerRelevance','contentRelevance','geographicRelevance','freshness','contentQuality',
      'qualityEngagementScore','relationshipRelevance','explorationBoost','activityBoost','newContributorBoost','returningUserBoost',
      'underexposureBoost','repetitionPenalty','fatiguePenalty','negativeFeedbackPenalty','spamPenalty');
  INSERT INTO public.ranking_debug_samples(incident_subject_id,replay_hash,content_type,surface,final_score,components,sampled_at)
    VALUES(subject,sha256(convert_to(jsonb_build_array(subject,p_item,p_session,safe_type)::text,'UTF8')),safe_type,p_surface,p_score,safe_components,clock_timestamp())
    ON CONFLICT(incident_subject_id,replay_hash) DO NOTHING;
  RETURN FOUND;
END;
$$;

CREATE FUNCTION public.read_ranking_debug_samples(p_incident uuid,p_reader uuid,p_limit integer DEFAULT 50,p_surface text DEFAULT NULL,
  p_type text DEFAULT NULL,p_version text DEFAULT NULL) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE i public.ranking_debug_incidents%ROWTYPE; grant_until timestamptz; result jsonb;
BEGIN
  SELECT * INTO i FROM public.ranking_debug_incidents WHERE id=p_incident FOR SHARE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  grant_until := CASE WHEN i.engineer_id = p_reader THEN i.engineer_until
                      WHEN i.reviewer_id = p_reader THEN i.reviewer_until END;
  IF i.closed_at IS NOT NULL OR grant_until IS NULL OR grant_until <= clock_timestamp() THEN
    INSERT INTO public.ranking_debug_access_log(incident_id,reader_id,granted) VALUES(i.id,p_reader,false);
    RETURN NULL;
  END IF;
  SELECT coalesce(jsonb_agg(masked ORDER BY sampled_at DESC),'[]'::jsonb) INTO result FROM (
    SELECT d.sampled_at, jsonb_build_object('sample_hour',date_trunc('hour',d.sampled_at),'surface',d.surface,
      'content_type',d.content_type,'ranking_version',d.ranking_version,'final_score',round(d.final_score,1),'components',d.components) AS masked
    FROM public.ranking_debug_samples d JOIN public.ranking_debug_incident_subjects s ON s.id=d.incident_subject_id
    WHERE s.incident_id=i.id AND d.sampled_at>clock_timestamp()-interval '7 days'
      AND (p_surface IS NULL OR d.surface=p_surface) AND (p_type IS NULL OR d.content_type=p_type)
      AND (p_version IS NULL OR d.ranking_version=p_version) ORDER BY d.sampled_at DESC,d.id DESC LIMIT greatest(1,least(coalesce(p_limit,50),200))
  ) recent;
  IF grant_until <= clock_timestamp() THEN
    INSERT INTO public.ranking_debug_access_log(incident_id,reader_id,granted) VALUES(i.id,p_reader,false);
    RETURN NULL;
  END IF;
  INSERT INTO public.ranking_debug_access_log(incident_id,reader_id,granted,returned_count) VALUES(i.id,p_reader,true,jsonb_array_length(result));
  RETURN result;
END;
$$;
REVOKE ALL ON FUNCTION public.current_ranking_debug_scope(uuid,text),public.capture_ranking_debug_sample(uuid,uuid,text,text,text,text,numeric,jsonb),
 public.read_ranking_debug_samples(uuid,uuid,integer,text,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.current_ranking_debug_scope(uuid,text),public.capture_ranking_debug_sample(uuid,uuid,text,text,text,text,numeric,jsonb),
 public.read_ranking_debug_samples(uuid,uuid,integer,text,text,text) TO service_role;
-- Read-time expiry is exact even during scheduler downtime. The application
-- invokes this independently of any capture or experiment flag and catches up
-- on startup. Retire scoped traveler IDs when their seven-day window is over.
CREATE FUNCTION public.purge_ranking_incident_samples() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE deleted integer;
BEGIN
  LOCK TABLE public.ranking_debug_incidents IN SHARE MODE;
  DELETE FROM public.ranking_debug_samples WHERE sampled_at <= clock_timestamp()-interval '7 days';
  GET DIAGNOSTICS deleted=ROW_COUNT;
  DELETE FROM public.ranking_debug_incident_subjects s USING public.ranking_debug_incidents i
    WHERE s.incident_id=i.id AND least(i.capture_until,coalesce(i.closed_at,i.capture_until))<=clock_timestamp()-interval '7 days';
  IF NOT EXISTS(SELECT 1 FROM public.ranking_debug_incidents WHERE closed_at IS NULL AND capture_until>clock_timestamp())
  THEN UPDATE public.feature_flags SET enabled=false WHERE flag='ranking_debug_incident_capture_enabled' AND enabled; END IF;
  RETURN deleted;
END;
$$;
REVOKE ALL ON FUNCTION public.purge_ranking_incident_samples() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.purge_ranking_incident_samples() TO service_role;
REVOKE ALL ON FUNCTION public.purge_old_ranking_debug_samples() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.purge_old_ranking_debug_samples() TO service_role;
COMMIT;
