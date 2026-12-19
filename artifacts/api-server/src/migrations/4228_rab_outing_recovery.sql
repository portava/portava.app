BEGIN;
CREATE TABLE public.rab_gap_recovery_consents (
 request_id uuid PRIMARY KEY, booking_id uuid UNIQUE NOT NULL REFERENCES public.rent_buddy_bookings, enrollment uuid NOT NULL REFERENCES public.rab_pilot_enrollments,
 traveler uuid NOT NULL, approved_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.rab_gap_recovery_consents ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rab_gap_recovery_consents FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.rab_gap_recovery_consents TO service_role;
CREATE OR REPLACE FUNCTION public.rab_gap_scope_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE m public.rab_pilot_markets; parent public.rab_gap_recovery_consents;
BEGIN
 SELECT * INTO parent FROM public.rab_gap_recovery_consents WHERE request_id=NEW.request_id;
 SELECT pm.* INTO m FROM public.rab_trial_participants p JOIN public.rab_pilot_enrollments e ON e.participant=p.id
 JOIN public.rab_pilot_markets pm ON pm.id=p.market_id WHERE e.id=coalesce(parent.enrollment,NEW.request_id) AND e.arm='gap' AND e.trip_id=NEW.trip_id
 AND (parent.booking_id IS NOT NULL OR e.window_id=NEW.window_id) AND e.traveler=(SELECT traveler_id FROM public.rent_buddy_requests WHERE id=NEW.request_id);
 IF NOT FOUND OR lower(NEW.shared->>'city')<>lower(m.market) OR NEW.shared->>'service'<>m.service OR NEW.opens_at<m.begins_at OR NEW.return_by>m.ends_at OR
   (NEW.shared->>'areaLat')::numeric IS DISTINCT FROM round(m.area_lat,1) OR (NEW.shared->>'areaLng')::numeric IS DISTINCT FROM round(m.area_lng,1)
 THEN RAISE EXCEPTION 'gap_unavailable'; END IF;
 IF parent.booking_id IS NULL THEN UPDATE public.rab_pilot_enrollments SET request_id=NEW.request_id WHERE id=NEW.request_id; END IF;
 RETURN NEW;
END $$;
CREATE FUNCTION public.rab_reopen_gap(p_actor uuid,p_booking uuid,p_version bigint,p_window text,p_start timestamptz,p_return timestamptz,p_shared jsonb)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE b public.rent_buddy_bookings; e uuid; rid uuid;
BEGIN
 SELECT * INTO STRICT b FROM public.rent_buddy_bookings WHERE id=p_booking AND traveler_id=p_actor FOR UPDATE;
 IF b.rab_gap_receipt IS NULL OR b.started_at IS NOT NULL OR b.status NOT IN ('cancelled','cancelled_by_buddy','cancelled_by_traveler') THEN RAISE EXCEPTION 'gap_unavailable'; END IF;
 SELECT coalesce(c.enrollment,b.request_id) INTO e FROM (SELECT 1) dummy LEFT JOIN public.rab_gap_recovery_consents c ON c.request_id=b.request_id;
 INSERT INTO public.rab_gap_recovery_consents VALUES(gen_random_uuid(),p_booking,e,p_actor,now()) ON CONFLICT(booking_id) DO NOTHING;
 SELECT request_id INTO STRICT rid FROM public.rab_gap_recovery_consents WHERE booking_id=p_booking;
 RETURN public.rab_open_gap(p_actor,rid,b.trip_id,p_version,p_window,p_start,p_return,p_shared);
END $$;
REVOKE ALL ON FUNCTION public.rab_reopen_gap(uuid,uuid,bigint,text,timestamptz,timestamptz,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_reopen_gap(uuid,uuid,bigint,text,timestamptz,timestamptz,jsonb) TO service_role;
COMMIT;
