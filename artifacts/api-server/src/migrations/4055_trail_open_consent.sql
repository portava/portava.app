BEGIN;

INSERT INTO public.feature_flags(flag,enabled,description) VALUES
  ('discovery_trail_open_privacy_approved',false,'Privacy approval for signed-in intentional Trail opens. Requires the rollout flag and separate traveler consent.'),
  ('discovery_place_dwell_privacy_approved',false,'Place-view duration collection is closed pending separate approved notice and traveler consent.')
ON CONFLICT (flag) DO NOTHING;

-- Opening the place-dwell gate requires a later migration implementing its
-- own approved notice, per-viewer controls and duration bands.
DO $$ BEGIN
 IF NOT EXISTS(SELECT FROM pg_catalog.pg_constraint WHERE conname='discovery_place_dwell_pending_privacy' AND conrelid='public.feature_flags'::regclass) THEN
   ALTER TABLE public.feature_flags ADD CONSTRAINT discovery_place_dwell_pending_privacy CHECK(flag<>'discovery_place_dwell_privacy_approved' OR enabled IS NOT TRUE);
 END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.discovery_trail_open_preferences (
  viewer_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT false,
  consent_version uuid NOT NULL DEFAULT gen_random_uuid()
);
-- The digest makes brief network retries idempotent. No session, coordinates,
-- duration, source, device, or raw client event ID is retained.
CREATE TABLE IF NOT EXISTS public.discovery_trail_open_history (
  event_digest bytea PRIMARY KEY CHECK (octet_length(event_digest)=32),
  viewer_id uuid NOT NULL REFERENCES public.discovery_trail_open_preferences(viewer_id) ON DELETE CASCADE,
  trail_id uuid NOT NULL REFERENCES public.trails(id) ON DELETE CASCADE,
  opened_at timestamptz NOT NULL DEFAULT statement_timestamp()
);
CREATE INDEX IF NOT EXISTS idx_trail_open_viewer_time ON public.discovery_trail_open_history(viewer_id,opened_at DESC);
CREATE INDEX IF NOT EXISTS idx_trail_open_expiry ON public.discovery_trail_open_history(opened_at);
ALTER TABLE public.discovery_trail_open_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.discovery_trail_open_history ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.discovery_trail_open_preferences,public.discovery_trail_open_history FROM PUBLIC,anon,authenticated,service_role;

-- Previously emitted shared telemetry lacks this consent. Keep these signals
-- out of the shared ranking corpus and prevent an older API from recreating it.
CREATE OR REPLACE FUNCTION public.guard_discovery_private_view_events()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $fn$
BEGIN
  RAISE EXCEPTION 'private viewing telemetry cannot be written here' USING ERRCODE='insufficient_privilege';
END;
$fn$;
REVOKE ALL ON FUNCTION public.guard_discovery_private_view_events() FROM PUBLIC,anon,authenticated,service_role;
DROP TRIGGER IF EXISTS discovery_private_view_events ON public.rank_events;
CREATE TRIGGER discovery_private_view_events BEFORE INSERT OR UPDATE OF event_type ON public.rank_events
  FOR EACH ROW WHEN (NEW.event_type IN ('trail_open','place_dwell')) EXECUTE FUNCTION public.guard_discovery_private_view_events();
DELETE FROM public.rank_events WHERE event_type='trail_open';

CREATE OR REPLACE FUNCTION public.discovery_trail_open_available()
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $fn$
  SELECT count(*)=2 FROM public.feature_flags WHERE flag IN ('discovery_trail_open_telemetry_enabled','discovery_trail_open_privacy_approved') AND enabled
$fn$;
REVOKE ALL ON FUNCTION public.discovery_trail_open_available() FROM PUBLIC,anon,authenticated,service_role;

-- The API supplies the authenticated traveler, never a body-supplied identity.
-- Serialize consent changes, clearing and collection on the same preference.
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
    'hasHistory',EXISTS(SELECT FROM public.discovery_trail_open_history WHERE viewer_id=p_viewer AND opened_at>statement_timestamp()-interval '720 hours'));
END;
$fn$;

CREATE OR REPLACE FUNCTION public.record_discovery_trail_open(p_viewer uuid,p_trail uuid,p_event uuid,p_version uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE n integer; pref public.discovery_trail_open_preferences%ROWTYPE;
BEGIN
  IF p_viewer IS NULL OR p_trail IS NULL OR p_event IS NULL OR p_version IS NULL THEN RETURN 'paused'; END IF;
  -- A rollout withdrawal serializes with the insert. Both switches must be on.
  PERFORM 1 FROM public.feature_flags WHERE flag IN ('discovery_trail_open_telemetry_enabled','discovery_trail_open_privacy_approved') AND enabled ORDER BY flag FOR SHARE;
  GET DIAGNOSTICS n=ROW_COUNT;
  IF n<>2 THEN RETURN 'disabled'; END IF;
  SELECT * INTO pref FROM public.discovery_trail_open_preferences WHERE viewer_id=p_viewer FOR UPDATE;
  IF NOT FOUND OR NOT pref.enabled OR pref.consent_version<>p_version THEN RETURN 'paused'; END IF;
  PERFORM 1 FROM public.trails WHERE id=p_trail AND lifecycle_status<>'archived' AND (review_state='approved' OR created_by=p_viewer) FOR SHARE;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;
  INSERT INTO public.discovery_trail_open_history(event_digest,viewer_id,trail_id)
  VALUES(sha256(uuid_send(p_version)||uuid_send(p_event)||uuid_send(p_trail)),p_viewer,p_trail)
  ON CONFLICT(event_digest) DO NOTHING;
  GET DIAGNOSTICS n=ROW_COUNT;
  RETURN CASE WHEN n=1 THEN 'recorded' ELSE 'duplicate' END;
END;
$fn$;

-- Only this read can serve a history. Expired rows, hidden Trails, paused
-- histories and unreleased data are unavailable even if cleanup was delayed.
CREATE OR REPLACE FUNCTION public.read_discovery_trail_open_history(p_viewer uuid)
RETURNS TABLE(trail_id uuid,opened_at timestamptz) LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $fn$
  SELECT h.trail_id,h.opened_at FROM public.discovery_trail_open_history h
  JOIN public.discovery_trail_open_preferences p ON p.viewer_id=h.viewer_id AND p.enabled
  JOIN public.trails t ON t.id=h.trail_id AND t.lifecycle_status<>'archived' AND (t.review_state='approved' OR t.created_by=p_viewer)
  WHERE h.viewer_id=p_viewer AND h.opened_at>statement_timestamp()-interval '720 hours' AND public.discovery_trail_open_available()
  ORDER BY h.opened_at DESC,h.event_digest
$fn$;

CREATE OR REPLACE FUNCTION public.prune_discovery_trail_open_history()
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE n bigint;
BEGIN
  DELETE FROM public.discovery_trail_open_history WHERE opened_at<=statement_timestamp()-interval '720 hours';
  GET DIAGNOSTICS n=ROW_COUNT;
  RETURN n;
END;
$fn$;
REVOKE ALL ON FUNCTION public.discovery_trail_open_privacy(uuid,text),public.record_discovery_trail_open(uuid,uuid,uuid,uuid),
 public.read_discovery_trail_open_history(uuid),public.prune_discovery_trail_open_history() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.discovery_trail_open_privacy(uuid,text),public.record_discovery_trail_open(uuid,uuid,uuid,uuid),
 public.read_discovery_trail_open_history(uuid),public.prune_discovery_trail_open_history() TO service_role;
COMMIT;
