BEGIN;
ALTER TABLE public.rent_buddy_packages ADD COLUMN rab_studio_content jsonb, ADD COLUMN rab_studio_edition integer;
-- Attach published terms to the canonical package before checkout or catalog mapping.
CREATE FUNCTION public.rab_project_studio_package() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NEW.package_id IS DISTINCT FROM OLD.package_id AND NEW.package_id IS NOT NULL THEN
   UPDATE public.rent_buddy_packages SET rab_studio_content=NEW.content,rab_studio_edition=NEW.edition WHERE id=NEW.package_id;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER rab_project_studio_package BEFORE UPDATE OF package_id ON public.rab_experience_editions FOR EACH ROW EXECUTE FUNCTION public.rab_project_studio_package();
CREATE FUNCTION public.rab_private_insights(p_buddy uuid,p_month date) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,public SET timezone='UTC' AS $$
 SELECT jsonb_build_object('month',p_month,'offers',count(o.id),'accepted',count(o.id) FILTER(WHERE o.status='accepted'),'expired',count(o.id) FILTER(WHERE o.status='expired' OR o.status='pending' AND o.expires_at<=public.rab_rescue_now()),
  'responseMinutes',(SELECT round(avg(extract(epoch FROM o2.created_at-r.created_at)/60.0)) FROM public.rent_buddy_offers o2 JOIN public.rent_buddy_requests r ON r.id=o2.request_id WHERE o2.buddy_profile_id=p_buddy AND o2.created_at>=p_month AND o2.created_at<p_month+interval '1 month' AND o2.created_at>=r.created_at),
  'servedMinutes',(SELECT coalesce(round(sum(extract(epoch FROM ended_at-began_at))/60),0) FROM public.rab_served_segments WHERE buddy_id=p_buddy AND began_at>=p_month AND began_at<p_month+interval '1 month'),
  'unmetDemand',coalesce((SELECT jsonb_agg(jsonb_build_object('service',d.service,'travelers',d.travelers)) FROM public.rab_unmet_demand(p_month) d JOIN public.rent_buddy_profiles b ON b.id=p_buddy AND lower(b.city)=d.market WHERE d.service=ANY(b.categories)),'[]'::jsonb))
 FROM public.rent_buddy_offers o WHERE o.buddy_profile_id=p_buddy AND o.created_at>=p_month AND o.created_at<p_month+interval '1 month';
$$;
CREATE FUNCTION public.rab_staffing_action(p_actor uuid,p_market text,p_service text,p_month date,p_action text,p_close boolean) RETURNS public.rab_staffing_cases
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE c public.rab_staffing_cases; demand bigint;
BEGIN
 IF p_close THEN
   UPDATE public.rab_staffing_cases SET state='completed',completed_at=coalesce(completed_at,now()) WHERE market=p_market AND service=p_service AND month=p_month AND owner_id=p_actor RETURNING * INTO STRICT c;
 ELSE
   SELECT travelers INTO STRICT demand FROM public.rab_unmet_demand(p_month) WHERE market=p_market AND service=p_service;
   INSERT INTO public.rab_staffing_cases(market,service,month,demand_count,owner_id,action) VALUES(p_market,p_service,p_month,demand,p_actor,p_action) ON CONFLICT DO NOTHING;
   SELECT * INTO STRICT c FROM public.rab_staffing_cases WHERE market=p_market AND service=p_service AND month=p_month;
 END IF;
 RETURN c;
END $$;
CREATE TABLE public.rab_pilot_enrollments (
 id uuid PRIMARY KEY, traveler uuid NOT NULL, trip_id uuid NOT NULL REFERENCES public.trips, window_id text NOT NULL,
 arm text NOT NULL CHECK(arm IN ('gap','ordinary')), enrolled_at timestamptz NOT NULL DEFAULT now(), request_id uuid UNIQUE REFERENCES public.rent_buddy_requests,
 UNIQUE(traveler,trip_id,window_id)
);
ALTER TABLE public.rab_pilot_enrollments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rab_pilot_enrollments FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT,UPDATE ON public.rab_pilot_enrollments TO service_role;
REVOKE ALL ON FUNCTION public.rab_private_insights(uuid,date),public.rab_staffing_action(uuid,text,text,date,text,boolean),public.rab_project_studio_package() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_private_insights(uuid,date),public.rab_staffing_action(uuid,text,text,date,text,boolean) TO service_role;
COMMIT;
