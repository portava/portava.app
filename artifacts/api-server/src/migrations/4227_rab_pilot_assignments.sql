BEGIN;
CREATE TABLE public.rab_pilot_markets (
 id uuid PRIMARY KEY, market text NOT NULL,service text NOT NULL,area_lat numeric NOT NULL CHECK(area_lat BETWEEN -90 AND 90),
 area_lng numeric NOT NULL CHECK(area_lng BETWEEN -180 AND 180),radius_km numeric NOT NULL CHECK(radius_km>0 AND radius_km<=100),
 begins_at timestamptz NOT NULL,ends_at timestamptz NOT NULL CHECK(ends_at>begins_at),approval_reference text NOT NULL CHECK(length(trim(approval_reference))>0)
);
CREATE TABLE public.rab_trial_participants (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),market_id uuid NOT NULL REFERENCES public.rab_pilot_markets,traveler uuid NOT NULL,
 experiment text NOT NULL CHECK(experiment IN ('gap','introduction')),arm text NOT NULL CHECK(arm IN ('invitation','ordinary')),
 assigned_at timestamptz NOT NULL DEFAULT now(),UNIQUE(market_id,traveler,experiment)
);
ALTER TABLE public.rab_pilot_enrollments ADD COLUMN participant uuid REFERENCES public.rab_trial_participants;
ALTER TABLE public.rab_pilot_enrollments DROP CONSTRAINT rab_pilot_enrollments_traveler_trip_id_window_id_key, ADD UNIQUE(participant,trip_id,window_id);
CREATE TABLE public.rab_proposal_effort (
 id uuid PRIMARY KEY, request_id uuid NOT NULL REFERENCES public.rab_gap_briefs, buddy_id uuid NOT NULL REFERENCES public.rent_buddy_profiles,
 seconds integer NOT NULL CHECK(seconds BETWEEN 0 AND 86400),outcome text NOT NULL CHECK(outcome IN ('submitted','abandoned')),
 recorded_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.rab_pilot_markets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rab_trial_participants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rab_proposal_effort ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rab_pilot_markets,public.rab_trial_participants,public.rab_proposal_effort FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.rab_pilot_markets,public.rab_trial_participants TO service_role;
GRANT SELECT,INSERT ON public.rab_proposal_effort TO service_role;
CREATE FUNCTION public.rab_trial_assign(p_actor uuid,p_trip uuid,p_window text,p_experiment text,p_start timestamptz DEFAULT NULL,p_end timestamptz DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE tr public.trips; m public.rab_pilot_markets; part public.rab_trial_participants; e public.rab_pilot_enrollments;
BEGIN
 SELECT * INTO STRICT tr FROM public.trips WHERE id=p_trip;
 IF NOT (tr.owner_id=p_actor OR EXISTS(SELECT FROM public.trip_members WHERE trip_id=tr.id AND user_id=p_actor AND status='accepted')) THEN RAISE EXCEPTION 'gap_unavailable'; END IF;
 SELECT * INTO m FROM public.rab_pilot_markets pm WHERE lower(pm.market)=lower(tr.destination_city) AND
   public.rab_rescue_now()>=pm.begins_at AND public.rab_rescue_now()<pm.ends_at AND tr.destination_lat IS NOT NULL AND tr.destination_lng IS NOT NULL AND
   12742*asin(sqrt(least(1.0,power(sin(radians(tr.destination_lat-pm.area_lat)/2),2)+cos(radians(tr.destination_lat))*cos(radians(pm.area_lat))*power(sin(radians(tr.destination_lng-pm.area_lng)/2),2))))<=pm.radius_km
   AND (p_experiment='introduction' OR (p_start IS NOT NULL AND p_end IS NOT NULL AND p_end<=pm.ends_at AND p_end>greatest(p_start,pm.begins_at,public.rab_rescue_now())))
   AND EXISTS(SELECT FROM public.rab_radar_preferences rp WHERE rp.enabled AND pm.service=ANY(rp.services) AND public.rab_provider_scope(rp.buddy_id,pm.market,pm.service))
   ORDER BY pm.begins_at DESC,pm.id LIMIT 1;
 IF NOT FOUND THEN RETURN NULL; END IF;
 INSERT INTO public.rab_trial_participants(market_id,traveler,experiment,arm) VALUES(m.id,p_actor,p_experiment,CASE WHEN random()<0.5 THEN 'invitation' ELSE 'ordinary' END)
  ON CONFLICT(market_id,traveler,experiment) DO NOTHING;
 SELECT * INTO STRICT part FROM public.rab_trial_participants WHERE market_id=m.id AND traveler=p_actor AND experiment=p_experiment;
 IF p_experiment='gap' THEN
   INSERT INTO public.rab_pilot_enrollments(id,traveler,trip_id,window_id,arm,participant)
     VALUES(gen_random_uuid(),p_actor,tr.id,p_window,CASE WHEN part.arm='invitation' THEN 'gap' ELSE 'ordinary' END,part.id)
     ON CONFLICT(participant,trip_id,window_id) DO NOTHING;
   SELECT * INTO STRICT e FROM public.rab_pilot_enrollments WHERE participant=part.id AND trip_id=tr.id AND window_id=p_window;
   RETURN jsonb_build_object('id',e.id,'arm',e.arm,'request_id',e.request_id,'market',m.market,'service',m.service,'areaLat',m.area_lat,'areaLng',m.area_lng);
 END IF;
 RETURN jsonb_build_object('id',part.id,'arm',part.arm);
END $$;
CREATE FUNCTION public.rab_gap_scope_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE m public.rab_pilot_markets;
BEGIN
 SELECT pm.* INTO m FROM public.rab_trial_participants p JOIN public.rab_pilot_enrollments e ON e.participant=p.id
 JOIN public.rab_pilot_markets pm ON pm.id=p.market_id WHERE e.id=NEW.request_id AND e.arm='gap' AND e.trip_id=NEW.trip_id AND e.window_id=NEW.window_id
 AND e.traveler=(SELECT traveler_id FROM public.rent_buddy_requests WHERE id=NEW.request_id);
 IF NOT FOUND OR lower(NEW.shared->>'city')<>lower(m.market) OR NEW.shared->>'service'<>m.service OR NEW.opens_at<m.begins_at OR NEW.return_by>m.ends_at OR
   (NEW.shared->>'areaLat')::numeric IS DISTINCT FROM round(m.area_lat,1) OR (NEW.shared->>'areaLng')::numeric IS DISTINCT FROM round(m.area_lng,1)
 THEN RAISE EXCEPTION 'gap_unavailable'; END IF;
 UPDATE public.rab_pilot_enrollments SET request_id=NEW.request_id WHERE id=NEW.request_id;
 RETURN NEW;
END $$;
CREATE TRIGGER rab_gap_scope_guard BEFORE INSERT ON public.rab_gap_briefs FOR EACH ROW EXECUTE FUNCTION public.rab_gap_scope_guard();
REVOKE ALL ON FUNCTION public.rab_trial_assign(uuid,uuid,text,text,timestamptz,timestamptz),public.rab_gap_scope_guard() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_trial_assign(uuid,uuid,text,text,timestamptz,timestamptz) TO service_role;
COMMIT;
