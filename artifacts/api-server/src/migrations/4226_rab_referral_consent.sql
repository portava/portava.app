BEGIN;
CREATE TABLE public.rab_referral_requests (
 booking_id uuid PRIMARY KEY REFERENCES public.rent_buddy_bookings, traveler uuid NOT NULL, market text NOT NULL, service text NOT NULL,
 kind text NOT NULL CHECK(kind IN ('referral','next_city')), active boolean NOT NULL, updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.rab_referral_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rab_referral_requests FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.rab_referral_requests TO service_role;
CREATE FUNCTION public.rab_referral_request(p_actor uuid,p_booking uuid,p_market text,p_service text,p_kind text,p_active boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE b public.rent_buddy_bookings; r public.rab_referral_requests;
BEGIN
 SELECT * INTO STRICT b FROM public.rent_buddy_bookings WHERE id=p_booking AND traveler_id=p_actor FOR UPDATE;
 SELECT * INTO r FROM public.rab_referral_requests WHERE booking_id=p_booking FOR UPDATE;
 IF p_active THEN
   IF p_kind NOT IN ('referral','next_city') OR b.status NOT IN ('scheduled','confirmed','in_progress','completed') OR
     (p_kind='next_city' AND (b.status<>'completed' OR lower(p_market)=lower(b.city) OR NOT EXISTS(SELECT FROM public.rab_review_right(p_actor,p_booking)))) THEN RAISE EXCEPTION 'intro_unavailable'; END IF;
   IF r.active AND (r.market,r.service,r.kind)=(p_market,p_service,p_kind) THEN RETURN; END IF;
 END IF;
 UPDATE public.rab_introductions SET state='withdrawn',shared=NULL,updated_at=now() WHERE booking_id=p_booking AND state IN ('suggested','requested');
 INSERT INTO public.rab_referral_requests VALUES(p_booking,p_actor,p_market,p_service,p_kind,p_active,now()) ON CONFLICT(booking_id)
  DO UPDATE SET market=excluded.market,service=excluded.service,kind=excluded.kind,active=excluded.active,updated_at=excluded.updated_at;
END $$;
ALTER TABLE public.rab_introductions ADD COLUMN kind text CHECK(kind IN ('referral','next_city'));
CREATE FUNCTION public.rab_intro_request_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE r public.rab_referral_requests;
BEGIN
 IF TG_OP='INSERT' OR NEW.state IN ('requested','introduced') THEN
   SELECT * INTO r FROM public.rab_referral_requests WHERE booking_id=NEW.booking_id AND active FOR SHARE;
   IF NOT FOUND OR (NEW.traveler,NEW.market,NEW.service) IS DISTINCT FROM (r.traveler,r.market,r.service) THEN RAISE EXCEPTION 'intro_unavailable'; END IF;
   NEW.kind:=r.kind;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER rab_intro_request_guard BEFORE INSERT OR UPDATE ON public.rab_introductions FOR EACH ROW EXECUTE FUNCTION public.rab_intro_request_guard();
REVOKE ALL ON FUNCTION public.rab_referral_request(uuid,uuid,text,text,text,boolean),public.rab_intro_request_guard() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_referral_request(uuid,uuid,text,text,text,boolean) TO service_role;
COMMIT;
