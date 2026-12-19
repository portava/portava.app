BEGIN;
CREATE TABLE public.rab_radar_preferences (
 buddy_id uuid PRIMARY KEY REFERENCES public.rent_buddy_profiles, enabled boolean NOT NULL, notify boolean NOT NULL DEFAULT false,
 radius_km integer NOT NULL CHECK(radius_km BETWEEN 1 AND 100), zone text NOT NULL, opens time NOT NULL, closes time NOT NULL,
 services text[] NOT NULL, daily_limit integer NOT NULL CHECK(daily_limit BETWEEN 0 AND 10)
);
CREATE TABLE public.rab_radar_deliveries (
 buddy_id uuid NOT NULL REFERENCES public.rent_buddy_profiles, request_id uuid NOT NULL REFERENCES public.rent_buddy_requests,
 delivered_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(buddy_id,request_id)
);
CREATE TABLE public.rab_staffing_cases (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), market text NOT NULL, service text NOT NULL, month date NOT NULL,
 demand_count integer NOT NULL, owner_id uuid NOT NULL, action text NOT NULL, state text NOT NULL DEFAULT 'open' CHECK(state IN ('open','completed')),
 created_at timestamptz NOT NULL DEFAULT now(), completed_at timestamptz, UNIQUE(market,service,month)
);
ALTER TABLE public.rab_radar_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rab_radar_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rab_staffing_cases ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rab_radar_preferences,public.rab_radar_deliveries,public.rab_staffing_cases FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT,UPDATE ON public.rab_radar_preferences,public.rab_staffing_cases TO service_role;
GRANT SELECT,INSERT ON public.rab_radar_deliveries TO service_role;
DROP POLICY IF EXISTS rb_requests_read ON public.rent_buddy_requests;
REVOKE INSERT,UPDATE,DELETE ON public.rent_buddy_offers FROM authenticated,anon;
CREATE FUNCTION public.rab_radar_visible(p_buddy uuid,p_request uuid DEFAULT NULL)
RETURNS SETOF public.rent_buddy_requests LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT r.* FROM public.rent_buddy_requests r JOIN public.rent_buddy_profiles b ON b.id=p_buddy
 JOIN public.rab_radar_preferences pref ON pref.buddy_id=b.id AND pref.enabled
 WHERE (r.category<>'nightlife' OR b.nightlife_approved OR b.nightlife_admin_approved) AND (r.category<>'arrival' OR b.arrival_approved) AND (coalesce(r.group_size,1)<=1 OR b.group_approved)
   AND (p_request IS NULL OR r.id=p_request) AND b.user_id<>r.traveler_id AND r.status='open' AND NOT coalesce(r.policy_flag,false)
   AND r.expires_at>public.rab_rescue_now() AND lower(b.city)=lower(r.city) AND r.category=ANY(pref.services)
   AND public.rab_provider_scope(b.id,r.city,r.category) AND (r.country_code IS NULL OR lower(b.country)=lower(r.country_code))
   AND (r.language_needed IS NULL OR r.language_needed=ANY(b.languages)) AND coalesce(r.group_size,1)<=coalesce(b.max_group_size,1)
   AND NOT EXISTS(SELECT FROM public.blocks WHERE (blocker_id,blocked_id) IN ((b.user_id,r.traveler_id),(r.traveler_id,b.user_id)))
   AND NOT EXISTS(SELECT FROM public.rent_buddy_launch_controls l WHERE lower(l.city)=lower(r.city) AND (l.category IS NULL OR l.category=r.category) AND (NOT l.enabled OR l.waitlist_only))
   AND r.lat BETWEEN -90 AND 90 AND r.lng BETWEEN -180 AND 180 AND b.meetup_base_lat BETWEEN -90 AND 90 AND b.meetup_base_lng BETWEEN -180 AND 180
   AND 12742*asin(sqrt(least(1.0,power(sin(radians(r.lat-b.meetup_base_lat)/2),2)+cos(radians(r.lat))*cos(radians(b.meetup_base_lat))*power(sin(radians(r.lng-b.meetup_base_lng)/2),2))))<=pref.radius_km
   AND (r.desired_date IS NULL OR r.desired_date>=(public.rab_rescue_now() AT TIME ZONE pref.zone)::date)
   AND NOT EXISTS(SELECT FROM public.buddy_availability_exceptions a WHERE a.buddy_id=b.id AND r.desired_date BETWEEN a.exception_date AND coalesce(a.end_date,a.exception_date))
   AND NOT EXISTS(SELECT FROM public.rent_buddy_availability a WHERE a.buddy_id=b.id AND a.date=r.desired_date AND NOT a.is_available)
   AND (r.desired_date IS NULL OR r.desired_time IS NULL OR ((r.desired_date+r.desired_time) AT TIME ZONE pref.zone)>=public.rab_rescue_now()+coalesce(b.min_notice_hours,0)*interval '1 hour')
   AND NOT EXISTS(SELECT FROM public.rent_buddy_bookings bk WHERE bk.buddy_id=b.id AND bk.status IN ('scheduled','confirmed','in_progress') AND
    r.desired_date IS NOT NULL AND r.desired_time IS NOT NULL AND bk.rab_starts_at<((r.desired_date+r.desired_time) AT TIME ZONE pref.zone)+make_interval(mins=>r.duration_minutes)
    AND bk.rab_starts_at+bk.duration_h*interval '1 hour'>((r.desired_date+r.desired_time) AT TIME ZONE pref.zone))
 ORDER BY r.expires_at,r.id;
$$;
CREATE FUNCTION public.rab_radar_claim(p_request uuid) RETURNS TABLE(id uuid,user_id uuid,expo_push_token text)
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE pref public.rab_radar_preferences; t time; stamp timestamptz:=public.rab_rescue_now();
BEGIN
 FOR pref IN SELECT s.* FROM public.rab_radar_preferences s JOIN public.rent_buddy_profiles b ON b.id=s.buddy_id
   JOIN public.rent_buddy_requests r ON r.id=p_request AND lower(r.city)=lower(b.city)
   WHERE s.enabled AND s.notify AND s.daily_limit>0 ORDER BY s.buddy_id FOR UPDATE OF s LOOP
   t:=(stamp AT TIME ZONE pref.zone)::time;
   IF pref.opens<>pref.closes AND (CASE WHEN pref.opens<pref.closes THEN t<pref.opens OR t>=pref.closes ELSE t>=pref.closes AND t<pref.opens END) THEN CONTINUE; END IF;
   IF NOT EXISTS(SELECT FROM public.rab_radar_visible(pref.buddy_id,p_request)) OR
     (SELECT count(*) FROM public.rab_radar_deliveries d WHERE d.buddy_id=pref.buddy_id AND
      (d.delivered_at AT TIME ZONE pref.zone)::date=(stamp AT TIME ZONE pref.zone)::date)>=pref.daily_limit THEN CONTINUE; END IF;
   INSERT INTO public.rab_radar_deliveries VALUES(pref.buddy_id,p_request,stamp) ON CONFLICT DO NOTHING;
   IF FOUND THEN RETURN QUERY SELECT b.id,b.user_id,b.expo_push_token FROM public.rent_buddy_profiles b WHERE b.id=pref.buddy_id; END IF;
 END LOOP;
END $$;
CREATE FUNCTION public.rab_unmet_demand(p_month date) RETURNS TABLE(market text,service text,travelers bigint)
LANGUAGE sql STABLE SET search_path=pg_catalog,public SET timezone='UTC' AS $$
 WITH signals AS (
 SELECT lower(city) market,category service,traveler_id who,created_at FROM public.rent_buddy_requests WHERE NOT coalesce(policy_flag,false)
   AND (status='expired' OR status='open' AND expires_at<=public.rab_rescue_now())
 UNION ALL SELECT lower(city),category,user_id,created_at FROM public.rent_buddy_waitlist WHERE status IN ('active','waiting','pending','notified'))
 SELECT s.market,s.service,count(DISTINCT who) FROM signals s WHERE p_month=date_trunc('month',p_month)::date AND created_at>=p_month
   AND created_at<p_month+interval '1 month' AND p_month+interval '1 month'<=public.rab_rescue_now() AND s.service IS NOT NULL
 GROUP BY s.market,s.service HAVING count(DISTINCT who)>=5 ORDER BY 3 DESC,1,2;
$$;
REVOKE ALL ON FUNCTION public.rab_radar_visible(uuid,uuid),public.rab_radar_claim(uuid),public.rab_unmet_demand(date) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_radar_visible(uuid,uuid),public.rab_radar_claim(uuid),public.rab_unmet_demand(date) TO service_role;
COMMIT;
